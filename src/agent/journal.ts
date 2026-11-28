import { createHash } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { DriverErrorCode, DriverOutcome } from './driver';

export type OperationKind =
  | 'receipt'
  | 'refund'
  | 'void'
  | 'z-report'
  | 'x-report';

/**
 * - `running`: in esecuzione in questo processo;
 * - `unknown`: partita senza esito noto (timeout, caduta del canale, crash dell'agent): va riconciliata a mano;
 * - `completed`: eseguita, con risultato;
 * - `failed`: rifiutata o mai partita: si può ripetere.
 */
export type OperationStatus = 'running' | 'unknown' | 'completed' | 'failed';

export interface OperationError {
  code: DriverErrorCode;
  message: string;
  outcome: DriverOutcome;
}

export interface OperationRecord {
  key: string;
  kind: OperationKind;
  requestHash: string;
  status: OperationStatus;
  result?: unknown;
  error?: OperationError;
  updatedAt: string;
}

export type BeginResult =
  | { action: 'run' }
  | { action: 'replay'; result: unknown }
  | { action: 'blocked'; record: OperationRecord };

export class JournalError extends Error {
  constructor(
    readonly code: 'KEY_REUSED' | 'NOT_UNKNOWN' | 'NOT_FOUND',
    message: string,
  ) {
    super(message);
    this.name = 'JournalError';
  }
}

type Line =
  | {
      phase: 'started';
      key: string;
      kind: OperationKind;
      requestHash: string;
      at: string;
    }
  | { phase: 'completed'; key: string; result: unknown; at: string }
  | { phase: 'failed'; key: string; error: OperationError; at: string }
  | {
      phase: 'resolved';
      key: string;
      printed: boolean;
      result?: unknown;
      at: string;
    };

export function hashRequest(request: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(request ?? null))
    .digest('hex');
}

/**
 * Registro append-only delle operazioni sul registratore, una riga JSON per evento.
 * `started` è scritto su disco (e sincronizzato) PRIMA del primo byte inviato alla stampante: se l'agent
 * muore a metà, al riavvio l'operazione risulta `unknown` e non viene mai rigiocata da sola.
 */
export class OperationJournal {
  private readonly records = new Map<string, OperationRecord>();
  private tail: Promise<void> = Promise.resolve();

  private constructor(private readonly file: string) {}

