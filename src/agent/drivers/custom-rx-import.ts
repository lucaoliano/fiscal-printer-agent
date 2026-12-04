/**
 * Import (read only) of the settings export of RX Configurator, the Custom installer's tool.
 *
 * From the XML file it derives a PROPOSAL for the settings of the Custom driver (connection, protocol, payment
 * indexes, payment methods). Nothing is applied automatically and nothing is ever read from or written to the printer.
 *
 * Pure module: no Electron, no Node APIs, no dependencies. The file comes from outside, so the XML reader is minimal and
 * strict: no DOCTYPE, no `<!...>` construct at all (comments and CDATA included), no processing instruction other
 * than the leading XML declaration, only the five predefined entities and numeric character references, limits on
 * depth, element count, text length and attribute count (40, version included), duplicated attributes refused, and
 * `<imageData>` dropped. Errors carry message keys only, never fragments of the file.
 */

import {
  LocalizedError,
  msg,
  render,
  type Locale,
  type MessageRef,
} from '../i18n';
import type { CustomProtocol } from './custom';

/** Id of the Custom driver: the settings window and the descriptor both use it. */
export const CUSTOM_DRIVER_ID = 'custom-rt';

/** Size limit of the file, applied by the reader (main process) and again here. */
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const MAX_DEPTH = 12;
const MAX_ELEMENTS = 40_000;
const MAX_TEXT_LENGTH = 8192;
const MAX_ATTRIBUTES = 40;
const MAX_ROWS = 14;
const MAX_DESCRIPTION_LENGTH = 44;

export class RxImportError extends LocalizedError {
  constructor(message: MessageRef) {
    super(message);
    this.name = 'RxImportError';
  }
}

const fail = (ref: MessageRef): never => {
  throw new RxImportError(ref);
};

// ---------------------------------------------------------------------------------------------------------------------
// Minimal strict XML reader
// ---------------------------------------------------------------------------------------------------------------------

interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
  /** Content to drop (`<imageData>`): kept only on the stack, never attached to the tree. */
  skip: boolean;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function isXmlChar(cp: number): boolean {
  return (
    cp === 0x9 ||
    cp === 0xa ||
    cp === 0xd ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  );
}

/** Only the five predefined entities and numeric references to valid characters; anything else is rejected. */
function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&[^&;<]*;?/g, (m) => {
    const body = m.endsWith(';') ? m.slice(1, -1) : '';
    if (Object.hasOwn(ENTITIES, body)) return ENTITIES[body];
    const num = /^#(?:(\d{1,7})|x([0-9A-Fa-f]{1,6}))$/.exec(body);
    if (num) {
      const cp = num[1] !== undefined ? Number(num[1]) : parseInt(num[2], 16);
      if (isXmlChar(cp)) return String.fromCodePoint(cp);
      return fail(msg('import.err.binary'));
    }
    return fail(msg('import.err.unsafe'));
  });
}

const NAME = /^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$/;
const ATTRIBUTE =
  /\s+([A-Za-z_][A-Za-z0-9_.:-]{0,63})\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;

function parseOpenTag(body: string): {
  name: string;
  attrs: Record<string, string>;
  selfClosing: boolean;
} {
  let selfClosing = false;
  let inner = body;
  if (inner.endsWith('/')) {
    selfClosing = true;
    inner = inner.slice(0, -1);
  }
  const nameEnd = inner.search(/\s/);
  const name = nameEnd === -1 ? inner : inner.slice(0, nameEnd);
  if (!NAME.test(name)) return fail(msg('import.err.notXml'));
  const attrs: Record<string, string> = Object.create(null);
  let pos = name.length;
  let count = 0;
  while (pos < inner.length) {
    ATTRIBUTE.lastIndex = pos;
    const m = ATTRIBUTE.exec(inner);
    if (!m) {
      if (inner.slice(pos).trim() === '') break;
      return fail(msg('import.err.notXml'));
    }
    if (++count > MAX_ATTRIBUTES || Object.hasOwn(attrs, m[1]))
      return fail(msg('import.err.notXml'));
    attrs[m[1]] = decodeEntities(m[2] ?? m[3] ?? '');
    pos = ATTRIBUTE.lastIndex;
  }
  return { name, attrs, selfClosing };
}

