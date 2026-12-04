/**
 * Contratto tra l'agent (API REST, journal, impostazioni) e i driver dei registratori telematici.
 * Un driver traduce queste operazioni nel protocollo del suo modello; l'API esposta non cambia.
 */

import { LocalizedError, type Locale, type MessageRef } from './i18n';

export type DeviceState =
  | 'ready'
  | 'busy'
  | 'offline'
  | 'paper_out'
  | 'cover_open'
  | 'error';

export interface DeviceStatus {
  state: DeviceState;
  paperNearEnd: boolean;
  /** Giornale elettronico in esaurimento, se il modello lo sa dire. */
  journalNearEnd?: boolean;
  /** Giornale elettronico esaurito, se il modello lo sa dire. */
  journalFull?: boolean;
  /** Giornata fiscale aperta, se il modello lo sa dire. */
  fiscalDayOpen?: boolean;
}

export interface DriverCapabilities {
  refund: boolean;
  void: boolean;
  lottery: boolean;
  xReport: boolean;
  /** Stampa di prova non fiscale (`testPrint`). */
  testPrint: boolean;
  /** Lettura dello stato del registratore telematico (`getRtStatus`). */
  rtStatus: boolean;
  /** Buono (gift card, buono da reso) come forma di pagamento. */
  voucher: boolean;
  /** Documento non fiscale con testo scelto dal gestionale (`printNonFiscal`). */
  nonFiscal: boolean;
}

export interface ReceiptLine {
  description: string;
  quantity: number;
  /** Prezzo unitario IVA inclusa, in centesimi. */
  unitPriceCents: number;
  /** Aliquota IVA in percentuale (22, 10, 4, 0...). Il driver la traduce nella sua tabella o rifiuta. */
  vatRatePercent: number;
}

export type PaymentMethod = 'cash' | 'card' | 'voucher' | 'other';

export interface ReceiptPayment {
  method: PaymentMethod;
  amountCents: number;
}

export interface ReceiptRequest {
  lines: ReceiptLine[];
  payments: ReceiptPayment[];
  /** Codice lotteria degli scontrini del cliente: 8 caratteri alfanumerici maiuscoli. */
  lotteryCode?: string;
  /** Codice fiscale del cliente, per le detrazioni. */
  fiscalCode?: string;
  /** Righe di cortesia in calce. */
  footerLines?: string[];
}

/** Riferimento al documento commerciale originale di un reso o di un annullo. */
export interface DocumentReference {
  zReportNumber: number;
  documentNumber: number;
  /** AAAA-MM-GG */
  date: string;
  /** Matricola del registratore che ha emesso il documento. */
  deviceSerial: string;
}

export interface RefundRequest {
  reference: DocumentReference;
  lines: ReceiptLine[];
}

export interface VoidRequest {
  reference: DocumentReference;
}

export interface ReceiptResult {
  totalCents: number;
  documentNumber?: number;
  zReportNumber?: number;
  /** ISO 8601, se il registratore la restituisce. */
  issuedAt?: string;
}

export interface ZReportResult {
  zReportNumber?: number;
}

export interface ExecContext {
  idempotencyKey: string;
}

/** La stampa di prova ha testi fissi: la lingua serve a scriverli sullo scontrino. */
export interface TestPrintContext extends ExecContext {
  locale: Locale;
}

export interface TestPrintResult {
  /** ISO 8601, ora locale dell'agent al momento della stampa. */
  printedAt: string;
}

/** Documento non fiscale (scontrino regalo, ricevuta di un buono): testo semplice e, se serve, un codice a barre in calce. */
export interface NonFiscalRequest {
  lines: string[];
  /** Codice EAN-13 (13 cifre, cifra di controllo verificata). */
  barcode?: string;
}

export interface NonFiscalResult {
  /** ISO 8601, ora dell'agent al momento della stampa. */
  printedAt: string;
}

/**
 * Stato del registratore telematico. Ogni lettura è indipendente: `null` = non letta o non interpretabile.
 * Nessun testo grezzo del registratore arriva fin qui.
 */
