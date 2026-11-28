import type {
  DocumentReference,
  PaymentMethod,
  ReceiptLine,
  ReceiptPayment,
  ReceiptRequest,
  RefundRequest,
  VoidRequest,
} from './driver';

/** Dati non validi: il messaggio è per chi ha costruito la richiesta e dice cosa correggere. */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

const MAX_LINES = 200;
const MAX_PAYMENTS = 8;
const MAX_AMOUNT_CENTS = 99_999_999;
const MAX_QUANTITY = 99_999;
const MAX_TEXT = 200;
const PAYMENT_METHODS: readonly PaymentMethod[] = ['cash', 'card', 'other'];

type Obj = Record<string, unknown>;

function obj(value: unknown, what: string): Obj {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ValidationError(`${what}: atteso un oggetto.`);
  }
  return value as Obj;
}

function noUnknownKeys(o: Obj, allowed: readonly string[], what: string): void {
  for (const k of Object.keys(o)) {
    if (!allowed.includes(k))
      throw new ValidationError(`${what}: campo non previsto «${k}».`);
  }
}

function cents(value: unknown, what: string, min = 0): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < min ||
    value > MAX_AMOUNT_CENTS
  ) {
    throw new ValidationError(
      `${what}: serve un importo intero in centesimi tra ${min} e ${MAX_AMOUNT_CENTS}.`,
    );
  }
  return value;
}

function text(value: unknown, what: string, maxLength = MAX_TEXT): string {
  if (typeof value !== 'string')
    throw new ValidationError(`${what}: atteso un testo.`);
  const t = value.trim();
  if (t.length === 0 || t.length > maxLength) {
    throw new ValidationError(`${what}: da 1 a ${maxLength} caratteri.`);
  }
  // I caratteri di controllo rompono il protocollo dei registratori (STX, ETX, ESC...).
  // oxlint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(t))
    throw new ValidationError(`${what}: contiene caratteri non stampabili.`);
  return t;
}

function array(
  value: unknown,
  what: string,
  min: number,
  max: number,
): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new ValidationError(`${what}: servono da ${min} a ${max} elementi.`);
  }
  return value;
}

function line(value: unknown, i: number): ReceiptLine {
  const what = `lines[${i}]`;
  const o = obj(value, what);
  noUnknownKeys(
    o,
    ['description', 'quantity', 'unitPriceCents', 'vatRatePercent'],
    what,
  );
  const quantity = o.quantity;
  if (
    typeof quantity !== 'number' ||
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    quantity > MAX_QUANTITY ||
    Math.round(quantity * 1000) / 1000 !== quantity
  ) {
    throw new ValidationError(
      `${what}.quantity: serve una quantità maggiore di zero, con al massimo 3 decimali.`,
    );
  }
  const vat = o.vatRatePercent;
  if (
    typeof vat !== 'number' ||
    !Number.isFinite(vat) ||
    vat < 0 ||
    vat > 100 ||
    Math.round(vat * 100) / 100 !== vat
  ) {
    throw new ValidationError(
      `${what}.vatRatePercent: serve un'aliquota tra 0 e 100, con al massimo 2 decimali.`,
    );
  }
  return {
    description: text(o.description, `${what}.description`),
    quantity,
    unitPriceCents: cents(o.unitPriceCents, `${what}.unitPriceCents`, 1),
    vatRatePercent: vat,
  };
}

/** Totale di una riga, in centesimi: la stessa regola serve a controllare i pagamenti e a riportare il totale. */
export function lineTotalCents(l: ReceiptLine): number {
  return Math.round(l.quantity * l.unitPriceCents);
}

export function totalCents(lines: readonly ReceiptLine[]): number {
  return lines.reduce((sum, l) => sum + lineTotalCents(l), 0);
}

function lines(value: unknown): ReceiptLine[] {
  const parsed = array(value, 'lines', 1, MAX_LINES).map(line);
  const total = totalCents(parsed);
  if (total < 1 || total > MAX_AMOUNT_CENTS) {
    throw new ValidationError(
      `Totale non valido: serve un importo tra 1 e ${MAX_AMOUNT_CENTS} centesimi.`,
    );
  }
  return parsed;
}

function payment(value: unknown, i: number): ReceiptPayment {
  const what = `payments[${i}]`;
  const o = obj(value, what);
  noUnknownKeys(o, ['method', 'amountCents'], what);
  if (
    typeof o.method !== 'string' ||
    !PAYMENT_METHODS.includes(o.method as PaymentMethod)
  ) {
    throw new ValidationError(
      `${what}.method: usa ${PAYMENT_METHODS.join(', ')}.`,
    );
  }
  return {
    method: o.method as PaymentMethod,
    amountCents: cents(o.amountCents, `${what}.amountCents`, 1),
  };
}

