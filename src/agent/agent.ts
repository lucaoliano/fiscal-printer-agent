import {
  ConfigError,
  DriverError,
  type DeviceStatus,
  type DriverCapabilities,
  type DriverDescriptor,
  type DriverLogger,
  type FiscalPrinterDriver,
  type RtStatus,
  type TestPrintResult,
} from './driver';
import {
  hashRequest,
  type BeginResult,
  type OperationJournal,
  type OperationKind,
  type OperationRecord,
} from './journal';
import { LocalizedError, msg, type Locale } from './i18n';
import { Mutex } from './mutex';
import type { DriverRegistry } from './registry';

export type AgentLogger = DriverLogger;

export interface AgentInfo {
  configured: boolean;
  driver: { id: string; label: string } | null;
  capabilities: DriverCapabilities | null;
}

export interface AgentActivity {
  /** Un comando è in corso o in coda sul registratore. */
  commandInFlight: boolean;
  /** Operazioni nel journal iniziate e non ancora concluse. */
  runningOperations: number;
  /** Operazioni con esito ignoto, da riconciliare. */
  unknownOperations: number;
}

/** Stato del registratore telematico più l'esito della lettura: `busy` e `offline` non hanno dati. */
export type RtStatusReport = { state: 'ready' | 'busy' | 'offline' } & RtStatus;

export type ExecuteOutcome<T> =
  | { replay: false; result: T }
  | { replay: true; result: unknown };

/** Un'operazione con la stessa chiave è in corso o ha esito ignoto: va riconciliata, non ripetuta. */
export class OperationBlockedError extends LocalizedError {
  constructor(readonly record: OperationRecord) {
    super(
      msg(
        record.status === 'running'
          ? 'agent.operationRunning'
          : 'agent.operationUnknown',
      ),
    );
    this.name = 'OperationBlockedError';
  }
}

/**
 * Tiene il driver attivo e serializza le operazioni sul registratore.
 * Ogni operazione che cambia lo stato fiscale passa dal journal: stessa chiave, stesso esito, mai due emissioni.
 */
export class Agent {
  private driver: FiscalPrinterDriver | null = null;
  private descriptor: DriverDescriptor | null = null;
  private connected = false;
  private readonly queue = new Mutex();

  constructor(
    private readonly registry: DriverRegistry,
    private readonly journal: OperationJournal,
    private readonly logger: AgentLogger,
  ) {}

  info(): AgentInfo {
    return {
      configured: this.driver !== null,
      driver: this.descriptor && {
        id: this.descriptor.id,
        label: this.descriptor.label,
      },
      capabilities: this.driver?.capabilities ?? null,
    };
  }

  /** Cosa sta facendo l'agent adesso: serve a decidere se è sicuro riavviarlo (aggiornamento). */
  activity(): AgentActivity {
    const { running, unknown } = this.journal.openCounts();
    return {
      commandInFlight: this.queue.isLocked,
      runningOperations: running,
      unknownOperations: unknown,
    };
  }

  /** (Ri)configura il driver. Attende la fine dell'operazione in corso; una configurazione non valida lascia tutto com'era. */
  async configure(driverId: string | null, rawConfig: unknown): Promise<void> {
    let next: {
      descriptor: DriverDescriptor;
      driver: FiscalPrinterDriver;
    } | null = null;
    if (driverId !== null) {
      const descriptor = this.registry.get(driverId);
      if (!descriptor)
        throw new ConfigError(
          msg('agent.printerNotSupported', { id: driverId }),
        );
      next = {
        descriptor,
        driver: descriptor.create(descriptor.parseConfig(rawConfig), {
          logger: this.logger,
        }),
      };
    }
    await this.queue.runExclusive(async () => {
      await this.driver
        ?.disconnect()
        .catch((e: unknown) =>
          this.logger.warn('Chiusura del driver fallita', { error: String(e) }),
        );
      this.driver = next?.driver ?? null;
      this.descriptor = next?.descriptor ?? null;
      this.connected = false;
    });
  }

  async shutdown(): Promise<void> {
    await this.configure(null, null);
  }

  /** Stato per l'interfaccia: se il registratore sta lavorando risponde `busy` senza mettersi in coda. */
  async getStatus(): Promise<DeviceStatus> {
    if (!this.driver)
      throw new DriverError(
        'NOT_CONFIGURED',
        'not_sent',
        msg('agent.notConfigured'),
      );
    const busy: DeviceStatus = { state: 'busy', paperNearEnd: false };
    const status = await this.queue.tryRunExclusive(async () => {
      try {
        const driver = await this.ready();
        return await driver.getStatus();
      } catch (e) {
        if (
          e instanceof DriverError &&
          (e.code === 'OFFLINE' || e.outcome === 'not_sent')
        ) {
          return {
            state: 'offline',
            paperNearEnd: false,
          } satisfies DeviceStatus;
        }
        throw e;
      }
    });
    return status ?? busy;
  }

