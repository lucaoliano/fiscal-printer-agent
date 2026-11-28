import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import type { AgentLogger } from './agent/agent';

const MAX_BYTES = 1024 * 1024;

/**
 * Log su file nella cartella dei dati, con rotazione a 1 MB (un solo file precedente).
 * Mai dati del cliente: i messaggi e i metadati arrivano già ripuliti dai driver.
 */
export function createFileLogger(dir: string): AgentLogger {
  const file = path.join(dir, 'agent.log');
  mkdirSync(dir, { recursive: true });
  const write = (
    level: string,
    message: string,
    meta?: Record<string, unknown>,
  ) => {
    try {
      const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
      if (size > MAX_BYTES) renameSync(file, `${file}.1`);
      appendFileSync(
        file,
        `${new Date().toISOString()} ${level} ${message}${meta ? ` ${JSON.stringify(meta)}` : ''}\n`,
      );
    } catch {
      // il log non deve mai far fallire un'operazione
    }
  };
  return {
    info: (m, meta) => write('INFO', m, meta),
    warn: (m, meta) => write('WARN', m, meta),
    error: (m, meta) => write('ERROR', m, meta),
  };
}