const DECLARATION =
  /^<\?xml\s+version\s*=\s*(["'])1\.\d+\1(?:\s+encoding\s*=\s*(["'])([^"']*)\2)?(?:\s+standalone\s*=\s*(["'])(?:yes|no)\4)?\s*\?>/;

function parseXml(source: string): XmlNode {
  let pos = 0;
  if (/^<\?xml[\s?]/.test(source)) {
    const m = DECLARATION.exec(source);
    if (!m) return fail(msg('import.err.notXml'));
    if (m[3] !== undefined && !/^utf-?8$/i.test(m[3]))
      return fail(msg('import.err.encoding'));
    pos = m[0].length;
  }
  // From here on no processing instruction and no `<!` construct (DOCTYPE, comment, CDATA) is accepted.
  if (source.includes('<!') || source.indexOf('<?', pos) !== -1)
    return fail(msg('import.err.unsafe'));

  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  let elements = 0;
  const n = source.length;

  const addText = (raw: string): void => {
    const top = stack.at(-1);
    if (!top) {
      if (raw.trim() !== '') fail(msg('import.err.notXml'));
      return;
    }
    if (top.skip) return;
    top.text += decodeEntities(raw);
    if (top.text.length > MAX_TEXT_LENGTH) fail(msg('import.err.tooComplex'));
  };

  while (pos < n) {
    const lt = source.indexOf('<', pos);
    if (lt === -1) {
      addText(source.slice(pos));
      break;
    }
    if (lt > pos) addText(source.slice(pos, lt));

    if (source[lt + 1] === '/') {
      const gt = source.indexOf('>', lt);
      if (gt === -1) return fail(msg('import.err.notXml'));
      const name = source.slice(lt + 2, gt).trim();
      const top = stack.pop();
      if (!top || top.name !== name) return fail(msg('import.err.notXml'));
      pos = gt + 1;
      continue;
    }

    // end of the tag: the first `>` outside quotes
    let quote = '';
    let end = -1;
    for (let i = lt + 1; i < n; i++) {
      const c = source[i];
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '<') return fail(msg('import.err.notXml'));
      else if (c === '>') {
        end = i;
        break;
      }
    }
    if (end === -1) return fail(msg('import.err.notXml'));

    const { name, attrs, selfClosing } = parseOpenTag(
      source.slice(lt + 1, end),
    );
    if (++elements > MAX_ELEMENTS || stack.length + 1 > MAX_DEPTH)
      return fail(msg('import.err.tooComplex'));
    const parent = stack.at(-1);
    if (!parent && root) return fail(msg('import.err.notXml'));
    const node: XmlNode = {
      name,
      attrs,
      children: [],
      text: '',
      skip: name === 'imageData' || parent?.skip === true,
    };
    if (parent) {
      if (!node.skip) parent.children.push(node);
    } else root = node;
    if (!selfClosing) stack.push(node);
    pos = end + 1;
  }
  if (stack.length > 0 || !root) return fail(msg('import.err.notXml'));
  return root;
}

/** Decodes the file: UTF-8 with or without BOM, nothing else. */
function decodeUtf8(bytes: Uint8Array): string {
  if (bytes.length === 0) return fail(msg('import.err.empty'));
  if (bytes.length > MAX_IMPORT_BYTES)
    return fail(
      msg('import.err.tooLarge', { max: MAX_IMPORT_BYTES / 1048576 }),
    );
  if (bytes.includes(0)) return fail(msg('import.err.binary'));
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return fail(msg('import.err.encoding'));
  }
  // control characters other than tab, LF and CR are not valid in XML
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 && c !== 0x9 && c !== 0xa && c !== 0xd)
      return fail(msg('import.err.binary'));
  }
  if (text.trim() === '') return fail(msg('import.err.empty'));
  return text;
}