  /**
   * Stato del registratore telematico. Come `getStatus`: se un comando è in corso risponde `busy` senza mettersi in coda,
   * se la stampante non risponde `offline`; la lettura non passa dal journal (non emette nulla).
   */
  async getRtStatus(): Promise<RtStatusReport> {
    const driver = this.driver;
    if (!driver)
      throw new DriverError(
        'NOT_CONFIGURED',
        'not_sent',
        msg('agent.notConfigured'),
      );
    if (!driver.capabilities.rtStatus || !driver.getRtStatus)
      throw new DriverError(
        'UNSUPPORTED',
        'not_sent',
        msg('http.unsupportedCapability', {
          what: msg('http.capabilityRtStatus'),
        }),
      );
    const none = (state: 'busy' | 'offline'): RtStatusReport => ({
      state,
      isRT: null,
      inService: null,
      trainingMode: null,
      serialNumber: null,
      inServiceSince: null,
      journal: { usedPercent: null, nearEnd: null, full: null },
      transmission: null,
    });
    const report = await this.queue.tryRunExclusive(
      async (): Promise<RtStatusReport> => {
        try {
          const ready = await this.ready();
          return { state: 'ready', ...(await ready.getRtStatus!()) };
        } catch (e) {
          if (
            e instanceof DriverError &&
            (e.code === 'OFFLINE' || e.outcome === 'not_sent')
          )
            return none('offline');
          throw e;
        }
      },
    );
    return report ?? none('busy');
  }

  /** Stampa di prova non fiscale, idempotente come le altre operazioni (vedi `execute`). */
  testPrint(
    key: string,
    locale: Locale,
  ): Promise<ExecuteOutcome<TestPrintResult>> {
    return this.execute('test-print', key, null, (driver) =>
      runTestPrint(driver, key, locale),
    );
  }

  /**
   * Esegue `fn` sul driver in modo idempotente. `request` è il contenuto validato: serve per riconoscere
   * una chiave riusata con dati diversi.
   */
  async execute<T>(
    kind: OperationKind,
    key: string,
    request: unknown,
    fn: (driver: FiscalPrinterDriver) => Promise<T>,
  ): Promise<ExecuteOutcome<T>> {
    const begin: BeginResult = await this.journal.begin(
      key,
      kind,
      hashRequest(request),
    );
    if (begin.action === 'replay')
      return { replay: true, result: begin.result };
    if (begin.action === 'blocked')
      throw new OperationBlockedError(begin.record);

    return this.queue.runExclusive(async () => {
      let result: T;
      try {
        result = await fn(await this.ready());
      } catch (e) {
        const error = toDriverError(e);
        await this.journal
          .fail(key, {
            code: error.code,
            message: error.message,
            outcome: error.outcome,
          })
          .catch((je: unknown) => {
            this.logger.error('Journal non scritto dopo un errore', {
              key,
              error: String(je),
            });
          });
        throw error;
      }
      try {
        await this.journal.complete(key, result);
      } catch (e) {
        // Il documento è stato emesso: l'esito si restituisce comunque; al riavvio la chiave risulterà da riconciliare.
        this.logger.error('Journal non scritto dopo il successo', {
          key,
          error: String(e),
        });
      }
      return { replay: false, result } as const;
    });
  }

  /** Riconciliazione manuale: l'operatore ha verificato cosa ha emesso il registratore. */
  resolve(
    key: string,
    printed: boolean,
    result?: unknown,
  ): Promise<OperationRecord> {
    return this.journal.resolve(key, printed, result);
  }

  unresolvedOperations(): OperationRecord[] {
    return this.journal.unresolved();
  }

  operation(key: string): OperationRecord | undefined {
    return this.journal.get(key);
  }

  private async ready(): Promise<FiscalPrinterDriver> {
    const driver = this.driver;
    if (!driver)
      throw new DriverError(
        'NOT_CONFIGURED',
        'not_sent',
        msg('agent.notConfigured'),
      );
    if (!this.connected) {
      try {
        await driver.connect();
      } catch (e) {
        // La causa tecnica non arriva al gestionale, ma va nel log di chi installa.
        const cause = e instanceof DriverError ? (e.options.cause ?? e) : e;
        this.logger.warn('Connessione alla stampante non riuscita', {
          error: String(cause),
        });
        throw e instanceof DriverError
          ? e
          : new DriverError('OFFLINE', 'not_sent', msg('agent.unreachable'), {
              cause: e,
            });
      }
      this.connected = true;
    }
    return driver;
  }
}

/** Verifica la capacità e stampa: usata dall'API HTTP e dalla finestra impostazioni. */
export function runTestPrint(
  driver: FiscalPrinterDriver,
  key: string,
  locale: Locale,
): Promise<TestPrintResult> {
  if (!driver.capabilities.testPrint || !driver.testPrint)
    throw new DriverError(
      'UNSUPPORTED',
      'not_sent',
      msg('http.unsupportedCapability', {
        what: msg('http.capabilityTestPrint'),
      }),
    );
  return driver.testPrint({ idempotencyKey: key, locale });
}

/** Un errore che il driver non ha classificato è trattato come esito ignoto: mai dare per scontato che non sia partito. */
function toDriverError(e: unknown): DriverError {
  if (e instanceof DriverError) return e;
  return new DriverError(
    'UNKNOWN_OUTCOME',
    'unknown',
    msg('agent.unexpected'),
    { cause: e },
  );
}
