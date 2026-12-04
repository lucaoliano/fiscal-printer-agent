import {
  CustomConnectionError,
  CustomFiscalError,
  CustomFiscalPrinter,
  CustomOperationNotAllowedError,
  CustomProtocolError,
  CustomTimeoutError,
  Esc,
  type FiscalItem,
  type PrinterLogger,
} from '@lucaoliano/custom-fiscal-printer';
import { CUSTOM_DRIVER_ID } from './custom-rx-import';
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
  type NonFiscalRequest,
  type NonFiscalResult,
  type ReceiptLine,
  type ReceiptPayment,
  type ReceiptRequest,
  type ReceiptResult,
  type RefundRequest,
  type RtStatus,
  type TestPrintContext,
  type TestPrintResult,
  type VoidRequest,
  type ZReportResult,
} from '../driver';
import { msg, t, type Locale, type MessageKey, type MessageRef } from '../i18n';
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
  /** Indice (1..10) della forma di pagamento «buono» (gift card, buono da reso). Senza, il buono è rifiutato. */
  voucherPaymentId?: number;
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

/** Codici di errore del registratore (protocollo Custom) raggruppati per messaggio; il testo italiano è quello della libreria. */
const ERROR_MESSAGE_BY_CODE = new Map<number, MessageKey>();
for (const [key, codes] of [
  ['custom.err.tech', [2, 6, 15, 18, 19, 65, 66, 67, 68]],
  [
    'custom.err.illegal',
    [3, 5, 9, 24, 25, 30, 31, 32, 33, 35, 36, 40, 52, 53, 57],
  ],
  ['custom.err.state', [4, 54, 55]],
  ['custom.err.word', [7]],
  ['custom.err.busy', [8]],
  ['custom.err.totalOverflow', [10]],
  ['custom.err.itemAmount', [11]],
  ['custom.err.date', [12, 13, 14, 22]],
  ['custom.err.paperEmpty', [16]],
  ['custom.err.missingDevices', [17, 56]],
  ['custom.err.communication', [20]],
  ['custom.err.negativeTotal', [23]],
  ['custom.err.memoryDisconnected', [50]],
  ['custom.err.memoryFull', [51]],
  ['custom.err.coverOpen', [64]],
  ['custom.err.internalExtended', [99]],
] as const satisfies ReadonlyArray<readonly [MessageKey, readonly number[]]>) {
  for (const code of codes) ERROR_MESSAGE_BY_CODE.set(code, key);
}

/** Il messaggio di un rifiuto del registratore, traducibile (un codice sconosciuto resta generico, come nella libreria). */
export function printerErrorMessage(e: CustomFiscalError): MessageRef {
  const key = ERROR_MESSAGE_BY_CODE.get(e.code);
  const description = key
    ? msg(key as 'custom.err.tech')
    : msg('custom.err.generic', { code: e.code });
  return e.extendedCode
    ? msg('custom.err.withExtended', { description, code: e.extendedCode })
    : description;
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
    return new DriverError(
      codeForKind(e.kind),
      'rejected',
      printerErrorMessage(e),
      {
        retryable: RETRYABLE_KINDS.has(e.kind),
        cause: e,
      },
    );
  }
  if (e instanceof CustomOperationNotAllowedError) {
    if (partiallyPaid) return unknownOutcome(e);
    return new DriverError(
      'REJECTED',
      'rejected',
      msg('custom.operationRefused', { reason: e.message }),
      { cause: e },
    );
  }
  if (e instanceof RangeError) {
    return new DriverError(
      'VALIDATION',
      'not_sent',
      msg('custom.dataRejected', { reason: e.message }),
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
      msg('custom.noAnswerNothingIssued'),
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
        msg('custom.unexpectedBeforePayment'),
        { cause: e },
      );
}