export interface RtStatus {
  /** Il dispositivo risponde come registratore telematico. */
  isRT: boolean | null;
  inService: boolean | null;
  /** Modalità addestramento: i documenti non hanno valore fiscale. */
  trainingMode: boolean | null;
  /** Matricola del registratore: solo al client autenticato, mai nei log. */
  serialNumber: string | null;
  /** AAAA-MM-GG */
  inServiceSince: string | null;
  journal: {
    /** Memoria del giornale elettronico occupata, 0-100. */
    usedPercent: number | null;
    nearEnd: boolean | null;
    full: boolean | null;
  };
  /** Ultimo invio all'Agenzia delle Entrate; `null` se non leggibile. */
  transmission: {
    /** `null` = la risposta non permette di dirlo. */
    ok: boolean | null;
    /** Codici di errore a 1-3 caratteri; `null` = vuoto o non interpretabile. */
    errorCodes: {
      application: string | null;
      http: string | null;
      xml: string | null;
    };
  } | null;
}

export interface FiscalPrinterDriver {
  readonly capabilities: DriverCapabilities;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  getStatus(): Promise<DeviceStatus>;
  printReceipt(
    request: ReceiptRequest,
    ctx: ExecContext,
  ): Promise<ReceiptResult>;
  printRefund(request: RefundRequest, ctx: ExecContext): Promise<ReceiptResult>;
  voidReceipt(request: VoidRequest, ctx: ExecContext): Promise<ReceiptResult>;
  closeDay(ctx: ExecContext): Promise<ZReportResult>;
  printXReport(ctx: ExecContext): Promise<void>;
  /** Presente solo se `capabilities.testPrint`. */
  testPrint?(ctx: TestPrintContext): Promise<TestPrintResult>;
  /** Presente solo se `capabilities.nonFiscal`. Non emette nulla di fiscale: gli errori non sono mai «esito ignoto». */
  printNonFiscal?(
    request: NonFiscalRequest,
    ctx: ExecContext,
  ): Promise<NonFiscalResult>;
  /** Presente solo se `capabilities.rtStatus`. Lancia solo se nessuna lettura è riuscita. */
  getRtStatus?(): Promise<RtStatus>;
}

/** Campo di configurazione dichiarato dal driver: la finestra impostazioni genera il modulo da qui. */
export interface ConfigField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'select' | 'serial-port';
  required: boolean;
  options?: ReadonlyArray<{ value: string; label: string }>;
  defaultValue?: string | number;
  /** Spiegazione breve mostrata sotto il campo. */
  hint?: string;
  /** Il campo è mostrato solo quando `key` ha uno dei valori indicati (es. `connection` = `tcp`). */
  visibleWhen?: { key: string; values: readonly string[] };
}

export interface DriverLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface DriverDeps {
  logger: DriverLogger;
}

export interface DriverDescriptor<C = unknown> {
  id: string;
  label: string;
  /** I campi del modulo, con etichette e spiegazioni nella lingua richiesta. */
  fields(locale: Locale): readonly ConfigField[];
  /** Convalida la configurazione grezza e la restituisce tipizzata; lancia `ConfigError` con un messaggio traducibile. */
  parseConfig(raw: unknown): C;
  create(config: C, deps: DriverDeps): FiscalPrinterDriver;
}

export class ConfigError extends LocalizedError {
  constructor(message: string | MessageRef) {
    super(message);
    this.name = 'ConfigError';
  }
}

export type DriverErrorCode =
  | 'NOT_CONFIGURED'
  | 'VALIDATION'
  | 'BUSY'
  | 'OFFLINE'
  | 'PAPER_OUT'
  | 'COVER_OPEN'
  | 'REJECTED'
  | 'UNSUPPORTED'
  | 'UNKNOWN_OUTCOME';

/**
 * - `not_sent`: nessun documento fiscale è stato emesso (comando mai partito o interrotto prima del pagamento): ripetibile;
 * - `rejected`: il registratore ha risposto con un rifiuto, nulla è stato emesso;
 * - `unknown`: il comando è partito e non sappiamo se è stato eseguito: mai ripetere alla cieca.
 */
export type DriverOutcome = 'not_sent' | 'rejected' | 'unknown';

export class DriverError extends LocalizedError {
  constructor(
    readonly code: DriverErrorCode,
    readonly outcome: DriverOutcome,
    message: string | MessageRef,
    readonly options: { retryable?: boolean; cause?: unknown } = {},
  ) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = 'DriverError';
  }

  get retryable(): boolean {
    return this.options.retryable ?? this.outcome === 'not_sent';
  }
}
