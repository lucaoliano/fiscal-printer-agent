import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  OperationBlockedError,
  runTestPrint,
  type Agent,
  type AgentLogger,
} from './agent';
import {
  ConfigError,
  DriverError,
  type DriverErrorCode,
  type FiscalPrinterDriver,
} from './driver';
import {
  LocalizedError,
  localeFromAcceptLanguage,
  msg,
  t,
  type Locale,
  type MessageRef,
} from './i18n';
import { JournalError, type OperationKind } from './journal';
import type { HttpSettings } from './settings';
import {
  ValidationError,
  parseEmptyRequest,
  parseNonFiscalRequest,
  parseReceiptRequest,
  parseRefundRequest,
  parseVoidRequest,
  totalCents,
} from './validation';

const API = '/api/v1';
/** Versione del contratto HTTP locale (`/api/v1`): cresce solo se il contratto cambia in modo incompatibile. */
export const API_VERSION = 1;
const MAX_BODY_BYTES = 256 * 1024;
const KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

const STATUS_BY_CODE: Record<DriverErrorCode, number> = {
  NOT_CONFIGURED: 503,
  VALIDATION: 400,
  BUSY: 503,
  OFFLINE: 503,
  PAPER_OUT: 409,
  COVER_OPEN: 409,
  REJECTED: 422,
  UNSUPPORTED: 501,
  UNKNOWN_OUTCOME: 409,
};