function unknownOutcome(cause: unknown): DriverError {
  return new DriverError(
    'UNKNOWN_OUTCOME',
    'unknown',
    msg('custom.unknownOutcome'),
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
    testPrint: true,
    rtStatus: true,
    voucher: true,
    nonFiscal: true,
  };
  private printer: CustomFiscalPrinter | null = null;
  private vatTable: number[] | null = null;
  /** Dopo un errore, un riavvio o una riconnessione lo stato in memoria non è affidabile: prima di un documento si rilegge. */
  private needsRecovery = true;

  constructor(
    private readonly config: CustomDriverConfig,
    private readonly logger: DriverLogger,
    private readonly factory: PrinterFactory = defaultFactory,
    private readonly now: () => Date = () => new Date(),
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
      return {
        state,
        paperNearEnd: s.paperNearEnd,
        journalNearEnd: s.journalNearEnd,
        journalFull: s.journalEmpty,
      };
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
            msg('custom.refundNotDone', {
              reason: emitted.reason ?? msg('custom.refusedByPrinter'),
            }),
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
          msg('custom.voidNotDone', {
            reason: result.reason ?? msg('custom.refusedByPrinter'),
          }),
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

  /** Stampa di prova: documento non fiscale con testi fissi (nessun dato del cliente). */
  async testPrint(ctx: TestPrintContext): Promise<TestPrintResult> {
    const now = this.now();
    await this.nonFiscalDocument((width) =>
      testPrintLines(ctx.locale, now, width),
    );
    return { printedAt: now.toISOString() };
  }

  /** Documento non fiscale con il testo del gestionale, adattato alle colonne e ai caratteri della stampante. */
  async printNonFiscal(
    request: NonFiscalRequest,
    _ctx: ExecContext,
  ): Promise<NonFiscalResult> {
    const now = this.now();
    await this.nonFiscalDocument((width) => {
      const lines = request.lines.flatMap((line) => wrapAscii(line, width));
      // Il codice si stampa con le cifre leggibili sotto: se il lettore non lo prende si scrive a mano.
      return request.barcode
        ? [...lines, Esc.barcode('EAN13', request.barcode, { hri: true })]
        : lines;
    });
    return { printedAt: now.toISOString() };
  }

  /**
   * Apre, stampa e chiude un documento non fiscale: non tocca i totali fiscali.
   * Un errore dopo l'apertura chiude il documento se possibile; in ogni caso il prossimo comando riparte da `resetPrinter`,
   * che chiude un documento non fiscale rimasto aperto. Nulla di fiscale è mai emesso: gli errori non sono mai «esito ignoto».
   */
  private async nonFiscalDocument(
    content: (width: number) => string[],
  ): Promise<void> {
    const phase: Phase = { inPayment: false, registered: 0 };
    let opened = false;
    let printer: CustomFiscalPrinter | null = null;
    try {
      printer = await this.prepared();
      const width = Math.min(
        MAX_NORMAL_LINE,
        Math.max(MIN_NORMAL_LINE, printer.descriptionLength || 0),
      );
      const lines = content(width);
      await printer.transaction(async (tx) => {
        opened = true;
        await tx.beginNonFiscal({ printHeader: true });
        for (const line of lines) await tx.printNormal(line);
        await tx.endNonFiscal();
      });
    } catch (e) {
      this.needsRecovery = true;
      if (opened && printer) {
        await printer.endNonFiscal().catch(() => undefined);
      }
      throw mapCustomError(e, phase);
    }
  }

  /**
   * Stato del registratore telematico. Letture indipendenti: una che fallisce dà `null` per la sua parte.
   * Se cade il collegamento le altre si saltano; se nessuna lettura riesce l'errore è quello della prima.
   */
  async getRtStatus(): Promise<RtStatus> {
    const printer = this.require();
    const status: RtStatus = {
      isRT: null,
      inService: null,
      trainingMode: null,
      serialNumber: null,
      inServiceSince: null,
      journal: { usedPercent: null, nearEnd: null, full: null },
      transmission: null,
    };
    let succeeded = 0;
    let failure: DriverError | null = null;
    let linkDown = false;
    const read = async (fn: () => Promise<void>): Promise<void> => {
      if (linkDown) return;
      try {
        await fn();
        succeeded++;
      } catch (e) {
        const error = mapCustomError(e);
        failure ??= error;
        if (error.code === 'OFFLINE') linkDown = true;
        // Solo il codice: la matricola e i dati del registratore non vanno nel log.
        this.logger.warn('Lettura dello stato del registratore non riuscita', {
          code: error.code,
        });
      }
    };

    await read(async () => {
      const rt = await printer.getRTStatus();
      status.isRT = rt.isRT === true;
      status.inService = rt.inService === true;
      status.trainingMode = rt.trainingMode === true;
      status.serialNumber = parseSerial(rt.matrRt);
      status.inServiceSince = parseServiceDate(rt.dataInServizio);
    });
    await read(async () => {
      const s = await printer.getPrinterStatus();
      status.journal.nearEnd = s.journalNearEnd === true;
      status.journal.full = s.journalEmpty === true;
    });
    await read(async () => {
      status.journal.usedPercent = parsePercent(
        await printer.getDGFEPercentage(),
      );
    });
    await read(async () => {
      status.transmission = parseTransmission(
        await printer.getRTConnectionStatus(),
      );
    });
    if (succeeded === 0 && failure) throw failure;
    return status;
  }

  private require(): CustomFiscalPrinter {
    if (!this.printer)
      throw new DriverError('OFFLINE', 'not_sent', msg('custom.notConnected'));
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
      throw new DriverError('VALIDATION', 'not_sent', msg('custom.vatZero'));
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
      msg('custom.vatNotProgrammed', { rate: ratePercent }),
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
    const form = {
      card: {
        id: this.config.cardPaymentId,
        name: 'Carta',
        missing: 'custom.cardNotConfigured',
      },
      voucher: {
        id: this.config.voucherPaymentId,
        name: 'Buono',
        missing: 'custom.voucherNotConfigured',
      },
      other: {
        id: this.config.otherPaymentId,
        name: 'Altro',
        missing: 'custom.otherNotConfigured',
      },
    } as const;
    const { id, name, missing } = form[p.method];
    if (id === undefined) {
      throw new DriverError('VALIDATION', 'not_sent', msg(missing));
    }
    return { amountInCents: p.amountCents, description: name, paymentId: id };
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

/** Il registratore accetta al massimo 44 caratteri per riga di testo (sequenze di escape comprese). */
const MAX_NORMAL_LINE = 44;
/** Le stampanti a 58 mm hanno 32 colonne: sotto non si scende, anche se la descrizione degli articoli è più corta. */
const MIN_NORMAL_LINE = 32;

/** Testo della stampa di prova: solo ASCII (le code pagine dei registratori sono incerte), righe entro `width`. */
export function testPrintLines(
  locale: Locale,
  now: Date,
  width: number,
): string[] {
  const p = (n: number) => String(n).padStart(2, '0');
  const dateTime = `${p(now.getDate())}/${p(now.getMonth() + 1)}/${now.getFullYear()} ${p(now.getHours())}:${p(now.getMinutes())}`;
  return [
    t(locale, 'app.name'),
    t(locale, 'custom.testPrint.heading'),
    t(locale, 'custom.testPrint.dateTime', { dateTime }),
    t(locale, 'custom.testPrint.ok'),
    t(locale, 'custom.testPrint.noValue'),
  ].flatMap((line) => wrapAscii(line, width));
}

/** Toglie accenti e simboli non ASCII e va a capo entro `width` colonne (anche una parola più lunga della riga). */
export function wrapAscii(text: string, width: number): string[] {
  const clean = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d\u00ab\u00bb]/g, '"')
    .replace(/\u00d7/g, 'x')
    .replace(/\u20ac/g, 'EUR')
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/\s+/g, ' ')
    .trim();
  const lines: string[] = [];
  let current = '';
  for (let word of clean.split(' ')) {
    while (word.length > width) {
      if (current) {
        lines.push(current);
        current = '';
      }
      lines.push(word.slice(0, width));
      word = word.slice(width);
    }
    if (current && current.length + 1 + word.length > width) {
      lines.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/** Matricola: solo lettere e cifre, fino a 16 caratteri; qualunque altra cosa è «non letta». */
export function parseSerial(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  return /^[A-Za-z0-9]{1,16}$/.test(v) ? v : null;
}

/** `GGMMAA` → `AAAA-MM-GG` (secolo 20xx); `null` se vuota, non numerica o non è una data reale. */
export function parseServiceDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{2})(\d{2})(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = 2000 + Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  )
    return null;
  return `${year}-${m[2]}-${m[1]}`;
}

/** Percentuale 0-100 con un decimale; non finita o fuori scala → `null`. */
export function parsePercent(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  if (raw < 0 || raw > 100) return null;
  return Math.round(raw * 10) / 10;
}

function errorCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  return /^[A-Za-z0-9]{1,3}$/.test(v) ? v : null;
}

