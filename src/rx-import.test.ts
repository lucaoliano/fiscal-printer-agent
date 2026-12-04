import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MAX_IMPORT_BYTES } from './agent/drivers/custom-rx-import';
import {
  RxImportSession,
  nodeFileDeps,
  readImportFile,
  type ImportFileDeps,
} from './rx-import';

const FIXTURE_URL = new URL(
  './agent/drivers/fixtures/rx-export-synthetic.xml',
  import.meta.url,
);

/** Every value of the synthetic file that must never reach a log. */
const SENSITIVE = [
  '192.168.1.50',
  '192.0.2.10',
  'CARTA DI CREDITO',
  'BANCOMAT',
  'ASSEGNO',
  'CONTANTI',
  'BUONO PASTO',
  'Modello Prova',
];

function memoryDeps(content: Uint8Array | null, size?: number) {
  const calls = { stat: 0, read: 0, maxBytes: 0 };
  const deps: ImportFileDeps = {
    async stat() {
      calls.stat++;
      if (content === null) throw new Error('ENOENT: /secret/path');
      return { size: size ?? content.length, isFile: () => true };
    },
    async readFile(_path, maxBytes) {
      calls.read++;
      calls.maxBytes = maxBytes;
      return content!.subarray(0, maxBytes);
    },
  };
  return { deps, calls };
}

const fixtureBytes = async () =>
  new Uint8Array(
    await (await import('node:fs/promises')).readFile(FIXTURE_URL),
  );

describe('readImportFile', () => {
  it('checks the size with stat BEFORE reading: an oversize file is never read', async () => {
    const { deps, calls } = memoryDeps(
      new Uint8Array(10),
      MAX_IMPORT_BYTES + 1,
    );
    await expect(readImportFile('/x.xml', deps)).rejects.toMatchObject({
      ref: { key: 'import.err.tooLarge' },
    });
    expect(calls.read).toBe(0);
  });

  it('applies the limit again to what was read (file grown after stat)', async () => {
    const big = new Uint8Array(MAX_IMPORT_BYTES + 1).fill(32);
    const { deps, calls } = memoryDeps(big, 100);
    await expect(readImportFile('/x.xml', deps)).rejects.toMatchObject({
      ref: { key: 'import.err.tooLarge' },
    });
    expect(calls.maxBytes).toBe(MAX_IMPORT_BYTES + 1); // bounded read
  });

  it('a file of exactly 2 MB is accepted by the reader', async () => {
    const exact = new Uint8Array(MAX_IMPORT_BYTES).fill(32);
    const { deps } = memoryDeps(exact);
    expect((await readImportFile('/x.xml', deps)).length).toBe(
      MAX_IMPORT_BYTES,
    );
  });

  it('not a regular file or unreadable: a generic message, never the path', async () => {
    const dir: ImportFileDeps = {
      stat: async () => ({ size: 0, isFile: () => false }),
      readFile: async () => new Uint8Array(),
    };
    await expect(readImportFile('/dir', dir)).rejects.toMatchObject({
      ref: { key: 'import.err.notReadable' },
    });
    const { deps } = memoryDeps(null);
    const e = await readImportFile('/secret/path', deps).catch((x: Error) => x);
    expect((e as Error).message).not.toContain('/secret');
    expect((e as Error).message).not.toContain('ENOENT');
    const failing: ImportFileDeps = {
      stat: async () => ({ size: 5, isFile: () => true }),
      readFile: async () => {
        throw new Error('EACCES /secret/path');
      },
    };
    await expect(readImportFile('/x', failing)).rejects.toMatchObject({
      ref: { key: 'import.err.notReadable' },
    });
  });

  it('works on real files, with the real size limit', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'fiscal-agent-import-'));
    const small = path.join(dir, 'small.xml');
    await writeFile(small, await fixtureBytes());
    expect((await readImportFile(small, nodeFileDeps)).length).toBeGreaterThan(
      1000,
    );
    const big = path.join(dir, 'big.xml');
    await writeFile(big, Buffer.alloc(MAX_IMPORT_BYTES + 1, 32));
    await expect(readImportFile(big, nodeFileDeps)).rejects.toMatchObject({
      ref: { key: 'import.err.tooLarge' },
    });
    await expect(
      readImportFile(path.join(dir, 'missing.xml'), nodeFileDeps),
    ).rejects.toMatchObject({ ref: { key: 'import.err.notReadable' } });
    await expect(readImportFile(dir, nodeFileDeps)).rejects.toMatchObject({
      ref: { key: 'import.err.notReadable' },
    });
  });
});

