import {
  CustomConnectionError,
  CustomFiscalError,
  CustomFiscalPrinter,
  CustomOperationNotAllowedError,
  CustomProtocolError,
  CustomTimeoutError,
  type FiscalItem,
  type PrinterLogger,
} from '@lucaoliano/custom-fiscal-printer';
import {
  ConfigError,
  DriverError,
  type DeviceStatus,
  type DocumentReference,
  type DriverDeps,
  type DriverDescriptor,
  type DriverErrorCode,
  type DriverLogger,
  type ExecContext,
  type FiscalPrinterDriver,
  type ReceiptLine,
  type ReceiptPayment,
  type ReceiptRequest,
  type ReceiptResult,
  type RefundRequest,
  type VoidRequest,
  type ZReportResult,
} from '../driver';
import { lineTotalCents, totalCents } from '../validation';

export type CustomConnection =
  | { kind: 'tcp'; host: string; port: number }
  | { kind: 'serial'; path: string; baudRate: number };

export const BAUD_RATES = [9600, 19200, 38400, 57600, 115200] as const;

/** Parametro (910) PROTOCOLLO della stampante: `custom` = CUSTOM (pacchetti STX/ETX), `custom-dll` = CUSTOM DLL. */
export const PROTOCOLS = ['custom', 'custom-dll'] as const;
export type CustomProtocol = (typeof PROTOCOLS)[number];
export const DEFAULT_PROTOCOL: CustomProtocol = 'custom';

export interface CustomDriverConfig {
  connection: CustomConnection;
  /** Protocollo impostato sulla stampante: la libreria deve parlare lo stesso. */
  protocol: CustomProtocol;
  /** Indice (1..10) della forma di pagamento «carta» programmata nella stampante. Senza, la carta è rifiutata. */
  cardPaymentId?: number;
  /** Indice (1..10) della forma di pagamento usata per «altro». Senza, «altro» è rifiutato. */
  otherPaymentId?: number;
}

export type PrinterFactory = (
  config: CustomDriverConfig,
  logger: PrinterLogger,
) => CustomFiscalPrinter;

const defaultFactory: PrinterFactory = (config, logger) =>
  new CustomFiscalPrinter(
    config.connection.kind === 'tcp'
      ? {
          type: 'tcp',
          host: config.connection.host,
          port: config.connection.port,
          timeout: 8000,
          reconnect: true,
        }
      : {
          type: 'serial',
          path: config.connection.path,
          baudRate: config.connection.baudRate,
          dataBits: 8,
          parity: 'none',
          stopBits: 1,
          timeout: 8000,
          reconnect: true,
        },
    // Il polling dei sensori lo fa l'agent su richiesta; il log dei frame (dati del cliente) non va mai in chiaro.
    { statusPolling: false, logger, protocol: config.protocol },
  );

/**
 * Fase di un'operazione, per decidere se un errore lascia o no un documento emesso:
 * prima del primo pagamento non c'è nulla di fiscale; dal primo pagamento in poi, un errore dopo l'invio è esito ignoto.
 */
interface Phase {
  inPayment: boolean;
  /** Pagamenti già accettati dal registratore. */
  registered: number;
}

const RETRYABLE_KINDS = new Set([
  'BUSY',
  'PAPER_EMPTY',
  'COVER_OPEN',
  'COMMUNICATION',
]);

function codeForKind(kind: CustomFiscalError['kind']): DriverErrorCode {
  switch (kind) {
    case 'BUSY':
      return 'BUSY';
    case 'PAPER_EMPTY':
      return 'PAPER_OUT';
    case 'COVER_OPEN':
      return 'COVER_OPEN';
    case 'COMMUNICATION':
      return 'OFFLINE';
    default:
      return 'REJECTED';
  }
}

