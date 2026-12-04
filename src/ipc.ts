import { t, type Locale } from './agent/i18n';
import type { RtStatusReport } from './agent/agent';
import type { RxImportView } from './agent/drivers/custom-rx-import';
import type { ConnectionCheck, RuntimeState, UiResult } from './agent/runtime';

/** Canali IPC tra la finestra impostazioni e il processo principale. */
export const IPC = {
  getState: 'agent:get-state',
  save: 'agent:save',
  regenerateToken: 'agent:regenerate-token',
  check: 'agent:check',
  listPorts: 'agent:list-ports',
  testPrint: 'agent:test-print',
  rtStatus: 'agent:rt-status',
  importFile: 'agent:import-file',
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
  /** La chiave di idempotenza la genera il processo principale a ogni chiamata. */
  testPrint(): Promise<UiResult<null>>;
  rtStatus(): Promise<UiResult<RtStatusReport>>;
  /**
   * Opens the file dialog in the main process, reads and parses the RX Configurator export there, and returns only the
   * proposal (`null` = no file chosen). No input from the window: the path is chosen in the dialog, never sent.
   */
  importFile(): Promise<UiResult<RxImportView | null>>;
}

/** Convalida ciò che arriva dalla finestra: il processo principale non si fida del renderer. */
export function parseSaveRequest(raw: unknown, locale: Locale): SaveRequest {
  if (typeof raw !== 'object' || raw === null)
    throw new TypeError(t(locale, 'ipc.invalidRequest'));
  const o = raw as Record<string, unknown>;
  if (
    o.driverId !== null &&
    (typeof o.driverId !== 'string' || o.driverId.length > 64)
  ) {
    throw new TypeError(t(locale, 'ipc.invalidPrinter'));
  }
  const cfg = o.driverConfig;
  if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg))
    throw new TypeError(t(locale, 'ipc.invalidConfig'));
  const driverConfig: Record<string, string> = {};
  for (const [k, v] of Object.entries(cfg)) {
    if (typeof v !== 'string' || v.length > 300 || k.length > 64)
      throw new TypeError(t(locale, 'ipc.invalidConfig'));
    driverConfig[k] = v;
  }
  if (typeof o.port !== 'number' || !Number.isInteger(o.port))
    throw new TypeError(t(locale, 'ipc.invalidPort'));
  if (
    !Array.isArray(o.allowedOrigins) ||
    o.allowedOrigins.length > 50 ||
    o.allowedOrigins.some((x) => typeof x !== 'string' || x.length > 300)
  ) {
    throw new TypeError(t(locale, 'ipc.invalidOrigins'));
  }
  return {
    driverId: o.driverId as string | null,
    driverConfig,
    port: o.port,
    allowedOrigins: o.allowedOrigins as string[],
  };
}

/**
 * Il mittente è la finestra impostazioni? In sviluppo qualunque pagina del server di Vite, nell'app installata solo
 * il file `index.html` del renderer (confronto esatto: nessun prefisso, nessun altro file).
 */
export function isTrustedSenderUrl(
  url: string | undefined,
  devServerUrl: string | undefined,
  rendererFileUrl: string,
): boolean {
  const u = url ?? '';
  if (devServerUrl)
    return u === devServerUrl || u.startsWith(`${devServerUrl}/`);
  return u === rendererFileUrl;
}