function sessionWith(content: Uint8Array | null, locale: 'it' | 'en' = 'it') {
  const lines: string[] = [];
  const record =
    (level: string) => (message: string, meta?: Record<string, unknown>) =>
      lines.push(JSON.stringify({ level, message, meta }));
  const logger = {
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
  };
  const { deps } = memoryDeps(content);
  return { session: new RxImportSession({ locale, logger, deps }), lines };
}

describe('RxImportSession', () => {
  it('returns only the proposal, with notices in the interface language', async () => {
    const { session } = sessionWith(await fixtureBytes(), 'en');
    const result = await session.pickAndImport(async () => '/x.xml');
    expect(result.ok).toBe(true);
    if (!result.ok || result.value === null) throw new Error('no proposal');
    const view = result.value;
    expect(view).toMatchObject({
      connectionOptions: ['tcp'],
      host: '192.168.1.50',
      port: 9100,
      protocol: 'custom',
    });
    expect(view.notices.map((n) => n.text).join(' ')).toMatch(/consultant/);
    expect(JSON.stringify(view)).not.toContain('<root');
  });

  it('cancel: no value, nothing read', async () => {
    const { session, lines } = sessionWith(await fixtureBytes());
    expect(await session.pickAndImport(async () => null)).toEqual({
      ok: true,
      value: null,
    });
    expect(lines).toEqual([]);
  });

  it('errors are localized messages without file content, and the logs hold codes only', async () => {
    const hostile = [
      new Uint8Array(),
      new TextEncoder().encode('<!DOCTYPE root><root/>'),
      new Uint8Array([0xc3, 0x28]),
      new Uint8Array(MAX_IMPORT_BYTES + 5).fill(32),
    ];
    for (const content of hostile) {
      const { session, lines } = sessionWith(content, 'en');
      const result = await session.pickAndImport(async () => '/x.xml');
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.message).toMatch(/\.$/);
      expect(lines.join('\n')).toMatch(/import\.err\./);
    }
  });

  it('logs nothing from the file during import (codes and counts only)', async () => {
    const { session, lines } = sessionWith(await fixtureBytes());
    await session.pickAndImport(async () => '/some/where/export.xml');
    expect(lines.length).toBeGreaterThan(0);
    const all = lines.join('\n');
    for (const value of SENSITIVE) expect(all).not.toContain(value);
    expect(all).not.toContain('/some/where');
    // a failed import: the key of the error, nothing else
    const bad = sessionWith(
      new TextEncoder().encode(
        '<root><parameter><id>65</id><familyCode>911</familyCode><defaultValue>192.168.1.50</defaultValue><defaultValue>',
      ),
    );
    await bad.session.pickAndImport(async () => '/x.xml');
    for (const value of SENSITIVE)
      expect(bad.lines.join('\n')).not.toContain(value);
  });

  it('one selection at a time', async () => {
    const { session } = sessionWith(await fixtureBytes());
    let release!: (p: string | null) => void;
    const first = session.pickAndImport(
      () => new Promise<string | null>((r) => (release = r)),
    );
    const second = await session.pickAndImport(async () => '/x.xml');
    expect(second).toMatchObject({ ok: false });
    release(null);
    expect(await first).toEqual({ ok: true, value: null });
    expect((await session.pickAndImport(async () => '/x.xml')).ok).toBe(true);
  });

  it('a failure of the file dialog is reported without details', async () => {
    const { session } = sessionWith(await fixtureBytes());
    const spy = vi.fn(async () => {
      throw new Error('dialog broke at /secret');
    });
    const result = await session.pickAndImport(spy);
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.message).not.toContain('/secret');
  });
});
