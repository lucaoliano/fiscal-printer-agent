import { open, stat } from 'node:fs/promises';
import type { AgentLogger } from './agent/agent';
import {
  MAX_IMPORT_BYTES,
  RxImportError,
  parseRxImport,
  toImportView,
  type RxImportView,
} from './agent/drivers/custom-rx-import';
import { errorText, msg, type Locale } from './agent/i18n';
import type { UiResult } from './agent/runtime';

/**
 * Import of the RX Configurator export, main-process side and free of Electron: the file is read here (size checked
 * with `stat` BEFORE reading, bounded read, 2 MB limit applied again), parsed here, and the window only ever gets the
 * proposal. Nothing of the file is logged: codes and counts only.
 */

export interface ImportFileDeps {
  stat(path: string): Promise<{ size: number; isFile(): boolean }>;
  /** Reads at most `maxBytes` bytes. */
  readFile(path: string, maxBytes: number): Promise<Uint8Array>;
}

export const nodeFileDeps: ImportFileDeps = {
  stat: (path) => stat(path),
  async readFile(path, maxBytes) {
    const handle = await open(path, 'r');
    try {
      const buffer = Buffer.alloc(maxBytes);
      const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  },
};

const MAX_MB = MAX_IMPORT_BYTES / 1048576;

/** Reads the file only if it is a regular file within the size limit; the limit is re-checked on what was read. */
export async function readImportFile(
  path: string,
  deps: ImportFileDeps = nodeFileDeps,
): Promise<Uint8Array> {
  let size: number;
  try {
    const info = await deps.stat(path);
    if (!info.isFile()) throw new RxImportError(msg('import.err.notReadable'));
    size = info.size;
  } catch (e) {
    if (e instanceof RxImportError) throw e;
    throw new RxImportError(msg('import.err.notReadable'));
  }
  if (size > MAX_IMPORT_BYTES)
    throw new RxImportError(msg('import.err.tooLarge', { max: MAX_MB }));
  let bytes: Uint8Array;
  try {
    // one byte more than the limit: a file that grew after `stat` is detected without reading all of it
    bytes = await deps.readFile(path, MAX_IMPORT_BYTES + 1);
  } catch {
    throw new RxImportError(msg('import.err.notReadable'));
  }
  if (bytes.length > MAX_IMPORT_BYTES)
    throw new RxImportError(msg('import.err.tooLarge', { max: MAX_MB }));
  return bytes;
}

export interface RxImportSessionOptions {
  locale: Locale;
  logger: AgentLogger;
  deps?: ImportFileDeps;
}

/** Reads one export at a time; nothing is kept after the proposal is returned to the window. */
export class RxImportSession {
  private picking = false;

  constructor(private readonly options: RxImportSessionOptions) {}

  /**
   * Asks for a file (`pick` returns its path, or `null` if the operator cancels), reads it and returns the proposal.
   * `value: null` = cancelled. One selection at a time.
   */
  async pickAndImport(
    pick: () => Promise<string | null>,
  ): Promise<UiResult<RxImportView | null>> {
    const { locale, logger } = this.options;
    if (this.picking)
      return {
        ok: false,
        message: errorText(new RxImportError(msg('import.err.busy')), locale)!,
      };
    this.picking = true;
    try {
      const path = await pick();
      if (path === null) return { ok: true, value: null };
      const bytes = await readImportFile(path, this.options.deps);
      const proposal = parseRxImport(bytes);
      logger.info('Importazione da RX Configurator', {
        notices: proposal.notices.length,
      });
      return { ok: true, value: toImportView(proposal, locale) };
    } catch (e) {
      logger.warn('Importazione da RX Configurator non riuscita', {
        code:
          e instanceof RxImportError ? (e.ref?.key ?? 'import') : 'UNEXPECTED',
      });
      return {
        ok: false,
        message:
          e instanceof RxImportError
            ? e.localize(locale)
            : errorText(
                new RxImportError(msg('import.err.notReadable')),
                locale,
              )!,
      };
    } finally {
      this.picking = false;
    }
  }
}