/** Traduce gli errori della libreria nel contratto dell'agent, tenendo conto di cosa può essere già stato emesso. */
export function mapCustomError(
  e: unknown,
  phase: Phase = { inPayment: false, registered: 0 },
): DriverError {
  if (e instanceof DriverError) return e;
  const partiallyPaid = phase.registered > 0;

  if (e instanceof CustomFiscalError) {
    // Il registratore ha risposto con un rifiuto: se non ha ancora accettato pagamenti, non è stato emesso nulla.
    if (partiallyPaid) return unknownOutcome(e);
    return new DriverError(codeForKind(e.kind), 'rejected', e.message, {
      retryable: RETRYABLE_KINDS.has(e.kind),
      cause: e,
    });
  }
  if (e instanceof CustomOperationNotAllowedError) {
    if (partiallyPaid) return unknownOutcome(e);
    return new DriverError(
      'REJECTED',
      'rejected',
      `Operazione rifiutata dal registratore: ${e.message}.`,
      { cause: e },
    );
  }
  if (e instanceof RangeError) {
    return new DriverError(
      'VALIDATION',
      'not_sent',
      `Dati non accettati dal registratore: ${e.message}`,
      { cause: e },
    );
  }
  if (
    e instanceof CustomTimeoutError ||
    e instanceof CustomConnectionError ||
    e instanceof CustomProtocolError
  ) {
    const left = e.sent !== false; // il comando è partito per intero verso il registratore
    if (phase.inPayment && (left || partiallyPaid)) return unknownOutcome(e);
    return new DriverError(
      'OFFLINE',
      'not_sent',
      'La stampante non risponde: nessun documento è stato emesso, riprova.',
      {
        cause: e,
      },
    );
  }
  return phase.inPayment
    ? unknownOutcome(e)
    : new DriverError(
        'OFFLINE',
        'not_sent',
        'Errore imprevisto prima del pagamento: nessun documento emesso.',
        { cause: e },
      );
}

function unknownOutcome(cause: unknown): DriverError {
  return new DriverError(
    'UNKNOWN_OUTCOME',
    'unknown',
    "Non è noto se il documento sia stato emesso: controlla lo scontrino stampato e riconcilia l'operazione.",
    { cause },
  );
}

/** `AAAA-MM-GG` → `GGMMAA`, il formato che il registratore vuole per la data del documento. */
export function toDdMmYy(date: string): string {
  const [y, m, d] = date.split('-');
  return `${d}${m}${y.slice(2)}`;
}

export class CustomDriver implements FiscalPrinterDriver {
  readonly capabilities = {
    refund: true,
    void: true,
    lottery: true,
    xReport: true,
  };
  private printer: CustomFiscalPrinter | null = null;
  private vatTable: number[] | null = null;
  /** Dopo un errore, un riavvio o una riconnessione lo stato in memoria non è affidabile: prima di un documento si rilegge. */
  private needsRecovery = true;

  constructor(
    private readonly config: CustomDriverConfig,
    private readonly logger: DriverLogger,
    private readonly factory: PrinterFactory = defaultFactory,
  ) {}

  async connect(): Promise<void> {
    await this.disconnect();
    const printer = this.factory(this.config, safeLogger(this.logger));
    printer.on('reconnected', () => {
      this.needsRecovery = true;
      this.vatTable = null;
    });
    try {
      await printer.connect();
    } catch (e) {
      await printer.disconnect().catch(() => undefined);
      throw new DriverError(
        'OFFLINE',
        'not_sent',
        describeUnreachable(this.config, e),
        {
          cause: e,
        },
      );
    }
    this.printer = printer;
    this.needsRecovery = true;
    this.vatTable = null;
  }

  async disconnect(): Promise<void> {
    const printer = this.printer;
    this.printer = null;
    await printer?.disconnect().catch(() => undefined);
  }

  async getStatus(): Promise<DeviceStatus> {
    const printer = this.require();
    try {
      const s = await printer.getPrinterStatus();
      const state = s.coverOpen
        ? 'cover_open'
        : s.paperEmpty
          ? 'paper_out'
          : 'ready';
      return { state, paperNearEnd: s.paperNearEnd };
    } catch (e) {
      throw mapCustomError(e);
    }
  }

  async printReceipt(
    request: ReceiptRequest,
    _ctx: ExecContext,
  ): Promise<ReceiptResult> {
    const phase: Phase = { inPayment: false, registered: 0 };
    const total = totalCents(request.lines);
    let started = false;
    try {
      const printer = await this.prepared();
      const items = await this.items(printer, request.lines);
      const payments = request.payments.map((p) => this.paymentFor(p));

      started = true;
      await printer.transaction(async (tx) => {
        await tx.beginFiscalReceipt({
          lotteryCode: request.lotteryCode,
          fiscalCode: request.fiscalCode,
          trailerLines: request.footerLines,
        });
        for (const item of items) await tx.printRecItem(item);
        phase.inPayment = true;
        for (const [i, payment] of payments.entries()) {
          await tx.printRecTotal({
            ...payment,
            expectedTotalInCents: i === 0 ? total : undefined,
          });
          phase.registered++;
        }
        await tx.endFiscalReceipt();
      });
    } catch (e) {
      if (started) this.needsRecovery = true;
      throw mapCustomError(e, phase);
    }
    return { totalCents: total, ...(await this.documentNumbers()) };
  }

