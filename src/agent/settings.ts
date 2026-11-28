import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface HttpSettings {
  port: number;
  /** Origini dei browser autorizzate a chiamare l'agent (es. `https://gestionale.example`). Senza Origin (non browser) basta il token. */
  allowedOrigins: string[];
  /** Segreto condiviso con il gestionale: `Authorization: Bearer <token>`. */
  token: string;
}

export interface AgentSettings {
  driverId: string | null;
  /** Configurazione grezza del driver, convalidata dal driver stesso. */
  driverConfig: unknown;
  http: HttpSettings;
}

export const DEFAULT_PORT = 47821;

export function defaultSettings(): AgentSettings {
  return {
    driverId: null,
    driverConfig: null,
    http: {
      port: DEFAULT_PORT,
      allowedOrigins: [],
      token: randomBytes(24).toString('base64url'),
    },
  };
}

/** Impostazioni su file JSON: scrittura atomica (file temporaneo + rename), leggibile solo dall'utente. */
export class SettingsStore {
  /** true se all'ultimo `load` il file era illeggibile ed è stato rimesso a zero. */
  recoveredFromCorruption = false;

  constructor(private readonly file: string) {}

  async load(): Promise<AgentSettings> {
    const defaults = defaultSettings();
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(this.file, 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        await this.save(defaults);
        return defaults;
      }
      if (!(e instanceof SyntaxError)) throw e;
      // File danneggiato: si conserva per chi deve guardarlo e si riparte da zero (il token cambia: il gestionale va riallineato).
      await rename(this.file, `${this.file}.corrotto-${Date.now()}`);
      this.recoveredFromCorruption = true;
      await this.save(defaults);
      return defaults;
    }
    const o = (
      typeof raw === 'object' && raw !== null ? raw : {}
    ) as Partial<AgentSettings>;
    const http: Partial<HttpSettings> = o.http ?? {};
    return {
      driverId: typeof o.driverId === 'string' ? o.driverId : null,
      driverConfig: o.driverConfig ?? null,
      http: {
        port: typeof http.port === 'number' ? http.port : defaults.http.port,
        allowedOrigins: Array.isArray(http.allowedOrigins)
          ? http.allowedOrigins.filter((x) => typeof x === 'string')
          : [],
        token:
          typeof http.token === 'string' && http.token.length >= 16
            ? http.token
            : defaults.http.token,
      },
    };
  }

  async save(settings: AgentSettings): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, `${JSON.stringify(settings, null, 2)}\n`, {
      mode: 0o600,
    });
    await rename(tmp, this.file);
  }
}