/**
 * Ordina i pagamenti come vanno registrati sul registratore e li convalida.
 * Il registratore chiude lo scontrino al pagamento che raggiunge il totale: i pagamenti non in contanti
 * vengono prima, i contanti per ultimi, e solo l'ultimo può eccedere (come resto). Quindi:
 * - i pagamenti prima dell'ultimo non devono mai raggiungere il totale;
 * - i pagamenti devono coprire il totale;
 * - l'eccedenza è ammessa solo se l'ultimo pagamento è in contanti.
 */
export function orderPayments(
  payments: readonly ReceiptPayment[],
  total: number,
): ReceiptPayment[] {
  const ordered = [
    ...payments.filter((p) => p.method !== 'cash'),
    ...payments.filter((p) => p.method === 'cash'),
  ];
  const last = ordered[ordered.length - 1];
  const beforeLast = ordered
    .slice(0, -1)
    .reduce((s, p) => s + p.amountCents, 0);
  const paid = beforeLast + last.amountCents;
  if (paid < total) {
    throw new ValidationError(
      `I pagamenti (${paid}) non coprono il totale (${total}) in centesimi.`,
    );
  }
  if (beforeLast >= total) {
    throw new ValidationError(
      'Un pagamento è superfluo: i pagamenti precedenti coprono già il totale.',
    );
  }
  if (paid > total && last.method !== 'cash') {
    throw new ValidationError(
      "L'eccedenza sul totale può essere solo resto di un pagamento in contanti.",
    );
  }
  return ordered;
}

export function parseReceiptRequest(body: unknown): ReceiptRequest {
  const o = obj(body, 'Richiesta');
  noUnknownKeys(
    o,
    ['lines', 'payments', 'lotteryCode', 'fiscalCode', 'footerLines'],
    'Richiesta',
  );
  const parsedLines = lines(o.lines);
  const payments = array(o.payments, 'payments', 1, MAX_PAYMENTS).map(payment);

  const request: ReceiptRequest = {
    lines: parsedLines,
    payments: orderPayments(payments, totalCents(parsedLines)),
  };
  if (o.lotteryCode !== undefined) {
    if (
      typeof o.lotteryCode !== 'string' ||
      !/^[A-Z0-9]{8}$/.test(o.lotteryCode)
    ) {
      throw new ValidationError(
        'lotteryCode: servono 8 caratteri alfanumerici maiuscoli.',
      );
    }
    request.lotteryCode = o.lotteryCode;
  }
  if (o.fiscalCode !== undefined) {
    if (
      typeof o.fiscalCode !== 'string' ||
      !/^[A-Z0-9]{16}$/.test(o.fiscalCode)
    ) {
      throw new ValidationError(
        'fiscalCode: servono 16 caratteri alfanumerici maiuscoli.',
      );
    }
    request.fiscalCode = o.fiscalCode;
  }
  if (o.footerLines !== undefined) {
    request.footerLines = array(o.footerLines, 'footerLines', 0, 6).map(
      (t, i) => text(t, `footerLines[${i}]`, 48),
    );
  }
  return request;
}

function reference(value: unknown): DocumentReference {
  const o = obj(value, 'reference');
  noUnknownKeys(
    o,
    ['zReportNumber', 'documentNumber', 'date', 'deviceSerial'],
    'reference',
  );
  const int = (v: unknown, what: string): number => {
    if (
      typeof v !== 'number' ||
      !Number.isInteger(v) ||
      v < 1 ||
      v > 99_999_999
    ) {
      throw new ValidationError(
        `reference.${what}: serve un numero intero positivo.`,
      );
    }
    return v;
  };
  if (
    typeof o.date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(o.date) ||
    Number.isNaN(Date.parse(o.date))
  ) {
    throw new ValidationError(
      'reference.date: serve una data nel formato AAAA-MM-GG.',
    );
  }
  if (
    typeof o.deviceSerial !== 'string' ||
    !/^[A-Za-z0-9]{1,16}$/.test(o.deviceSerial)
  ) {
    throw new ValidationError(
      'reference.deviceSerial: serve la matricola del registratore (lettere e cifre).',
    );
  }
  return {
    zReportNumber: int(o.zReportNumber, 'zReportNumber'),
    documentNumber: int(o.documentNumber, 'documentNumber'),
    date: o.date,
    deviceSerial: o.deviceSerial,
  };
}

export function parseRefundRequest(body: unknown): RefundRequest {
  const o = obj(body, 'Richiesta');
  noUnknownKeys(o, ['reference', 'lines'], 'Richiesta');
  return { reference: reference(o.reference), lines: lines(o.lines) };
}

export function parseVoidRequest(body: unknown): VoidRequest {
  const o = obj(body, 'Richiesta');
  noUnknownKeys(o, ['reference'], 'Richiesta');
  return { reference: reference(o.reference) };
}

export function parseEmptyRequest(body: unknown): null {
  if (body === undefined || body === null) return null;
  const o = obj(body, 'Richiesta');
  noUnknownKeys(o, [], 'Richiesta');
  return null;
}