// ---------------------------------------------------------------------------------------------------------------------
// Proposal
// ---------------------------------------------------------------------------------------------------------------------

export type ConnectionKind = 'tcp' | 'serial';
/** `info`: to know; `warn`: to check; `block`: the field is left to the operator. */
export type NoticeSeverity = 'info' | 'warn' | 'block';

export interface ImportNotice {
  severity: NoticeSeverity;
  ref: MessageRef;
}

export interface PaymentCandidate {
  /** Payment method index in the printer (1..10). */
  id: number;
  description: string;
  electronic: boolean;
}

/** What the file suggests. Never applied by itself: the operator checks it and saves with the usual settings flow. */
export interface RxImportProposal {
  /** Channels the operator can choose from; empty when the file's channel is not supported. */
  connectionOptions: ConnectionKind[];
  /** Prefill for the editable field: never written in notices or logs. */
  host?: string;
  port?: number;
  baudRate?: number;
  protocol?: CustomProtocol;
  cardPaymentId?: number;
  /** The payments table was read and is consistent. */
  paymentCandidates: PaymentCandidate[];
  notices: ImportNotice[];
}

interface ParamRef {
  id: string;
  family: string;
  description: string;
}

const P = {
  protocol: { id: '121', family: '910', description: 'PROTOCOLLO' },
  baud: { id: '122', family: '910', description: 'BAUDRATE' },
  channel: { id: '217', family: '910', description: 'CANALE PC' },
  dhcp: { id: '64', family: '911', description: 'ABILITA DHCP' },
  ip: { id: '65', family: '911', description: 'INDIRIZZO IP' },
  port: { id: '67', family: '911', description: 'PORTA PROTOCOLLO' },
} as const satisfies Record<string, ParamRef>;

const BAUD_BY_CODE: Record<string, number> = {
  '96': 9600,
  '192': 19200,
  '384': 38400,
  '576': 57600,
  '1152': 115200,
};

type Lookup =
  | { found: false }
  | { found: true; valid: false }
  | { found: true; valid: true; value: string };

const childText = (node: XmlNode, name: string): string =>
  node.children.find((c) => c.name === name)?.text.trim() ?? '';

class Reader {
  /** Parameters recognised in the file, valid or not: tells whether it is an export at all. */
  recognised = 0;

  constructor(private readonly params: readonly XmlNode[]) {}

  /** Looks up by `id` AND `familyCode`, then checks the description; never by description alone. */
  lookup(ref: ParamRef): Lookup {
    const hits = this.params.filter(
      (p) =>
        childText(p, 'id') === ref.id &&
        childText(p, 'familyCode') === ref.family,
    );
    if (hits.length > 1) return fail(msg('import.err.duplicate'));
    const hit = hits[0];
    if (!hit) return { found: false };
    this.recognised++;
    if (childText(hit, 'description').toUpperCase() !== ref.description)
      return { found: true, valid: false };
    return { found: true, valid: true, value: childText(hit, 'defaultValue') };
  }
}

function parseIp(value: string): string | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!m) return null;
  const octets = m.slice(1).map(Number);
  if (octets.some((o) => o > 255) || octets.every((o) => o === 0)) return null;
  return octets.join('.');
}

/** Description from the file, for display only: no control or direction-override characters, at most 44 characters. */
function cleanDescription(raw: string): string {
  let clean = '';
  for (const ch of raw) {
    const c = ch.codePointAt(0)!;
    const hidden =
      c < 0x20 ||
      (c >= 0x7f && c <= 0x9f) ||
      c === 0x200e ||
      c === 0x200f ||
      (c >= 0x202a && c <= 0x202e) ||
      (c >= 0x2066 && c <= 0x2069);
    if (!hidden) clean += ch;
  }
  return clean.trim().slice(0, MAX_DESCRIPTION_LENGTH);
}

