import type { ConnectionCheck, RuntimeState } from './agent/runtime';

/** Canali IPC tra la finestra impostazioni e il processo principale. */
export const IPC = {
  getState: 'agent:get-state',
  save: 'agent:save',
  regenerateToken: 'agent:regenerate-token',
  check: 'agent:check',
  listPorts: 'agent:list-ports',
} as const;

export interface SaveRequest {
  driverId: string | null;
  /** Valori del modulo del driver, tutti testi: li convalida il driver. */
  driverConfig: Record<string, string>;
  port: number;
  allowedOrigins: string[];
}

export interface SerialPortInfo {
  path: string;
  label: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; message: string };

/** API esposta alla finestra tramite `contextBridge`: nient'altro raggiunge il processo principale. */
export interface AgentApi {
  getState(): Promise<RuntimeState>;
  save(request: SaveRequest): Promise<Result<RuntimeState>>;
  regenerateToken(): Promise<Result<RuntimeState>>;
  check(): Promise<ConnectionCheck>;
  listPorts(): Promise<SerialPortInfo[]>;
}

/** Convalida ciò che arriva dalla finestra: il processo principale non si fida del renderer. */
export function parseSaveRequest(raw: unknown): SaveRequest {
  if (typeof raw !== 'object' || raw === null)
    throw new TypeError('Richiesta non valida.');
  const o = raw as Record<string, unknown>;
  if (
    o.driverId !== null &&
    (typeof o.driverId !== 'string' || o.driverId.length > 64)
  ) {
    throw new TypeError('Stampante non valida.');
  }
  const cfg = o.driverConfig;
  if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg))
    throw new TypeError('Configurazione non valida.');
  const driverConfig: Record<string, string> = {};
  for (const [k, v] of Object.entries(cfg)) {
    if (typeof v !== 'string' || v.length > 300 || k.length > 64)
      throw new TypeError('Configurazione non valida.');
    driverConfig[k] = v;
  }
  if (typeof o.port !== 'number' || !Number.isInteger(o.port))
    throw new TypeError('Porta non valida.');
  if (
    !Array.isArray(o.allowedOrigins) ||
    o.allowedOrigins.length > 50 ||
    o.allowedOrigins.some((x) => typeof x !== 'string' || x.length > 300)
  ) {
    throw new TypeError('Origini non valide.');
  }
  return {
    driverId: o.driverId as string | null,
    driverConfig,
    port: o.port,
    allowedOrigins: o.allowedOrigins as string[],
  };
}