  static async open(file: string): Promise<OperationJournal> {
    const journal = new OperationJournal(file);
    await mkdir(path.dirname(file), { recursive: true });
    let text = '';
    try {
      text = await readFile(file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    for (const raw of text.split('\n')) {
      if (!raw.trim()) continue;
      try {
        journal.apply(JSON.parse(raw) as Line);
      } catch {
        // riga troncata da un crash: l'evento non è stato confermato, si ignora
      }
    }
    // un `started` senza esito è un'operazione interrotta: nessun processo la sta eseguendo
    for (const r of journal.records.values()) {
      if (r.status === 'running') r.status = 'unknown';
    }
    return journal;
  }

  /** Operazioni con esito ignoto, da riconciliare a mano. */
  unresolved(): OperationRecord[] {
    return [...this.records.values()]
      .filter((r) => r.status === 'unknown')
      .map((r) => ({ ...r }));
  }

  /** Operazioni ancora aperte: in corso (`running`) oppure con esito ignoto (`unknown`). */
  openCounts(): { running: number; unknown: number } {
    let running = 0;
    let unknown = 0;
    for (const r of this.records.values()) {
      if (r.status === 'running') running++;
      else if (r.status === 'unknown') unknown++;
    }
    return { running, unknown };
  }

  get(key: string): OperationRecord | undefined {
    const r = this.records.get(key);
    return r && { ...r };
  }

  async begin(
    key: string,
    kind: OperationKind,
    requestHash: string,
  ): Promise<BeginResult> {
    const existing = this.records.get(key);
    if (existing) {
      if (existing.kind !== kind) {
        throw new JournalError(
          'KEY_REUSED',
          'La chiave di idempotenza è già stata usata per un altro tipo di operazione.',
        );
      }
      if (
        existing.status !== 'failed' &&
        existing.requestHash !== requestHash
      ) {
        throw new JournalError(
          'KEY_REUSED',
          'La chiave di idempotenza è già stata usata con contenuto diverso.',
        );
      }
      if (existing.status === 'completed')
        return { action: 'replay', result: existing.result };
      if (existing.status === 'running' || existing.status === 'unknown') {
        return { action: 'blocked', record: { ...existing } };
      }
      // `failed`: nulla è stato emesso, si può ripetere (anche con contenuto corretto)
    }
    // La chiave si riserva in modo sincrono: due richieste uguali in parallelo non passano entrambe il controllo.
    const at = new Date().toISOString();
    this.records.set(key, {
      key,
      kind,
      requestHash,
      status: 'running',
      updatedAt: at,
    });
    try {
      await this.append({ phase: 'started', key, kind, requestHash, at });
    } catch (e) {
      if (existing) this.records.set(key, existing);
      else this.records.delete(key);
      throw e;
    }
    return { action: 'run' };
  }

  async complete(key: string, result: unknown): Promise<void> {
    await this.append({
      phase: 'completed',
      key,
      result,
      at: new Date().toISOString(),
    });
  }

  async fail(key: string, error: OperationError): Promise<void> {
    await this.append({
      phase: 'failed',
      key,
      error,
      at: new Date().toISOString(),
    });
  }

  /** Riconciliazione manuale di un'operazione `unknown`, dopo aver guardato cosa ha davvero emesso il registratore. */
  async resolve(
    key: string,
    printed: boolean,
    result?: unknown,
  ): Promise<OperationRecord> {
    const existing = this.records.get(key);
    if (!existing)
      throw new JournalError('NOT_FOUND', 'Operazione non trovata.');
    if (existing.status !== 'unknown') {
      throw new JournalError(
        'NOT_UNKNOWN',
        'Solo le operazioni con esito ignoto possono essere riconciliate.',
      );
    }
    await this.append({
      phase: 'resolved',
      key,
      printed,
      result,
      at: new Date().toISOString(),
    });
    return { ...this.records.get(key)! };
  }

  private apply(line: Line): void {
    const prev = this.records.get(line.key);
    switch (line.phase) {
      case 'started':
        this.records.set(line.key, {
          key: line.key,
          kind: line.kind,
          requestHash: line.requestHash,
          status: 'running',
          updatedAt: line.at,
        });
        break;
      case 'completed':
        if (prev)
          this.records.set(line.key, {
            ...prev,
            status: 'completed',
            result: line.result,
            error: undefined,
            updatedAt: line.at,
          });
        break;
      case 'failed':
        if (prev) {
          // un fallimento con esito ignoto resta bloccato finché non lo si riconcilia
          const status: OperationStatus =
            line.error.outcome === 'unknown' ? 'unknown' : 'failed';
          this.records.set(line.key, {
            ...prev,
            status,
            error: line.error,
            updatedAt: line.at,
          });
        }
        break;
      case 'resolved':
        if (prev) {
          this.records.set(
            line.key,
            line.printed
              ? {
                  ...prev,
                  status: 'completed',
                  result: line.result,
                  error: undefined,
                  updatedAt: line.at,
                }
              : { ...prev, status: 'failed', updatedAt: line.at },
          );
        }
        break;
    }
  }

  /** Scrive la riga su disco con fsync, in ordine, e solo dopo aggiorna lo stato in memoria. */
  private append(line: Line): Promise<void> {
    const run = this.tail.then(async () => {
      const handle = await open(this.file, 'a');
      try {
        await handle.write(`${JSON.stringify(line)}\n`);
        await handle.sync();
      } finally {
        await handle.close();
      }
      this.apply(line);
    });
    this.tail = run.catch(() => undefined);
    return run;
  }
}