const PAYMENT_COLUMNS = [
  'ID',
  'ABILITA',
  'DESCR',
  'NON RISCOSSO',
  'CREDITO',
  'PAGAMENTO ELETTRONICO',
  'APERTURA CASSETTO',
  'OBBLIGO DI SUBTOTALE',
  'OPERATORE ABILITATO',
  'MAX IMPORTO',
  'IMPORTO',
  'COMMISSIONE',
] as const;

interface PaymentRow {
  id: number;
  enabled: boolean;
  description: string;
  notCollected: boolean;
  credit: boolean;
  electronic: boolean;
}

type PaymentsResult =
  | { status: 'missing' }
  | { status: 'columns' }
  | { status: 'rows' }
  | { status: 'ok'; rows: PaymentRow[] };

/** Table 16 `#MOD.PAGAM.`: the columns are checked by id AND description before any row is trusted. */
function readPayments(root: XmlNode): PaymentsResult {
  const tables = root.children.filter(
    (c) =>
      c.name === 'table' &&
      childText(c, 'id') === '16' &&
      childText(c, 'description') === '#MOD.PAGAM.',
  );
  if (tables.length > 1) return fail(msg('import.err.duplicate'));
  const table = tables[0];
  if (!table) return { status: 'missing' };

  const columns = (
    table.children.find((c) => c.name === 'columns')?.children ?? []
  ).filter((c) => c.name === 'parameter');
  const columnsOk =
    columns.length === PAYMENT_COLUMNS.length &&
    columns.every((col, i) => {
      const expected = PAYMENT_COLUMNS[i];
      const description = childText(col, 'description').toUpperCase();
      return (
        childText(col, 'id') === String(i + 1) &&
        (i === PAYMENT_COLUMNS.length - 1
          ? description.startsWith(expected)
          : description === expected)
      );
    });
  if (!columnsOk) return { status: 'columns' };

  const rawRows = (
    table.children.find((c) => c.name === 'rows')?.children ?? []
  ).filter((c) => c.name === 'row');
  if (rawRows.length === 0 || rawRows.length > MAX_ROWS)
    return { status: 'rows' };
  const rows: PaymentRow[] = [];
  const seen = new Set<number>();
  for (const raw of rawRows) {
    const parts = raw.text.split('|');
    if (parts.length !== PAYMENT_COLUMNS.length) return { status: 'rows' };
    const id = /^\d{1,2}$/.test(parts[0].trim()) ? Number(parts[0]) : NaN;
    if (!(id >= 1 && id <= MAX_ROWS) || seen.has(id)) return { status: 'rows' };
    seen.add(id);
    const flag = (s: string): boolean | null => {
      const v = s.trim();
      return v === '1' ? true : v === '0' ? false : null;
    };
    const enabled = flag(parts[1]);
    const notCollected = flag(parts[3]);
    const credit = flag(parts[4]);
    const electronic = flag(parts[5]);
    if (
      enabled === null ||
      notCollected === null ||
      credit === null ||
      electronic === null
    )
      return { status: 'rows' };
    rows.push({
      id,
      enabled,
      description: cleanDescription(parts[2]),
      notCollected,
      credit,
      electronic,
    });
  }
  return { status: 'ok', rows };
}

const CARD_WORDS = ['CARTA', 'BANCOMAT'];