const isZeroCode = (code: string | null) => code === null || /^0+$/.test(code);

/**
 * Ultimo invio telematico (1510): `commandStatus` «1» = riuscito, `httpError` 200 = riuscito, gli altri codici
 * sono errori se diversi da zero. Una risposta vuota vuol dire «non disponibile» (`null`).
 */
export function parseTransmission(raw: {
  commandStatus?: unknown;
  applError?: unknown;
  httpError?: unknown;
  xmlError?: unknown;
}): RtStatus['transmission'] {
  const status =
    typeof raw.commandStatus === 'string' ? raw.commandStatus.trim() : '';
  const errorCodes = {
    application: errorCode(raw.applError),
    http: errorCode(raw.httpError),
    xml: errorCode(raw.xmlError),
  };
  if (status === '' && Object.values(errorCodes).every((c) => c === null))
    return null;
  const httpFailed =
    errorCodes.http !== null &&
    !isZeroCode(errorCodes.http) &&
    !/^2\d\d$/.test(errorCodes.http);
  const failed =
    !isZeroCode(errorCodes.application) ||
    !isZeroCode(errorCodes.xml) ||
    httpFailed;
  return { ok: failed ? false : status === '1' ? true : null, errorCodes };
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
): MessageRef {
  const c = config.connection;
  const base =
    c.kind === 'tcp'
      ? msg('custom.unreachableTcp', { host: c.host, port: c.port })
      : msg('custom.unreachableSerial', { path: c.path });
  // Collegata ma senza risposta leggibile: di solito il protocollo scelto non è quello della stampante.
  const answeredBadly =
    cause instanceof CustomTimeoutError || cause instanceof CustomProtocolError;
  return answeredBadly ? msg('custom.unreachableProtocol', { base }) : base;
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
      throw new ConfigError(msg('custom.serialInvalid'));
    }
    const baudRate =
      o.baudRate === undefined || o.baudRate === ''
        ? 19200
        : Number(o.baudRate);
    if (!(BAUD_RATES as readonly number[]).includes(baudRate)) {
      throw new ConfigError(
        msg('custom.baudInvalid', { rates: BAUD_RATES.join(', ') }),
      );
    }
    return { kind: 'serial', path, baudRate };
  }
  if (kind !== 'tcp') throw new ConfigError(msg('custom.connectionInvalid'));
  const host = typeof o.host === 'string' ? o.host.trim() : '';
  if (!/^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(host)) {
    throw new ConfigError(msg('custom.hostInvalid'));
  }
  const port = o.port === undefined || o.port === '' ? 9100 : Number(o.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(msg('custom.portInvalid'));
  }
  return { kind: 'tcp', host, port };
}

