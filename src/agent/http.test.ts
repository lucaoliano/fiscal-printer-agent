import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Agent } from './agent';
import { DriverError } from './driver';
import { startHttpServer, type AgentHttpServer } from './http';
import { OperationJournal } from './journal';
import { DriverRegistry } from './registry';
import { FakeDriver, fakeDescriptor, silentLogger, tempDir } from './testing';

const TOKEN = 'test-token-0123456789abcdef';
const ORIGIN = 'https://gestionale.example';

const receipt = {
  lines: [
    {
      description: 'Occhiale da sole',
      quantity: 1,
      unitPriceCents: 12000,
      vatRatePercent: 22,
    },
    {
      description: 'Custodia',
      quantity: 2,
      unitPriceCents: 500,
      vatRatePercent: 22,
    },
  ],
  payments: [{ method: 'card', amountCents: 13000 }],
};

let driver: FakeDriver;
let server: AgentHttpServer;
let agent: Agent;
let dir: string;

beforeEach(async () => {
  dir = await tempDir();
  driver = new FakeDriver();
  const registry = new DriverRegistry();
  registry.register(fakeDescriptor(driver));
  agent = new Agent(
    registry,
    await OperationJournal.open(path.join(dir, 'journal.jsonl')),
    silentLogger,
  );
  await agent.configure('fake', { host: '10.0.0.5' });
  server = await startHttpServer({
    agent,
    settings: { port: 0, allowedOrigins: [ORIGIN], token: TOKEN },
    logger: silentLogger,
    version: 'test',
  });
});

afterEach(async () => {
  await server.close();
  await agent.shutdown();
});

interface Options {
  method?: string;
  body?: unknown;
  key?: string | null;
  token?: string | null;
  headers?: Record<string, string>;
}

async function call(pathname: string, o: Options = {}) {
  const headers: Record<string, string> = { ...o.headers };
  if (o.token !== null) headers.Authorization = `Bearer ${o.token ?? TOKEN}`;
  if (o.key !== null && o.key !== undefined) headers['Idempotency-Key'] = o.key;
  if (o.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`http://127.0.0.1:${server.port}/api/v1${pathname}`, {
    method: o.method ?? (o.body !== undefined ? 'POST' : 'GET'),
    headers,
    body:
      o.body === undefined
        ? undefined
        : typeof o.body === 'string'
          ? o.body
          : JSON.stringify(o.body),
  });
  const text = await res.text();
  return { res, status: res.status, json: text ? JSON.parse(text) : null };
}