  async printRefund(
    request: RefundRequest,
    _ctx: ExecContext,
  ): Promise<ReceiptResult> {
    const phase: Phase = { inPayment: false, registered: 0 };
    const total = totalCents(request.lines);
    let started = false;
    try {
      const printer = await this.prepared();
      const items = await this.items(printer, request.lines);
      started = true;
      await printer.transaction(async (tx) => {
        const emitted = await tx.printRefundReceipt({
          docRef: this.docRef(request.reference),
          deviceSerial: request.reference.deviceSerial,
        });
        if (!emitted.emitted) {
          throw new DriverError(
            'REJECTED',
            'rejected',
            `Reso non eseguito: ${emitted.reason ?? 'rifiutato dal registratore'}.`,
          );
        }
        // Il documento di reso resta aperto: si registrano gli articoli resi e si chiude, senza incasso.
        for (const item of items) await tx.printRecItem(item);
        phase.inPayment = true;
        await tx.printRecTotal({ amountInCents: total });
        await tx.endFiscalReceipt();
      });
    } catch (e) {
      if (started) this.needsRecovery = true;
      throw mapCustomError(e, phase);
    }
    return { totalCents: total };
  }

  async voidReceipt(
    request: VoidRequest,
    _ctx: ExecContext,
  ): Promise<ReceiptResult> {
    const phase: Phase = { inPayment: true, registered: 0 };
    try {
      const printer = await this.prepared();
      const result = await printer.printVoidReceipt({
        docRef: this.docRef(request.reference),
        deviceSerial: request.reference.deviceSerial,
      });
      if (!result.emitted) {
        throw new DriverError(
          'REJECTED',
          'rejected',
          `Annullo non eseguito: ${result.reason ?? 'rifiutato dal registratore'}.`,
        );
      }
      // Se l'annullo non è stato chiuso dalla stampante stessa, il documento resta aperto e va chiuso.
      if (result.documentOpen) await printer.endFiscalReceipt();
    } catch (e) {
      this.needsRecovery = true;
      throw mapCustomError(e, phase);
    }
    return { totalCents: 0 };
  }

  async closeDay(_ctx: ExecContext): Promise<ZReportResult> {
    const phase: Phase = { inPayment: true, registered: 0 };
    try {
      const printer = await this.prepared();
      await printer.printZReport();
    } catch (e) {
      this.needsRecovery = true;
      throw mapCustomError(e, phase);
    }
    try {
      return { zReportNumber: await this.require().getZReportNumber() };
    } catch (e) {
      this.logger.warn('Z eseguito ma numero non letto', { error: String(e) });
      return {};
    }
  }

  async printXReport(_ctx: ExecContext): Promise<void> {
    const phase: Phase = { inPayment: true, registered: 0 };
    try {
      const printer = await this.prepared();
      await printer.printXReport();
    } catch (e) {
      this.needsRecovery = true;
      throw mapCustomError(e, phase);
    }
  }

  private require(): CustomFiscalPrinter {
    if (!this.printer)
      throw new DriverError('OFFLINE', 'not_sent', 'Stampante non connessa.');
    return this.printer;
  }

  /** Prima di un documento riporta la stampante allo stato libero: `resetPrinter` rilegge lo stato reale dal registratore. */
  private async prepared(): Promise<CustomFiscalPrinter> {
    const printer = this.require();
    if (this.needsRecovery) {
      await printer.resetPrinter();
      this.needsRecovery = false;
    }
    return printer;
  }

  private docRef(ref: DocumentReference) {
    return {
      zReport: ref.zReportNumber,
      ticketNumber: ref.documentNumber,
      date: toDdMmYy(ref.date),
    };
  }

  private async items(
    printer: CustomFiscalPrinter,
    lines: readonly ReceiptLine[],
  ): Promise<FiscalItem[]> {
    const items: FiscalItem[] = [];
    for (const line of lines) {
      items.push({
        description: line.description,
        quantity: line.quantity,
        unitPriceInCents: line.unitPriceCents,
        priceInCents: lineTotalCents(line),
        vatRate: await this.vatIndex(printer, line.vatRatePercent),
      });
    }
    return items;
  }