class HttpError extends LocalizedError {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string | MessageRef,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

interface Operation {
  /** Convalida il corpo ed esegue l'operazione in modo idempotente. */
  handle(
    agent: Agent,
    key: string,
    body: unknown,
    locale: Locale,
  ): Promise<{ replay: boolean; result: unknown }>;
}

function operation<T>(
  kind: OperationKind,
  parse: (body: unknown) => T,
  run: (
    driver: FiscalPrinterDriver,
    request: T,
    key: string,
    locale: Locale,
  ) => Promise<unknown>,
): Operation {
  return {
    handle: (agent, key, body, locale) => {
      const request = parse(body);
      return agent.execute(kind, key, request, (driver) =>
        run(driver, request, key, locale),
      );
    },
  };
}

function requireCapability(supported: boolean, what: MessageRef): void {
  if (!supported)
    throw new DriverError(
      'UNSUPPORTED',
      'not_sent',
      msg('http.unsupportedCapability', { what }),
    );
}

const OPERATIONS: Record<string, Operation> = {
  [`${API}/receipt`]: operation(
    'receipt',
    parseReceiptRequest,
    async (driver, request, key) => {
      const result = await driver.printReceipt(request, {
        idempotencyKey: key,
      });
      // Il totale riportato è quello calcolato dall'agent sulle righe già validate, non quello dichiarato dal driver.
      return { ...result, totalCents: totalCents(request.lines) };
    },
  ),
  [`${API}/refund`]: operation(
    'refund',
    parseRefundRequest,
    (driver, request, key) => {
      requireCapability(
        driver.capabilities.refund,
        msg('http.capabilityRefunds'),
      );
      return driver.printRefund(request, { idempotencyKey: key });
    },
  ),
  [`${API}/void`]: operation(
    'void',
    parseVoidRequest,
    (driver, request, key) => {
      requireCapability(driver.capabilities.void, msg('http.capabilityVoids'));
      return driver.voidReceipt(request, { idempotencyKey: key });
    },
  ),
  [`${API}/z-report`]: operation(
    'z-report',
    parseEmptyRequest,
    (driver, _request, key) => driver.closeDay({ idempotencyKey: key }),
  ),
  [`${API}/x-report`]: operation(
    'x-report',
    parseEmptyRequest,
    async (driver, _request, key) => {
      requireCapability(
        driver.capabilities.xReport,
        msg('http.capabilityXReport'),
      );
      await driver.printXReport({ idempotencyKey: key });
      return {};
    },
  ),
  [`${API}/non-fiscal`]: operation(
    'non-fiscal',
    parseNonFiscalRequest,
    (driver, request, key) => {
      requireCapability(
        driver.capabilities.nonFiscal && driver.printNonFiscal !== undefined,
        msg('http.capabilityNonFiscal'),
      );
      return driver.printNonFiscal!(request, { idempotencyKey: key });
    },
  ),
  [`${API}/test-print`]: operation(
    'test-print',
    parseEmptyRequest,
    (driver, _request, key, locale) => runTestPrint(driver, key, locale),
  ),
};

export interface AgentHttpServer {
  /** Porta effettiva (utile con la porta 0 nei test). */
  readonly port: number;
  close(): Promise<void>;
}

export interface AgentHttpOptions {
  agent: Agent;
  settings: HttpSettings;
  logger: AgentLogger;
  version: string;
}

export function startHttpServer(
  options: AgentHttpOptions,
): Promise<AgentHttpServer> {
  const { settings, logger } = options;
  // Lingua dei messaggi: italiano salvo richiesta esplicita (Accept-Language); nient'altro nella risposta cambia.
  const server = http.createServer((req, res) => {
    const locale = localeFromAcceptLanguage(req.headers['accept-language']);
    void handle(req, res, options, locale).catch((e: unknown) => {
      logger.error('Errore non gestito nella richiesta', { error: String(e) });
      if (!res.headersSent)
        sendProblem(res, locale, 500, 'INTERNAL', t(locale, 'http.internal'));
      else res.end();
    });
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 10_000;

  return new Promise((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) => {
      reject(
        e.code === 'EADDRINUSE'
          ? new LocalizedError(msg('http.portInUse', { port: settings.port }))
          : e,
      );
    });
    // Solo loopback: l'agent non deve essere raggiungibile dalla rete del negozio.
    server.listen(settings.port, '127.0.0.1', () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

async function handle(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  o: AgentHttpOptions,
  locale: Locale,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const method = req.method ?? 'GET';

  // DNS rebinding: una pagina esterna che punta il suo dominio a 127.0.0.1 avrebbe un Host diverso.
  if (!isLocalHost(req.headers.host, req.socket.localPort ?? 0)) {
    return sendProblem(
      res,
      locale,
      403,
      'HOST_NOT_ALLOWED',
      t(locale, 'http.hostNotAllowed'),
    );
  }

  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (!o.settings.allowedOrigins.includes(origin)) {
      return sendProblem(
        res,
        locale,
        403,
        'ORIGIN_NOT_ALLOWED',
        t(locale, 'http.originNotAllowed'),
      );
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Expose-Headers', 'Idempotent-Replay');
    res.setHeader('Vary', 'Origin');
  }

  if (method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, Idempotency-Key',
    );
    res.setHeader('Access-Control-Max-Age', '600');
    if (req.headers['access-control-request-private-network'] === 'true') {
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    res.statusCode = 204;
    return void res.end();
  }

  const isHealth = method === 'GET' && url.pathname === `${API}/health`;
  if (!isHealth && !isAuthorized(req.headers.authorization, o.settings.token)) {
    res.setHeader('WWW-Authenticate', 'Bearer');
    return sendProblem(
      res,
      locale,
      401,
      'UNAUTHORIZED',
      t(locale, 'http.unauthorized'),
    );
  }

  try {
    await route(method, url.pathname, req, res, o, locale);
  } catch (e) {
    sendError(res, e, o.logger, locale);
  }
}

async function route(
  method: string,
  pathname: string,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  o: AgentHttpOptions,
  locale: Locale,
): Promise<void> {
  if (method === 'GET' && pathname === `${API}/health`) {
    return sendJson(res, 200, {
      status: 'ok',
      version: o.version,
      apiVersion: API_VERSION,
    });
  }
  if (method === 'GET' && pathname === `${API}/info`) {
    return sendJson(res, 200, {
      ...o.agent.info(),
      agentVersion: o.version,
      apiVersion: API_VERSION,
    });
  }
  if (method === 'GET' && pathname === `${API}/status`) {
    return sendJson(res, 200, await o.agent.getStatus());
  }
  if (method === 'GET' && pathname === `${API}/rt-status`) {
    return sendJson(res, 200, await o.agent.getRtStatus());
  }

  const op = method === 'POST' ? OPERATIONS[pathname] : undefined;
  if (op) {
    const key = idempotencyKey(req);
    const outcome = await op.handle(o.agent, key, await readJson(req), locale);
    if (outcome.replay) res.setHeader('Idempotent-Replay', 'true');
    return sendJson(res, 200, outcome.result);
  }

  const match = /^\/api\/v1\/operations\/([^/]+)(\/resolve)?$/.exec(pathname);
  if (match) {
    const key = decodeURIComponent(match[1]);
    if (!KEY_PATTERN.test(key))
      throw new HttpError(400, 'VALIDATION', msg('http.operationKeyInvalid'));
    if (method === 'GET' && !match[2]) {
      const record = o.agent.operation(key);
      if (!record)
        throw new HttpError(404, 'NOT_FOUND', msg('http.operationNotFound'));
      const { requestHash: _hash, ...visible } = record;
      return sendJson(res, 200, visible);
    }
    if (method === 'POST' && match[2]) {
      const body = await readJson(req);
      const { printed, result } = parseResolution(body);
      const record = await o.agent.resolve(key, printed, result);
      const { requestHash: _hash, ...visible } = record;
      return sendJson(res, 200, visible);
    }
  }

  throw new HttpError(404, 'NOT_FOUND', msg('http.resourceNotFound'));
}

function parseResolution(body: unknown): {
  printed: boolean;
  result?: Record<string, number | string>;
} {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new ValidationError(
      msg('validation.expectedObject', { what: msg('validation.request') }),
    );
  const o = body as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (k !== 'printed' && k !== 'result')
      throw new ValidationError(
        msg('validation.unknownField', {
          what: msg('validation.request'),
          field: k,
        }),
      );
  }
  if (typeof o.printed !== 'boolean')
    throw new ValidationError(msg('validation.printedFlag'));
  if (!o.printed) {
    if (o.result !== undefined)
      throw new ValidationError(msg('validation.resultNotAllowed'));
    return { printed: false };
  }
  const r = o.result;
  if (typeof r !== 'object' || r === null || Array.isArray(r)) {
    throw new ValidationError(msg('validation.resultMissing'));
  }
  const entries = Object.entries(r as Record<string, unknown>);
  if (
    entries.length > 10 ||
    entries.some(([, v]) => typeof v !== 'number' && typeof v !== 'string')
  ) {
    throw new ValidationError(msg('validation.resultFields'));
  }
  return {
    printed: true,
    result: Object.fromEntries(entries) as Record<string, number | string>,
  };
}

function idempotencyKey(req: http.IncomingMessage): string {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
    throw new HttpError(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      msg('http.idempotencyKeyRequired'),
    );
  }
  return key;
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES)
      throw new HttpError(
        413,
        'PAYLOAD_TOO_LARGE',
        msg('http.payloadTooLarge'),
      );
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return undefined;
  const type = req.headers['content-type'] ?? '';
  if (!/^application\/json(\s*;|$)/i.test(type)) {
    throw new HttpError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      msg('http.unsupportedMediaType'),
    );
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'VALIDATION', msg('http.invalidJson'));
  }
}