describe('sicurezza', () => {
  it('senza token o con token sbagliato: 401', async () => {
    expect((await call('/status', { token: null })).status).toBe(401);
    expect(
      (await call('/status', { token: 'sbagliato-sbagliato-sbagliato' }))
        .status,
    ).toBe(401);
  });

  it('health è pubblico ma non rivela altro', async () => {
    const r = await call('/health', { token: null });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ status: 'ok', version: 'test', apiVersion: 1 });
  });

  it("un browser da un'origine non autorizzata è rifiutato anche col token giusto", async () => {
    const r = await call('/status', {
      headers: { Origin: 'https://evil.example' },
    });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('ORIGIN_NOT_ALLOWED');
  });

  it("l'origine autorizzata ottiene CORS, anche per il preflight con Private Network Access", async () => {
    const pre = await fetch(`http://127.0.0.1:${server.port}/api/v1/receipt`, {
      method: 'OPTIONS',
      headers: {
        Origin: ORIGIN,
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(pre.headers.get('access-control-allow-private-network')).toBe(
      'true',
    );
    expect(pre.headers.get('access-control-allow-headers')).toContain(
      'Idempotency-Key',
    );
  });

  it('un Host diverso da quello locale (DNS rebinding) è rifiutato', async () => {
    const { request } = await import('node:http');
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: server.port,
          path: '/api/v1/status',
          headers: {
            Host: 'attacker.example',
            Authorization: `Bearer ${TOKEN}`,
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(403);
  });
});

describe('POST /receipt', () => {
  it("emette lo scontrino e riporta il totale calcolato dall'agent", async () => {
    const r = await call('/receipt', { body: receipt, key: 'vendita-1001' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      documentNumber: 1,
      zReportNumber: 7,
      totalCents: 13000,
    });
    expect(driver.printed).toHaveLength(1);
  });

  it('la stessa chiave non stampa due volte: replay con lo stesso risultato', async () => {
    const first = await call('/receipt', {
      body: receipt,
      key: 'vendita-1002',
    });
    const second = await call('/receipt', {
      body: receipt,
      key: 'vendita-1002',
    });
    expect(second.status).toBe(200);
    expect(second.res.headers.get('idempotent-replay')).toBe('true');
    expect(second.json).toEqual(first.json);
    expect(driver.printed).toHaveLength(1);
  });

  it("richieste concorrenti con la stessa chiave: una stampa, l'altra è bloccata", async () => {
    let release!: () => void;
    driver.gate = new Promise<void>((r) => (release = r));
    const a = call('/receipt', { body: receipt, key: 'vendita-1003' });
    // Si aspetta che la prima stampa sia davvero in corso (journal scritto su disco), non un tempo fisso.
    await vi.waitFor(() => expect(agent.activity().commandInFlight).toBe(true));
    const b = await call('/receipt', { body: receipt, key: 'vendita-1003' });
    expect(b.status).toBe(409);
    expect(b.json.code).toBe('OPERATION_IN_PROGRESS');
    release();
    expect((await a).status).toBe(200);
    expect(driver.printed).toHaveLength(1);
  });

  it("esito ignoto (timeout dopo l'invio): 409, e la ripetizione NON ristampa finché non si riconcilia", async () => {
    driver.nextError = new DriverError(
      'UNKNOWN_OUTCOME',
      'unknown',
      'La stampante non ha risposto.',
    );
    const first = await call('/receipt', {
      body: receipt,
      key: 'vendita-1004',
    });
    expect(first.status).toBe(409);
    expect(first.json).toMatchObject({
      code: 'UNKNOWN_OUTCOME',
      outcome: 'unknown',
      retryable: false,
    });

    const retry = await call('/receipt', {
      body: receipt,
      key: 'vendita-1004',
    });
    expect(retry.status).toBe(409);
    expect(retry.json.code).toBe('OPERATION_OUTCOME_UNKNOWN');
    expect(driver.printed).toHaveLength(0);

    const resolved = await call('/operations/vendita-1004/resolve', {
      body: { printed: true, result: { documentNumber: 42, zReportNumber: 7 } },
    });
    expect(resolved.status).toBe(200);
    const replay = await call('/receipt', {
      body: receipt,
      key: 'vendita-1004',
    });
    expect(replay.json).toEqual({ documentNumber: 42, zReportNumber: 7 });
    expect(driver.printed).toHaveLength(0);
  });

  it('errore non classificato dal driver = esito ignoto, mai "non partito"', async () => {
    driver.nextError = new Error('boom');
    const r = await call('/receipt', { body: receipt, key: 'vendita-1005' });
    expect(r.status).toBe(409);
    expect(r.json.outcome).toBe('unknown');
  });

  it('carta finita: 409 ripetibile con la stessa chiave', async () => {
    driver.nextError = new DriverError(
      'PAPER_OUT',
      'not_sent',
      'Carta esaurita: sostituisci il rotolo.',
    );
    const first = await call('/receipt', {
      body: receipt,
      key: 'vendita-1006',
    });
    expect(first.status).toBe(409);
    expect(first.json).toMatchObject({
      code: 'PAPER_OUT',
      outcome: 'not_sent',
      retryable: true,
    });
    const retry = await call('/receipt', {
      body: receipt,
      key: 'vendita-1006',
    });
    expect(retry.status).toBe(200);
    expect(driver.printed).toHaveLength(1);
  });

  it('stampante spenta: 503 not_sent, poi riprova e connette', async () => {
    driver.failConnect = true;
    const off = await call('/receipt', { body: receipt, key: 'vendita-1007' });
    expect(off.status).toBe(503);
    expect(off.json).toMatchObject({ code: 'OFFLINE', outcome: 'not_sent' });
    driver.failConnect = false;
    expect(
      (await call('/receipt', { body: receipt, key: 'vendita-1007' })).status,
    ).toBe(200);
  });

  it('chiave riusata con contenuto diverso: 422', async () => {
    await call('/receipt', { body: receipt, key: 'vendita-1008' });
    const other = {
      ...receipt,
      lines: [{ ...receipt.lines[0], unitPriceCents: 1 }],
      payments: [{ method: 'card', amountCents: 1 }],
    };
    const r = await call('/receipt', { body: other, key: 'vendita-1008' });
    expect(r.status).toBe(422);
    expect(r.json.code).toBe('KEY_REUSED');
  });

  it('senza Idempotency-Key o con una chiave malformata: 400', async () => {
    expect((await call('/receipt', { body: receipt })).json.code).toBe(
      'IDEMPOTENCY_KEY_REQUIRED',
    );
    expect(
      (await call('/receipt', { body: receipt, key: 'corta' })).status,
    ).toBe(400);
    expect(
      (await call('/receipt', { body: receipt, key: 'chiave con spazi' }))
        .status,
    ).toBe(400);
  });
});

describe('validazione ostile', () => {
  const bad = (name: string, body: unknown, status = 400) =>
    it(name, async () => {
      const r = await call('/receipt', {
        body,
        key: `ostile-${name.length}-${Math.abs(hash(name))}`,
      });
      expect(r.status).toBe(status);
      expect(driver.printed).toHaveLength(0);
    });
  const hash = (s: string) =>
    [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7);
  const withLine = (patch: object) => ({
    ...receipt,
    lines: [{ ...receipt.lines[0], ...patch }],
  });

  bad('importo negativo', withLine({ unitPriceCents: -100 }));
  bad('importo zero', withLine({ unitPriceCents: 0 }));
  bad('importo con decimali', withLine({ unitPriceCents: 10.5 }));
  bad('importo come testo', withLine({ unitPriceCents: '12000' }));
  bad('importo enorme', withLine({ unitPriceCents: 1e15 }));
  bad('importo NaN come null', withLine({ unitPriceCents: null }));
  bad('quantità zero', withLine({ quantity: 0 }));
  bad('quantità negativa', withLine({ quantity: -1 }));
  bad('quantità con troppi decimali', withLine({ quantity: 1.0001 }));
  bad('IVA oltre 100', withLine({ vatRatePercent: 150 }));
  bad('IVA negativa', withLine({ vatRatePercent: -22 }));
  bad(
    'descrizione con caratteri di controllo',
    withLine({ description: 'ok\u0003\u0002' }),
  );
  bad('descrizione vuota', withLine({ description: '   ' }));
  bad('campo non previsto', withLine({ discountPercent: 50 }));
  bad('nessuna riga', { ...receipt, lines: [] });
  bad('troppe righe', {
    ...receipt,
    lines: Array.from({ length: 201 }, () => receipt.lines[0]),
  });
  bad('pagamenti che non coprono il totale', {
    ...receipt,
    payments: [{ method: 'card', amountCents: 100 }],
  });
  bad('resto su carta', {
    ...receipt,
    payments: [{ method: 'card', amountCents: 15000 }],
  });
  bad('pagamento superfluo', {
    ...receipt,
    payments: [
      { method: 'card', amountCents: 13000 },
      { method: 'cash', amountCents: 100 },
    ],
  });
  bad('pagamento zero', {
    ...receipt,
    payments: [{ method: 'cash', amountCents: 0 }],
  });
  bad('metodo di pagamento sconosciuto', {
    ...receipt,
    payments: [{ method: 'bitcoin', amountCents: 13000 }],
  });
  bad('codice lotteria errato', { ...receipt, lotteryCode: 'abc' });
  bad('codice fiscale errato', { ...receipt, fiscalCode: 'XYZ' });
  bad('corpo non oggetto', [receipt]);
  bad('corpo nullo', null);

  it('pagamenti misti: la carta va registrata prima dei contanti, che danno il resto', async () => {
    const r = await call('/receipt', {
      body: {
        ...receipt,
        payments: [
          { method: 'cash', amountCents: 5000 },
          { method: 'card', amountCents: 10000 },
        ],
      },
      key: 'vendita-2005',
    });
    expect(r.status).toBe(200);
    expect(driver.printed[0].payments.map((p) => p.method)).toEqual([
      'card',
      'cash',
    ]);
  });

  it('resto in contanti ammesso', async () => {
    const r = await call('/receipt', {
      body: { ...receipt, payments: [{ method: 'cash', amountCents: 15000 }] },
      key: 'vendita-2001',
    });
    expect(r.status).toBe(200);
  });

  it('JSON malformato: 400; content-type sbagliato: 415; corpo enorme: 413', async () => {
    expect(
      (await call('/receipt', { body: '{non json', key: 'vendita-2002' }))
        .status,
    ).toBe(400);
    const wrong = await fetch(
      `http://127.0.0.1:${server.port}/api/v1/receipt`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          'Idempotency-Key': 'vendita-2003',
          'Content-Type': 'text/plain',
        },
        body: JSON.stringify(receipt),
      },
    );
    expect(wrong.status).toBe(415);
    const huge = await call('/receipt', {
      body: JSON.stringify({ x: 'a'.repeat(300 * 1024) }),
      key: 'vendita-2004',
    });
    expect(huge.status).toBe(413);
  });
});