  /** Indice (1..6) dell'aliquota nella tabella IVA programmata nella stampante. */
  private async vatIndex(
    printer: CustomFiscalPrinter,
    ratePercent: number,
  ): Promise<number> {
    if (ratePercent === 0) {
      throw new DriverError(
        'VALIDATION',
        'not_sent',
        'Aliquota 0%: la gestione di esenti e non imponibili va configurata con un reparto.',
      );
    }
    for (const refresh of [false, true]) {
      if (refresh || !this.vatTable)
        this.vatTable = await printer.getVatTable();
      const i = this.vatTable.indexOf(ratePercent);
      if (i !== -1) return i + 1;
    }
    throw new DriverError(
      'VALIDATION',
      'not_sent',
      `L'aliquota IVA ${ratePercent}% non è programmata nella stampante.`,
    );
  }

  /** Forma di pagamento: i contanti usano il pagamento standard, le altre solo se programmate e indicate nelle impostazioni. */
  private paymentFor(p: ReceiptPayment): {
    amountInCents: number;
    description: string;
    paymentId?: number;
  } {
    if (p.method === 'cash')
      return { amountInCents: p.amountCents, description: 'Contanti' };
    const id =
      p.method === 'card'
        ? this.config.cardPaymentId
        : this.config.otherPaymentId;
    if (id === undefined) {
      throw new DriverError(
        'VALIDATION',
        'not_sent',
        `Pagamento ${p.method === 'card' ? 'con carta' : 'altro'} non configurato: indica nelle impostazioni la forma di pagamento programmata nella stampante.`,
      );
    }
    return {
      amountInCents: p.amountCents,
      description: p.method === 'card' ? 'Carta' : 'Altro',
      paymentId: id,
    };
  }

  /**
   * Numero del documento e della Z letti DOPO l'emissione. Se la lettura fallisce lo scontrino è comunque emesso:
   * si restituisce senza numeri, mai come errore.
   */
  private async documentNumbers(): Promise<
    Pick<ReceiptResult, 'documentNumber' | 'zReportNumber'>
  > {
    try {
      const printer = this.require();
      const [daily, lastZ] = [
        await printer.readDailyTotals(),
        await printer.getZReportNumber(),
      ];
      return { documentNumber: daily.receiptNumber, zReportNumber: lastZ + 1 };
    } catch (e) {
      this.logger.warn('Scontrino emesso ma numeri del documento non letti', {
        error: String(e),
      });
      return {};
    }
  }
}

/** Alla libreria si passano solo i messaggi di avviso, senza i frame (contengono codice fiscale e lotteria del cliente). */
function safeLogger(logger: DriverLogger): PrinterLogger {
  return {
    warn: (message, meta) => {
      const { frame: _frame, ...rest } = meta ?? {};
      logger.warn(message, rest);
    },
  };
}

function describeUnreachable(
  config: CustomDriverConfig,
  cause: unknown,
): string {
  const c = config.connection;
  const base =
    c.kind === 'tcp'
      ? `Stampante non raggiungibile su ${c.host}:${c.port}.`
      : `Stampante non raggiungibile sulla porta seriale ${c.path}: controlla il cavo e che nessun altro programma la usi.`;
  // Collegata ma senza risposta leggibile: di solito il protocollo scelto non è quello della stampante.
  const answeredBadly =
    cause instanceof CustomTimeoutError || cause instanceof CustomProtocolError;
  return answeredBadly
    ? `${base} Se la stampante è accesa e il collegamento è giusto, controlla che «Protocollo» sia lo stesso impostato nella stampante, in (910) PARAMETRI COMUNICAZ. → PROTOCOLLO.`
    : base;
}

