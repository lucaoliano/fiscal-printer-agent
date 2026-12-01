import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { Agent, type AgentLogger, type RtStatusReport } from './agent';
import {
  ConfigError,
  DriverError,
  type ConfigField,
  type DeviceStatus,
} from './driver';
import { startHttpServer, type AgentHttpServer } from './http';
import { errorText, msg, t, type Locale } from './i18n';
import { OperationJournal } from './journal';
import type { DriverRegistry } from './registry';
import {
  SettingsStore,
  type AgentSettings,
  type HttpSettings,
} from './settings';

export interface RuntimeOptions {
  /** Cartella dei dati dell'agent (impostazioni, journal). */
  dataDir: string;
  registry: DriverRegistry;
  logger: AgentLogger;
  version: string;
  /** Lingua dell'interfaccia (finestra impostazioni, verifica del collegamento), dalla lingua del sistema. */
  locale: Locale;
  /** Intervallo di porte ammesso per il server locale (default 1024-65535). */
  portRange?: [number, number];
}

export interface DriverInfo {
  id: string;
  label: string;
  fields: readonly ConfigField[];
}

export interface RuntimeState {
  /** Lingua dell'interfaccia: la finestra impostazioni la usa per i propri testi. */
  locale: Locale;
  drivers: DriverInfo[];
  settings: AgentSettings;
  serverPort: number | null;
  /** Perché il server locale non è attivo (es. porta occupata). */
  serverError: string | null;
  /** Perché la stampante configurata non è utilizzabile (configurazione non più valida). */
  driverError: string | null;
  /** Operazioni con esito ignoto, da riconciliare. */
  unresolvedOperations: number;
}

export interface ConnectionCheck {
  ok: boolean;
  message: string;
  device?: DeviceStatus;
}

/** Con un messaggio per l'utente quando non riesce (testi già nella lingua dell'interfaccia). */
export type UiResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string };

const MAX_ORIGINS = 20;

/** Mette insieme impostazioni, driver attivo e server locale; è ciò che la tray e la finestra impostazioni pilotano. */
export class AgentRuntime {
  private server: AgentHttpServer | null = null;
  private serverError: string | null = null;
  private driverError: string | null = null;

  private constructor(
    private readonly options: RuntimeOptions,
    private readonly store: SettingsStore,
    private settings: AgentSettings,
    readonly agent: Agent,
  ) {}

  static async create(options: RuntimeOptions): Promise<AgentRuntime> {
    const store = new SettingsStore(
      path.join(options.dataDir, 'settings.json'),
    );
    const settings = await store.load();
    if (store.recoveredFromCorruption) {
      options.logger.warn(
        'settings.json illeggibile: rimesso a zero, il token è cambiato',
      );
    }
    const journal = await OperationJournal.open(
      path.join(options.dataDir, 'journal.jsonl'),
    );
    return new AgentRuntime(
      options,
      store,
      settings,
      new Agent(options.registry, journal, options.logger),
    );
  }

  /** Avvia stampante e server con le impostazioni salvate. Un problema non impedisce l'avvio: si vede nello stato. */
  async start(): Promise<void> {
    await this.configureDriver(this.settings);
    await this.startServer(this.settings.http);
  }

  async stop(): Promise<void> {
    await this.server?.close();
    this.server = null;
    await this.agent.shutdown();
  }

  state(): RuntimeState {
    return {
      locale: this.options.locale,
      drivers: this.options.registry.list().map(({ id, label, fields }) => ({
        id,
        label,
        fields: fields(this.options.locale),
      })),
      settings: structuredClone(this.settings),
      serverPort: this.server?.port ?? null,
      serverError: this.serverError,
      driverError: this.driverError,
      unresolvedOperations: this.agent.unresolvedOperations().length,
    };
  }

  /** Prova a parlare con la stampante: serve al pulsante «Verifica collegamento». */
  async checkConnection(): Promise<ConnectionCheck> {
    const locale = this.options.locale;
    if (this.settings.driverId === null)
      return { ok: false, message: t(locale, 'runtime.chooseFirst') };
    try {
      const device = await this.agent.getStatus();
      const messages: Record<DeviceStatus['state'], string> = {
        ready: t(locale, 'runtime.ready'),
        busy: t(locale, 'runtime.busy'),
        offline: t(locale, 'runtime.offline'),
        paper_out: t(locale, 'runtime.paperOut'),
        cover_open: t(locale, 'runtime.coverOpen'),
        error: t(locale, 'runtime.deviceError'),
      };
      return {
        ok: device.state === 'ready' || device.state === 'busy',
        message: messages[device.state],
        device,
      };
    } catch (e) {
      return {
        ok: false,
        message: errorText(e, locale) ?? t(locale, 'runtime.checkFailed'),
      };
    }
  }