/** Reads the bytes of an RX Configurator export and derives the proposal. Throws `RxImportError` (message key only). */
export function parseRxImport(bytes: Uint8Array): RxImportProposal {
  const root = parseXml(decodeUtf8(bytes));
  if (root.name !== 'root') return fail(msg('import.err.notExport'));

  const notices: ImportNotice[] = [];
  const notice = (severity: NoticeSeverity, ref: MessageRef) =>
    notices.push({ severity, ref });
  const reader = new Reader(
    root.children.filter((c) => c.name === 'parameter'),
  );
  const missing = (what: MessageRef) =>
    notice('warn', msg('import.warn.valueMissing', { what }));
  const invalid = (what: MessageRef) =>
    notice('warn', msg('import.warn.valueInvalid', { what }));

  if (root.attrs.version !== '4') notice('warn', msg('import.warn.version'));

  // --- channel ---
  let connectionOptions: ConnectionKind[] = ['tcp', 'serial'];
  const channel = reader.lookup(P.channel);
  if (!channel.found) missing(msg('import.field.channel'));
  else if (!channel.valid) invalid(msg('import.field.channel'));
  else {
    switch (channel.value) {
      case '0':
        // Automatic: the file leaves the choice open (see proposalFormValues for the form's starting point).
        break;
      case '5':
        connectionOptions = ['tcp'];
        break;
      case '2':
      case '6':
        connectionOptions = ['serial'];
        break;
      case '4':
        connectionOptions = [];
        notice('warn', msg('import.warn.channelUnsupported'));
        break;
      default:
        invalid(msg('import.field.channel'));
    }
  }
  const tcp = connectionOptions.includes('tcp');
  const serial = connectionOptions.includes('serial');

  // --- protocol ---
  let protocol: CustomProtocol | undefined;
  const proto = reader.lookup(P.protocol);
  if (!proto.found) missing(msg('import.field.protocol'));
  else if (!proto.valid) invalid(msg('import.field.protocol'));
  else if (proto.value === '4') protocol = 'custom';
  else if (proto.value === '5') protocol = 'custom-dll';
  else if (proto.value === '0' || proto.value === '6') {
    notice('block', msg('import.warn.protocolUnsupported'));
  } else invalid(msg('import.field.protocol'));

  // --- Ethernet ---
  let host: string | undefined;
  let port: number | undefined;
  const dhcp = reader.lookup(P.dhcp);
  if (tcp) {
    const ip = reader.lookup(P.ip);
    if (!ip.found) missing(msg('import.field.host'));
    else {
      host = ip.valid ? (parseIp(ip.value) ?? undefined) : undefined;
      if (host === undefined) invalid(msg('import.field.host'));
    }
    const portParam = reader.lookup(P.port);
    if (!portParam.found) missing(msg('import.field.port'));
    else {
      const n =
        portParam.valid && /^\d{1,5}$/.test(portParam.value)
          ? Number(portParam.value)
          : NaN;
      if (n >= 1 && n <= 65535) port = n;
      else invalid(msg('import.field.port'));
    }
    if (dhcp.found && dhcp.valid && dhcp.value === '1')
      notice('warn', msg('import.warn.dhcp'));
  }

  // --- serial ---
  let baudRate: number | undefined;
  if (serial) {
    const baud = reader.lookup(P.baud);
    if (!baud.found) missing(msg('import.field.baudRate'));
    else {
      baudRate =
        baud.valid && Object.hasOwn(BAUD_BY_CODE, baud.value)
          ? BAUD_BY_CODE[baud.value]
          : undefined;
      if (baudRate === undefined) invalid(msg('import.field.baudRate'));
    }
  }

  // --- payments ---
  let paymentCandidates: PaymentCandidate[] = [];
  let cardPaymentId: number | undefined;
  const payments = readPayments(root);
  if (payments.status === 'missing')
    notice('warn', msg('import.warn.paymentsMissing'));
  else if (payments.status === 'columns')
    notice('warn', msg('import.warn.paymentsColumns'));
  else if (payments.status === 'rows')
    notice('warn', msg('import.warn.paymentsRows'));
  else {
    reader.recognised++;
    const cash = payments.rows.find((r) => r.id === 1);
    if (!cash?.enabled) notice('warn', msg('import.warn.paymentsNoCash'));
    const candidates = payments.rows
      .filter(
        (r) =>
          r.enabled && r.id >= 1 && r.id <= 10 && !r.notCollected && !r.credit,
      )
      .sort((a, b) => a.id - b.id);
    paymentCandidates = candidates.map(({ id, description, electronic }) => ({
      id,
      description,
      electronic,
    }));
    // Card: proposed only when it is unambiguous (a single electronic candidate named like a card). Other: never proposed by the parser.
    const electronic = candidates.filter((r) => r.electronic);
    if (
      electronic.length === 1 &&
      CARD_WORDS.some((w) =>
        electronic[0].description.toUpperCase().includes(w),
      )
    )
      cardPaymentId = electronic[0].id;
    notice('info', msg('import.warn.paymentsQuestion'));
  }

  if (reader.recognised === 0) return fail(msg('import.err.notExport'));

  return {
    connectionOptions,
    host,
    port,
    baudRate,
    protocol,
    cardPaymentId,
    paymentCandidates,
    notices,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// What reaches the settings window
// ---------------------------------------------------------------------------------------------------------------------

/** The proposal as the window gets it: notices already in the interface language, never the XML. */
export interface RxImportView {
  connectionOptions: ConnectionKind[];
  host?: string;
  port?: number;
  baudRate?: number;
  protocol?: CustomProtocol;
  cardPaymentId?: number;
  paymentCandidates: PaymentCandidate[];
  notices: { severity: NoticeSeverity; text: string }[];
}

export function toImportView(
  p: RxImportProposal,
  locale: Locale,
): RxImportView {
  return {
    connectionOptions: [...p.connectionOptions],
    host: p.host,
    port: p.port,
    baudRate: p.baudRate,
    protocol: p.protocol,
    cardPaymentId: p.cardPaymentId,
    paymentCandidates: p.paymentCandidates.map((c) => ({ ...c })),
    notices: p.notices.map((n) => ({
      severity: n.severity,
      text: render(locale, n.ref),
    })),
  };
}

/**
 * The proposal as values of the Custom driver form (the same fields the settings save flow validates with the driver's
 * `parseConfig`). A connection is set when the file leaves one choice; with «automatic» and an IP address the form
 * starts from Ethernet, and the operator can switch to serial.
 */
export function proposalFormValues(
  p: Pick<
    RxImportView,
    | 'connectionOptions'
    | 'host'
    | 'port'
    | 'baudRate'
    | 'protocol'
    | 'cardPaymentId'
  >,
): Record<string, string> {
  const values: Record<string, string> = {};
  if (p.connectionOptions.length === 1)
    values.connection = p.connectionOptions[0];
  // Automatic channel with an IP address: the form starts from Ethernet (the operator can switch to serial).
  else if (p.connectionOptions.includes('tcp') && p.host !== undefined)
    values.connection = 'tcp';
  if (p.connectionOptions.includes('tcp')) {
    if (p.host !== undefined) values.host = p.host;
    if (p.port !== undefined) values.port = String(p.port);
  }
  if (p.connectionOptions.includes('serial') && p.baudRate !== undefined)
    values.baudRate = String(p.baudRate);
  if (p.protocol !== undefined) values.protocol = p.protocol;
  if (p.cardPaymentId !== undefined)
    values.cardPaymentId = String(p.cardPaymentId);
  return values;
}

/**
 * Initial choice for a payment field: the candidate whose description is `preferred` (case-insensitive); otherwise the
 * first candidate if `fallbackToFirst`, else none. Only a starting point: the operator reviews it.
 */
export function defaultPaymentChoice(
  candidates: readonly PaymentCandidate[],
  preferred: string,
  fallbackToFirst: boolean,
): PaymentCandidate | undefined {
  const named = candidates.find(
    (c) => c.description.trim().toUpperCase() === preferred.toUpperCase(),
  );
  return named ?? (fallbackToFirst ? candidates[0] : undefined);
}