describe('altre operazioni', () => {
  it('status, info, z-report, x-report', async () => {
    expect((await call('/status')).json).toEqual({
      state: 'ready',
      paperNearEnd: false,
    });
    expect((await call('/info')).json).toMatchObject({
      configured: true,
      driver: { id: 'fake' },
      agentVersion: 'test',
      apiVersion: 1,
    });
    expect(
      (await call('/z-report', { method: 'POST', key: 'chiusura-20261119' }))
        .json,
    ).toEqual({ zReportNumber: 8 });
    expect(
      (await call('/x-report', { method: 'POST', key: 'rapporto-x-0001' }))
        .status,
    ).toBe(200);
  });

  it('senza stampante configurata: 503 NOT_CONFIGURED e la chiave resta riutilizzabile', async () => {
    await agent.configure(null, null);
    const r = await call('/receipt', { body: receipt, key: 'vendita-3001' });
    expect(r.status).toBe(503);
    expect(r.json.code).toBe('NOT_CONFIGURED');
    await agent.configure('fake', { host: '10.0.0.5' });
    expect(
      (await call('/receipt', { body: receipt, key: 'vendita-3001' })).status,
    ).toBe(200);
  });

  it("GET /operations/{key} non espone l'hash della richiesta", async () => {
    await call('/receipt', { body: receipt, key: 'vendita-3002' });
    const r = await call('/operations/vendita-3002');
    expect(r.json).toMatchObject({
      key: 'vendita-3002',
      kind: 'receipt',
      status: 'completed',
    });
    expect(r.json.requestHash).toBeUndefined();
    expect((await call('/operations/non-esiste-1')).status).toBe(404);
  });

  it('stato mentre il registratore lavora: busy, senza mettersi in coda', async () => {
    let release!: () => void;
    driver.gate = new Promise<void>((r) => (release = r));
    const printing = call('/receipt', { body: receipt, key: 'vendita-3003' });
    await vi.waitFor(() => expect(agent.activity().commandInFlight).toBe(true));
    expect((await call('/status')).json.state).toBe('busy');
    release();
    await printing;
  });

  it('configurazione non valida: errore chiaro e driver precedente intatto', async () => {
    await expect(agent.configure('fake', { host: '' })).rejects.toThrow(
      'Indirizzo mancante',
    );
    await expect(agent.configure('inesistente', {})).rejects.toThrow(
      'non supportata',
    );
    expect((await call('/status')).json.state).toBe('ready');
  });
});