function isAuthorized(header: string | undefined, token: string): boolean {
  if (!header?.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice(7));
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function isLocalHost(host: string | undefined, port: number): boolean {
  if (!host) return false;
  return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(
    host.toLowerCase(),
  );
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function sendProblem(
  res: http.ServerResponse,
  locale: Locale,
  status: number,
  code: string,
  detail: string,
  extra: Record<string, unknown> = {},
): void {
  res.statusCode = status;
  res.setHeader('Content-Language', locale);
  res.setHeader('Content-Type', 'application/problem+json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(
    JSON.stringify({
      type: 'about:blank',
      title: http.STATUS_CODES[status] ?? 'Errore',
      status,
      detail,
      code,
      ...extra,
    }),
  );
}

function sendError(
  res: http.ServerResponse,
  e: unknown,
  logger: AgentLogger,
  locale: Locale,
): void {
  if (e instanceof HttpError)
    return sendProblem(
      res,
      locale,
      e.status,
      e.code,
      e.localize(locale),
      e.extra,
    );
  if (e instanceof ValidationError)
    return sendProblem(res, locale, 400, 'VALIDATION', e.localize(locale));
  if (e instanceof ConfigError)
    return sendProblem(res, locale, 400, 'CONFIG', e.localize(locale));
  if (e instanceof OperationBlockedError) {
    return sendProblem(
      res,
      locale,
      409,
      e.record.status === 'running'
        ? 'OPERATION_IN_PROGRESS'
        : 'OPERATION_OUTCOME_UNKNOWN',
      e.localize(locale),
      {
        operationStatus: e.record.status,
      },
    );
  }
  if (e instanceof JournalError) {
    const status =
      e.code === 'NOT_FOUND' ? 404 : e.code === 'KEY_REUSED' ? 422 : 409;
    return sendProblem(res, locale, status, e.code, e.localize(locale));
  }
  if (e instanceof DriverError) {
    if (e.outcome === 'unknown')
      logger.warn('Esito ignoto', { code: e.code, error: e.message });
    return sendProblem(
      res,
      locale,
      STATUS_BY_CODE[e.code],
      e.code,
      e.localize(locale),
      {
        outcome: e.outcome,
        retryable: e.retryable,
      },
    );
  }
  logger.error('Errore imprevisto', { error: String(e) });
  sendProblem(res, locale, 500, 'INTERNAL', t(locale, 'http.internal'));
}