function parseProtocol(value: unknown): CustomProtocol {
  if (value === undefined || value === null || value === '') {
    return DEFAULT_PROTOCOL;
  }
  if (!(PROTOCOLS as readonly unknown[]).includes(value)) {
    throw new ConfigError(msg('custom.protocolInvalid'));
  }
  return value as CustomProtocol;
}

function parseConfig(raw: unknown): CustomDriverConfig {
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<
    string,
    unknown
  >;
  const paymentId = (value: unknown, what: MessageRef): number | undefined => {
    if (value === undefined || value === null || value === '') return undefined;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 10) {
      throw new ConfigError(msg('custom.paymentIdInvalid', { what }));
    }
    return n;
  };
  return {
    connection: parseConnection(o),
    protocol: parseProtocol(o.protocol),
    cardPaymentId: paymentId(o.cardPaymentId, msg('custom.name.cardPayment')),
    voucherPaymentId: paymentId(
      o.voucherPaymentId,
      msg('custom.name.voucherPayment'),
    ),
    otherPaymentId: paymentId(
      o.otherPaymentId,
      msg('custom.name.otherPayment'),
    ),
  };
}

export function createCustomDescriptor(
  factory?: PrinterFactory,
): DriverDescriptor<CustomDriverConfig> {
  return {
    id: CUSTOM_DRIVER_ID,
    label: 'Custom RT (Q3X-F, Kube II-F, Big Plus)',
    fields: (locale: Locale) => [
      {
        key: 'connection',
        label: t(locale, 'custom.field.connection'),
        type: 'select',
        required: true,
        options: [
          { value: 'tcp', label: t(locale, 'custom.option.tcp') },
          { value: 'serial', label: t(locale, 'custom.option.serial') },
        ],
        defaultValue: 'tcp',
      },
      {
        key: 'host',
        label: t(locale, 'custom.field.host'),
        type: 'text',
        required: true,
        visibleWhen: { key: 'connection', values: ['tcp'] },
      },
      {
        key: 'port',
        label: t(locale, 'custom.field.port'),
        type: 'number',
        required: false,
        defaultValue: 9100,
        visibleWhen: { key: 'connection', values: ['tcp'] },
      },
      {
        key: 'path',
        label: t(locale, 'custom.field.path'),
        type: 'serial-port',
        required: true,
        visibleWhen: { key: 'connection', values: ['serial'] },
      },
      {
        key: 'baudRate',
        label: t(locale, 'custom.field.baudRate'),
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
        label: t(locale, 'custom.field.protocol'),
        type: 'select',
        required: true,
        options: [
          { value: 'custom', label: t(locale, 'custom.option.protocolCustom') },
          {
            value: 'custom-dll',
            label: t(locale, 'custom.option.protocolCustomDll'),
          },
        ],
        defaultValue: DEFAULT_PROTOCOL,
        hint: t(locale, 'custom.hint.protocol'),
      },
      {
        key: 'cardPaymentId',
        label: t(locale, 'custom.field.cardPayment'),
        type: 'number',
        required: false,
      },
      {
        key: 'voucherPaymentId',
        label: t(locale, 'custom.field.voucherPayment'),
        type: 'number',
        required: false,
      },
      {
        key: 'otherPaymentId',
        label: t(locale, 'custom.field.otherPayment'),
        type: 'number',
        required: false,
      },
    ],
    parseConfig,
    create: (config: CustomDriverConfig, deps: DriverDeps) =>
      new CustomDriver(config, deps.logger, factory),
  };
}