  /** Pulsante «Stampa di prova»: `key` è casuale per ogni clic, quindi non è mai una ripetizione. */
  async testPrint(key: string): Promise<UiResult<null>> {
    const locale = this.options.locale;
    if (this.settings.driverId === null)
      return { ok: false, message: t(locale, 'runtime.chooseFirst') };
    try {
      await this.agent.testPrint(key, locale);
      return { ok: true, value: null };
    } catch (e) {
      // Nessun testo del registratore nel log: solo il codice (stampa di prova: nessun dato del cliente).
      this.options.logger.warn('Stampa di prova non riuscita', {
        code: e instanceof DriverError ? e.code : 'UNEXPECTED',
      });
      return {
        ok: false,
        message: errorText(e, locale) ?? t(locale, 'main.operationFailed'),
      };
    }
  }

  /** Sezione «Stato registratore» della finestra impostazioni. */
  async rtStatus(): Promise<UiResult<RtStatusReport>> {
    const locale = this.options.locale;
    if (this.settings.driverId === null)
      return { ok: false, message: t(locale, 'runtime.chooseFirst') };
    try {
      return { ok: true, value: await this.agent.getRtStatus() };
    } catch (e) {
      return {
        ok: false,
        message: errorText(e, locale) ?? t(locale, 'main.operationFailed'),
      };
    }
  }

  /**
   * Convalida e applica nuove impostazioni. Una configurazione non valida lascia tutto com'era e lancia `ConfigError`
   * con un messaggio per l'utente.
   */
  async apply(next: AgentSettings): Promise<void> {
    const validated = this.validate(next);
    const previous = this.settings;

    await this.agent.configure(validated.driverId, validated.driverConfig);
    this.driverError = null;

    const httpChanged =
      JSON.stringify(previous.http) !== JSON.stringify(validated.http);
    this.settings = validated;
    await this.store.save(validated);

    if (httpChanged) {
      await this.server?.close();
      this.server = null;
      await this.startServer(validated.http);
      if (this.serverError !== null) {
        const reason = this.serverError;
        // La porta nuova non è disponibile: si torna a quella che funzionava, così l'agent non resta muto.
        this.settings = { ...validated, http: previous.http };
        await this.store.save(this.settings);
        await this.startServer(previous.http);
        throw new ConfigError(reason);
      }
    }
  }

  async regenerateToken(): Promise<void> {
    await this.apply({
      ...this.settings,
      http: {
        ...this.settings.http,
        token: randomBytes(24).toString('base64url'),
      },
    });
  }

  private validate(next: AgentSettings): AgentSettings {
    const [minPort, maxPort] = this.options.portRange ?? [1024, 65535];
    const http = next.http;
    if (
      !Number.isInteger(http.port) ||
      http.port < minPort ||
      http.port > maxPort
    ) {
      throw new ConfigError(
        msg('runtime.invalidPort', { min: minPort, max: maxPort }),
      );
    }
    if (typeof http.token !== 'string' || http.token.length < 16) {
      throw new ConfigError(msg('runtime.tokenTooShort'));
    }
    const origins = [
      ...new Set(
        (http.allowedOrigins ?? []).map((o) => o.trim()).filter(Boolean),
      ),
    ];
    if (origins.length > MAX_ORIGINS)
      throw new ConfigError(
        msg('runtime.tooManyOrigins', { max: MAX_ORIGINS }),
      );
    for (const origin of origins) validateOrigin(origin);

    let driverConfig: unknown = null;
    if (next.driverId !== null) {
      const descriptor = this.options.registry.get(next.driverId);
      if (!descriptor)
        throw new ConfigError(msg('runtime.printerNotSupported'));
      // si conserva la configurazione grezza ma solo dopo averla convalidata dal driver
      descriptor.parseConfig(next.driverConfig);
      driverConfig = next.driverConfig;
    }
    return {
      driverId: next.driverId,
      driverConfig,
      http: { port: http.port, allowedOrigins: origins, token: http.token },
    };
  }

  private async configureDriver(settings: AgentSettings): Promise<void> {
    try {
      await this.agent.configure(settings.driverId, settings.driverConfig);
      this.driverError = null;
    } catch (e) {
      this.driverError = errorText(e, this.options.locale) ?? String(e);
      this.options.logger.error(
        'Stampante non configurabile con le impostazioni salvate',
        { error: this.driverError },
      );
    }
  }

  private async startServer(http: HttpSettings): Promise<void> {
    try {
      this.server = await startHttpServer({
        agent: this.agent,
        settings: http,
        logger: this.options.logger,
        version: this.options.version,
      });
      this.serverError = null;
    } catch (e) {
      this.server = null;
      this.serverError = errorText(e, this.options.locale) ?? String(e);
      this.options.logger.error('Server locale non avviato', {
        error: this.serverError,
      });
    }
  }
}

/** Origine di un browser: schema e host, senza percorso. Solo https (o http su localhost, per lo sviluppo). */
function validateOrigin(origin: string): void {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new ConfigError(msg('runtime.originUnparsable', { origin }));
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (
    url.origin !== origin ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && local))
  ) {
    throw new ConfigError(msg('runtime.originInvalid', { origin }));
  }
}