function parseConnection(o: Record<string, unknown>): CustomConnection {
  const kind =
    o.connection === undefined || o.connection === '' ? 'tcp' : o.connection;
  if (kind === 'serial') {
    const path = typeof o.path === 'string' ? o.path.trim() : '';
    if (
      path.includes('..') ||
      !/^(\/dev\/[A-Za-z0-9._/-]{1,100}|COM[0-9]{1,3})$/.test(path)
    ) {
      throw new ConfigError(
        "Porta seriale non valida: scegli una porta dall'elenco (per esempio /dev/ttyACM0 o COM3).",
      );
    }
    const baudRate =
      o.baudRate === undefined || o.baudRate === ''
        ? 19200
        : Number(o.baudRate);
    if (!(BAUD_RATES as readonly number[]).includes(baudRate)) {
      throw new ConfigError(
        `Velocità non valida: usa ${BAUD_RATES.join(', ')} baud.`,
      );
    }
    return { kind: 'serial', path, baudRate };
  }
  if (kind !== 'tcp')
    throw new ConfigError(
      'Collegamento non valido: scegli Ethernet o porta seriale.',
    );
  const host = typeof o.host === 'string' ? o.host.trim() : '';
  if (!/^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(host)) {
    throw new ConfigError(
      'Indirizzo della stampante non valido: indica un indirizzo IP o un nome, senza http:// né porta.',
    );
  }
  const port = o.port === undefined || o.port === '' ? 9100 : Number(o.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError('Porta non valida: serve un numero da 1 a 65535.');
  }
  return { kind: 'tcp', host, port };
}

function parseProtocol(value: unknown): CustomProtocol {
  if (value === undefined || value === null || value === '') {
    return DEFAULT_PROTOCOL;
  }
  if (!(PROTOCOLS as readonly unknown[]).includes(value)) {
    throw new ConfigError(
      'Protocollo non valido: scegli «Custom» o «Custom DLL», come impostato nella stampante.',
    );
  }
  return value as CustomProtocol;
}

function parseConfig(raw: unknown): CustomDriverConfig {
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<
    string,
    unknown
  >;
  const paymentId = (value: unknown, what: string): number | undefined => {
    if (value === undefined || value === null || value === '') return undefined;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 10) {
      throw new ConfigError(
        `${what}: serve un numero da 1 a 10, come programmato nella stampante.`,
      );
    }
    return n;
  };
  return {
    connection: parseConnection(o),
    protocol: parseProtocol(o.protocol),
    cardPaymentId: paymentId(o.cardPaymentId, 'Forma di pagamento «carta»'),
    otherPaymentId: paymentId(o.otherPaymentId, 'Forma di pagamento «altro»'),
  };
}

export function createCustomDescriptor(
  factory?: PrinterFactory,
): DriverDescriptor<CustomDriverConfig> {
  return {
    id: 'custom-rt',
    label: 'Custom RT (Q3X-F, Kube II-F, Big Plus)',
    fields: [
      {
        key: 'connection',
        label: 'Collegamento',
        type: 'select',
        required: true,
        options: [
          { value: 'tcp', label: 'Ethernet (TCP/IP)' },
          { value: 'serial', label: 'Porta seriale / USB' },
        ],
        defaultValue: 'tcp',
      },
      {
        key: 'host',
        label: 'Indirizzo IP',
        type: 'text',
        required: true,
        visibleWhen: { key: 'connection', values: ['tcp'] },
      },
      {
        key: 'port',
        label: 'Porta',
        type: 'number',
        required: false,
        defaultValue: 9100,
        visibleWhen: { key: 'connection', values: ['tcp'] },
      },
      {
        key: 'path',
        label: 'Porta seriale',
        type: 'serial-port',
        required: true,
        visibleWhen: { key: 'connection', values: ['serial'] },
      },
      {
        key: 'baudRate',
        label: 'Velocità (baud)',
        type: 'select',
        required: false,
        options: BAUD_RATES.map((b) => ({
          value: String(b),
          label: String(b),
        })),
        defaultValue: '19200',
        visibleWhen: { key: 'connection', values: ['serial'] },
      },
      {
        key: 'protocol',
        label: 'Protocollo',
        type: 'select',
        required: true,
        options: [
          { value: 'custom', label: 'Custom' },
          { value: 'custom-dll', label: 'Custom DLL' },
        ],
        defaultValue: DEFAULT_PROTOCOL,
        hint: 'Scegli il valore mostrato nel menu di programmazione della stampante, in (910) PARAMETRI COMUNICAZ. → PROTOCOLLO.',
      },
      {
        key: 'cardPaymentId',
        label: 'Forma di pagamento «carta» (1-10)',
        type: 'number',
        required: false,
      },
      {
        key: 'otherPaymentId',
        label: 'Forma di pagamento «altro» (1-10)',
        type: 'number',
        required: false,
      },
    ],
    parseConfig,
    create: (config: CustomDriverConfig, deps: DriverDeps) =>
      new CustomDriver(config, deps.logger, factory),
  };
}
