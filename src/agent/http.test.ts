import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Agent } from './agent';
import { DriverError } from './driver';
import { startHttpServer, type AgentHttpServer } from './http';
import { msg } from './i18n';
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
  await agent.configure('fake', { host: '192.168.1.50' });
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
    await agent.configure('fake', { host: '192.168.1.50' });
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

describe('lingua dei messaggi (Accept-Language)', () => {
  const unknownField = { sconosciuto: 1 };
  const IT = 'Richiesta: campo non previsto «sconosciuto».';
  const EN = 'Request: unexpected field «sconosciuto».';

  async function detail(acceptLanguage?: string) {
    const r = await call('/receipt', {
      body: unknownField,
      key: 'vendita-9001',
      headers:
        acceptLanguage === undefined
          ? {}
          : { 'Accept-Language': acceptLanguage },
    });
    expect(r.status).toBe(400);
    expect(r.json.code).toBe('VALIDATION');
    return r.json.detail as string;
  }

  it('senza intestazione: italiano', async () => {
    expect(await detail()).toBe(IT);
  });

  it.each(['it', 'it-IT,it;q=0.9', 'fr', 'fr-FR,fr;q=0.9', '*', 'en;q=0'])(
    '%s: italiano',
    async (header) => {
      expect(await detail(header)).toBe(IT);
    },
  );

  it.each([
    'en',
    'EN',
    'en-US',
    'en-US,en;q=0.9',
    'fr, en;q=0.8',
    'en;q=0.9,it;q=0.5',
  ])('%s: inglese', async (header) => {
    expect(await detail(header)).toBe(EN);
  });

  it.each([
    ';;;,,,',
    'en;q=abc',
    'en;q=9',
    '<script>alert(1)</script>',
    'x'.repeat(5000),
    `en,${'x,'.repeat(2000)}`,
  ])(
    'intestazione malformata o enorme (%#): italiano, nessun errore',
    async (header) => {
      expect(await detail(header)).toBe(IT);
    },
  );

  it('cambia solo detail: codice, stato e forma della risposta restano identici', async () => {
    const it = await call('/receipt', {
      body: unknownField,
      key: 'vendita-9002',
    });
    const en = await call('/receipt', {
      body: unknownField,
      key: 'vendita-9002',
      headers: { 'Accept-Language': 'en' },
    });
    expect(en.status).toBe(it.status);
    expect({ ...en.json, detail: null }).toEqual({ ...it.json, detail: null });
    expect(en.res.headers.get('content-type')).toBe(
      it.res.headers.get('content-type'),
    );
    expect(it.res.headers.get('content-language')).toBe('it');
    expect(en.res.headers.get('content-language')).toBe('en');
  });

  it('anche gli errori di accesso seguono la lingua (401, 403, 404, 415, 413)', async () => {
    const en = { 'Accept-Language': 'en' };
    expect(
      (await call('/status', { token: null, headers: en })).json.detail,
    ).toBe('Token missing or not valid.');
    expect((await call('/status', { token: null })).json.detail).toBe(
      'Token mancante o non valido.',
    );
    expect(
      (
        await call('/status', {
          headers: { ...en, Origin: 'https://evil.example' },
        })
      ).json.detail,
    ).toBe("Origin not authorized: add it in the agent's settings.");
    expect((await call('/nulla', { headers: en })).json.detail).toBe(
      'Resource not found.',
    );
    expect((await call('/nulla')).json.detail).toBe('Risorsa non trovata.');
    expect(
      (await call('/receipt', { body: '{', key: 'vendita-9003', headers: en }))
        .json.detail,
    ).toBe('The body is not valid JSON.');
    const big = await call('/receipt', {
      body: JSON.stringify({ x: 'a'.repeat(300 * 1024) }),
      key: 'vendita-9004',
      headers: en,
    });
    expect(big.status).toBe(413);
    expect(big.json.detail).toBe('Request too large.');
    expect(
      (await call('/receipt', { body: receipt, headers: en })).json.detail,
    ).toMatch(/^The Idempotency-Key header is required/);
  });

  it('errori del driver e della chiave riusata in inglese', async () => {
    const en = { 'Accept-Language': 'en' };
    await agent.configure(null, null);
    const off = await call('/status', { headers: en });
    expect(off.status).toBe(503);
    expect(off.json).toMatchObject({
      code: 'NOT_CONFIGURED',
      detail: "No printer configured: open the agent's settings.",
    });
    await agent.configure('fake', { host: '192.168.1.50' });

    expect(
      (await call('/receipt', { body: receipt, key: 'vendita-9005' })).status,
    ).toBe(200);
    const reused = await call('/receipt', {
      body: { ...receipt, footerLines: ['Grazie'] },
      key: 'vendita-9005',
      headers: en,
    });
    expect(reused.status).toBe(422);
    expect(reused.json).toMatchObject({
      code: 'KEY_REUSED',
      detail:
        'The idempotency key has already been used with different content.',
    });
  });

  it('operazione in corso e esito ignoto: inglese su richiesta', async () => {
    const en = { 'Accept-Language': 'en' };
    driver.nextError = new Error('boom');
    await call('/receipt', { body: receipt, key: 'vendita-9006' });
    const blocked = await call('/receipt', {
      body: receipt,
      key: 'vendita-9006',
      headers: en,
    });
    expect(blocked.json).toMatchObject({
      code: 'OPERATION_OUTCOME_UNKNOWN',
      operationStatus: 'unknown',
    });
    expect(blocked.json.detail).toMatch(
      /^The outcome of the previous operation/,
    );
    const unresolved = await call('/operations/vendita-9006/resolve', {
      body: { printed: 'si' },
      headers: en,
    });
    expect(unresolved.json.detail).toBe('printed: true or false is required.');
  });

  it('la stessa chiave con lingue diverse è una sola emissione (journal intatto)', async () => {
    const first = await call('/receipt', {
      body: receipt,
      key: 'vendita-9007',
      headers: { 'Accept-Language': 'en' },
    });
    const second = await call('/receipt', {
      body: receipt,
      key: 'vendita-9007',
      headers: { 'Accept-Language': 'it' },
    });
    const third = await call('/receipt', {
      body: receipt,
      key: 'vendita-9007',
    });
    expect(first.status).toBe(200);
    expect(first.res.headers.get('idempotent-replay')).toBeNull();
    expect(second.res.headers.get('idempotent-replay')).toBe('true');
    expect(third.res.headers.get('idempotent-replay')).toBe('true');
    expect(second.json).toEqual(first.json);
    expect(third.json).toEqual(first.json);
    expect(driver.printed).toHaveLength(1);
  });

  it('richieste concorrenti con la stessa chiave e lingue diverse: una sola emissione', async () => {
    let release!: () => void;
    driver.gate = new Promise<void>((r) => (release = r));
    const a = call('/receipt', {
      body: receipt,
      key: 'vendita-9008',
      headers: { 'Accept-Language': 'en' },
    });
    await vi.waitFor(() => expect(agent.activity().commandInFlight).toBe(true));
    const b = await call('/receipt', { body: receipt, key: 'vendita-9008' });
    expect(b.status).toBe(409);
    expect(b.json.code).toBe('OPERATION_IN_PROGRESS');
    expect(b.json.detail).toBe(
      "Un'operazione con questa chiave è già in corso.",
    );
    release();
    expect((await a).status).toBe(200);
    expect(driver.printed).toHaveLength(1);
  });

  it('il journal conserva il messaggio in italiano, qualunque sia la lingua della richiesta', async () => {
    driver.nextError = new DriverError(
      'PAPER_OUT',
      'not_sent',
      msg('runtime.paperOut'),
    );
    const failed = await call('/receipt', {
      body: receipt,
      key: 'vendita-9009',
      headers: { 'Accept-Language': 'en' },
    });
    expect(failed.json.detail).toBe('Out of paper: replace the roll.');
    for (const lang of ['en', 'it']) {
      const record = await call('/operations/vendita-9009', {
        headers: { 'Accept-Language': lang },
      });
      expect(record.json.status).toBe('failed');
      expect(record.json.error.message).toBe(
        'Carta esaurita: sostituisci il rotolo.',
      );
    }
    // la ripetizione dopo un errore non emesso funziona, in qualsiasi lingua
    const retry = await call('/receipt', {
      body: receipt,
      key: 'vendita-9009',
    });
    expect(retry.status).toBe(200);
    expect(driver.printed).toHaveLength(1);
  });

  it('un errore di driver con testo semplice (non traducibile) resta uguale in ogni lingua', async () => {
    driver.nextError = new DriverError(
      'REJECTED',
      'rejected',
      'Testo del driver.',
    );
    const r = await call('/receipt', {
      body: receipt,
      key: 'vendita-9010',
      headers: { 'Accept-Language': 'en' },
    });
    expect(r.json.detail).toBe('Testo del driver.');
  });
});

/** `fetch` non permette di cambiare `Host`: per il test del DNS rebinding si usa il client http di Node. */
async function withHost(
  method: string,
  pathname: string,
  host: string,
  extra: Record<string, string> = {},
): Promise<number> {
  const { request } = await import('node:http');
  return new Promise<number>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: server.port,
        method,
        path: `/api/v1${pathname}`,
        headers: { Host: host, Authorization: `Bearer ${TOKEN}`, ...extra },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('POST /test-print', () => {
  const print = (key: string | null = 'prova-0001', o: Options = {}) =>
    call('/test-print', { method: 'POST', key, ...o });

  it('stampa una volta, risponde con l’ora e registra l’operazione nel journal', async () => {
    const r = await print();
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ printedAt: '2026-01-15T10:30:00.000Z' });
    expect(driver.testPrints).toEqual([
      { idempotencyKey: 'prova-0001', locale: 'it' },
    ]);
    const op = await call('/operations/prova-0001');
    expect(op.json).toMatchObject({ kind: 'test-print', status: 'completed' });
    // nessuna emissione fiscale
    expect(driver.printed).toHaveLength(0);
  });

  it('corpo vuoto, {} e null sono equivalenti: stessa chiave = replay, una sola stampa', async () => {
    const first = await print('prova-0002');
    const second = await print('prova-0002', { body: {} });
    const third = await print('prova-0002', { body: 'null' });
    expect(second.res.headers.get('idempotent-replay')).toBe('true');
    expect(third.res.headers.get('idempotent-replay')).toBe('true');
    expect(second.json).toEqual(first.json);
    expect(driver.testPrints).toHaveLength(1);
  });

  it('la lingua della richiesta è quella del testo stampato', async () => {
    await print('prova-0003', { headers: { 'Accept-Language': 'en' } });
    expect(driver.testPrints[0].locale).toBe('en');
  });

  it('senza Idempotency-Key o con una chiave non valida: 400', async () => {
    for (const key of [
      null,
      '',
      'corta',
      'chiave con spazi',
      'x'.repeat(129),
    ]) {
      const r = await print(key);
      expect(r.status, String(key)).toBe(400);
      expect(r.json.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    }
    expect(driver.testPrints).toHaveLength(0);
  });

  it('corpo non vuoto, campi sconosciuti, tipi sbagliati: 400 e nessuna stampa', async () => {
    for (const body of [
      { copies: 3 },
      { lines: ['x'] },
      '[]',
      '"testo"',
      '42',
      'true',
    ]) {
      const r = await print('prova-0004', { body });
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.json.code).toBe('VALIDATION');
    }
    expect(driver.testPrints).toHaveLength(0);
  });

  it('JSON malformato, tipo di contenuto sbagliato, corpo enorme', async () => {
    expect((await print('prova-0005', { body: '{"a":' })).status).toBe(400);
    const wrongType = await fetch(
      `http://127.0.0.1:${server.port}/api/v1/test-print`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          'Idempotency-Key': 'prova-0006',
          'Content-Type': 'text/plain',
        },
        body: '{}',
      },
    );
    expect(wrongType.status).toBe(415);
    const huge = await print('prova-0007', {
      body: JSON.stringify({ x: 'a'.repeat(300 * 1024) }),
    });
    expect(huge.status).toBe(413);
    expect(driver.testPrints).toHaveLength(0);
  });

  it('senza token, con token sbagliato, da origine o Host non autorizzati: nessuna stampa', async () => {
    expect((await print('prova-0008', { token: null })).status).toBe(401);
    expect(
      (await print('prova-0008', { token: 'sbagliato-sbagliato-sbagliato' }))
        .status,
    ).toBe(401);
    const origin = await print('prova-0008', {
      headers: { Origin: 'https://evil.example' },
    });
    expect(origin.status).toBe(403);
    expect(origin.json.code).toBe('ORIGIN_NOT_ALLOWED');
    expect(
      await withHost('POST', '/test-print', 'attacker.example', {
        'Idempotency-Key': 'prova-0008',
      }),
    ).toBe(403);
    expect(driver.testPrints).toHaveLength(0);
  });

  it('richieste concorrenti con la stessa chiave: una stampa, l’altra è bloccata', async () => {
    let release!: () => void;
    driver.testPrintGate = new Promise<void>((r) => (release = r));
    const a = print('prova-0009');
    await vi.waitFor(() => expect(agent.activity().commandInFlight).toBe(true));
    const b = await print('prova-0009');
    expect(b.status).toBe(409);
    expect(b.json.code).toBe('OPERATION_IN_PROGRESS');
    release();
    expect((await a).status).toBe(200);
    expect(driver.testPrints).toHaveLength(1);
  });

  it('chiavi diverse in parallelo: una alla volta sul registratore, due stampe', async () => {
    const results = await Promise.all([
      print('prova-0010'),
      print('prova-0011'),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(driver.testPrints).toHaveLength(2);
  });

  it('si mette in coda dietro a uno scontrino in corso (stesso mutex)', async () => {
    let release!: () => void;
    driver.gate = new Promise<void>((r) => (release = r));
    const sale = call('/receipt', { body: receipt, key: 'vendita-5001' });
    await vi.waitFor(() => expect(agent.activity().commandInFlight).toBe(true));
    let done = false;
    const test = print('prova-0012').then((r) => ((done = true), r));
    await vi.waitFor(async () =>
      expect((await call('/operations/prova-0012')).json.status).toBe(
        'running',
      ),
    );
    expect(done).toBe(false);
    release();
    expect((await sale).status).toBe(200);
    expect((await test).status).toBe(200);
  });

  it('riutilizzare la chiave di un altro tipo di operazione: 422', async () => {
    await call('/receipt', { body: receipt, key: 'vendita-5002' });
    const r = await print('vendita-5002');
    expect(r.status).toBe(422);
    expect(r.json.code).toBe('KEY_REUSED');
    expect(driver.testPrints).toHaveLength(0);
  });

  it('errore del driver classificato: la chiave si può riprovare; esito ignoto: resta da riconciliare', async () => {
    driver.nextError = new DriverError(
      'PAPER_OUT',
      'rejected',
      'Carta esaurita.',
    );
    const failed = await print('prova-0013');
    expect(failed.status).toBe(409);
    expect(failed.json).toMatchObject({ code: 'PAPER_OUT', retryable: false });
    expect((await print('prova-0013')).status).toBe(200);

    driver.nextError = new DriverError('UNKNOWN_OUTCOME', 'unknown', 'Non so.');
    expect((await print('prova-0014')).status).toBe(409);
    const again = await print('prova-0014');
    expect(again.json.code).toBe('OPERATION_OUTCOME_UNKNOWN');
    expect(driver.testPrints).toHaveLength(1);
  });

  it('un errore non classificato del driver è un esito ignoto', async () => {
    driver.nextError = new Error('boom');
    const r = await print('prova-0015');
    expect(r.json).toMatchObject({
      code: 'UNKNOWN_OUTCOME',
      outcome: 'unknown',
    });
    expect((await print('prova-0015')).json.code).toBe(
      'OPERATION_OUTCOME_UNKNOWN',
    );
  });

  it('driver senza la capacità: 501 UNSUPPORTED, nulla stampato, chiave riutilizzabile', async () => {
    driver.capabilities.testPrint = false;
    const r = await print('prova-0016', {
      headers: { 'Accept-Language': 'en' },
    });
    expect(r.status).toBe(501);
    expect(r.json.code).toBe('UNSUPPORTED');
    expect(r.json.detail).toBe('This printer does not support the test print.');
    expect(driver.testPrints).toHaveLength(0);
    driver.capabilities.testPrint = true;
    expect((await print('prova-0016')).status).toBe(200);
  });

  it('senza stampante configurata: 503 NOT_CONFIGURED', async () => {
    await agent.configure(null, null);
    const r = await print('prova-0017');
    expect(r.status).toBe(503);
    expect(r.json.code).toBe('NOT_CONFIGURED');
  });

  it('/info elenca le nuove capacità', async () => {
    expect((await call('/info')).json.capabilities).toMatchObject({
      testPrint: true,
      rtStatus: true,
    });
  });
});

describe('GET /rt-status', () => {
  it('risponde con lo stato letto dal driver', async () => {
    const r = await call('/rt-status');
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ state: 'ready', ...driver.rtStatus });
    expect(r.json.serialNumber).toBe('99IEB000000');
  });

  it('richiede il token, l’origine e l’Host giusti', async () => {
    expect((await call('/rt-status', { token: null })).status).toBe(401);
    expect(
      (
        await call('/rt-status', {
          headers: { Origin: 'https://evil.example' },
        })
      ).status,
    ).toBe(403);
    expect(await withHost('GET', '/rt-status', 'attacker.example')).toBe(403);
    expect(driver.rtStatusReads).toBe(0);
  });

  it('con il registratore al lavoro: busy senza mettersi in coda, senza dati e senza leggere', async () => {
    let release!: () => void;
    driver.gate = new Promise<void>((r) => (release = r));
    const printing = call('/receipt', { body: receipt, key: 'vendita-6001' });
    await vi.waitFor(() => expect(agent.activity().commandInFlight).toBe(true));
    const r = await call('/rt-status');
    expect(r.status).toBe(200);
    expect(r.json).toEqual({
      state: 'busy',
      isRT: null,
      inService: null,
      trainingMode: null,
      serialNumber: null,
      inServiceSince: null,
      journal: { usedPercent: null, nearEnd: null, full: null },
      transmission: null,
    });
    expect(driver.rtStatusReads).toBe(0);
    release();
    await printing;
  });

  it('stampante spenta: state offline come /status, senza dati', async () => {
    driver.failConnect = true;
    const r = await call('/rt-status');
    expect(r.status).toBe(200);
    expect(r.json.state).toBe('offline');
    expect(r.json.serialNumber).toBeNull();
    expect((await call('/status')).json.state).toBe('offline');
  });

  it('errore del driver non di collegamento: lo stesso errore dell’API', async () => {
    driver.nextError = new DriverError('REJECTED', 'rejected', 'No.');
    expect((await call('/rt-status')).status).toBe(422);
  });

  it('driver senza la capacità: 501', async () => {
    driver.capabilities.rtStatus = false;
    const r = await call('/rt-status', {
      headers: { 'Accept-Language': 'en' },
    });
    expect(r.status).toBe(501);
    expect(r.json.detail).toBe(
      'This printer does not support reading the recorder status.',
    );
  });

  it('senza stampante configurata: 503', async () => {
    await agent.configure(null, null);
    expect((await call('/rt-status')).status).toBe(503);
  });

  it('non accetta POST e non legge nulla dal corpo', async () => {
    expect(
      (await call('/rt-status', { method: 'POST', body: {} })).status,
    ).toBe(404);
  });
});

describe('/status: giornale', () => {
  it('riporta i campi aggiuntivi del giornale se il driver li dà', async () => {
    driver.status = {
      state: 'ready',
      paperNearEnd: false,
      journalNearEnd: true,
      journalFull: false,
    };
    expect((await call('/status')).json).toEqual({
      state: 'ready',
      paperNearEnd: false,
      journalNearEnd: true,
      journalFull: false,
    });
  });
});

describe('POST /non-fiscal', () => {
  const body = {
    lines: ['SCONTRINO REGALO', 'Montatura'],
    barcode: '2900000000018',
  };
  const print = (key: string, b: unknown = body) =>
    call('/non-fiscal', { body: b, key });

  it('stampa una volta sola per chiave', async () => {
    expect((await print('regalo-0001')).status).toBe(200);
    const again = await print('regalo-0001');
    expect(again.res.headers.get('idempotent-replay')).toBe('true');
    expect(driver.nonFiscals).toEqual([body]);
  });

  it('la stessa chiave con altro contenuto è rifiutata', async () => {
    await print('regalo-0002');
    const r = await print('regalo-0002', { lines: ['altro'] });
    expect(r.status).toBe(422);
    expect(driver.nonFiscals).toHaveLength(1);
  });

  it.each([
    [{}],
    [{ lines: [] }],
    [{ lines: Array(101).fill('x') }],
    [{ lines: ['x'.repeat(201)] }],
    [{ lines: [''] }],
    [{ lines: [7] }],
    [{ lines: ['a\u001b|cAb'] }],
    [{ lines: ['a\nb'] }],
    [{ lines: ['a'], barcode: '2900000000019' }],
    [{ lines: ['a'], barcode: '290000000001' }],
    [{ lines: ['a'], barcode: 2900000000018 }],
    [{ lines: ['a'], other: true }],
    ['{'],
  ])('rifiuta %j senza stampare', async (b) => {
    expect((await print('regalo-0003', b)).status).toBe(400);
    expect(driver.nonFiscals).toHaveLength(0);
  });

  it('richiede token e origine autorizzata', async () => {
    expect(
      (await call('/non-fiscal', { body, key: 'regalo-0004', token: null }))
        .status,
    ).toBe(401);
    expect(
      (
        await call('/non-fiscal', {
          body,
          key: 'regalo-0004',
          headers: { Origin: 'https://evil.example' },
        })
      ).status,
    ).toBe(403);
    expect(driver.nonFiscals).toHaveLength(0);
  });

  it('driver senza la capacità: 501', async () => {
    driver.capabilities.nonFiscal = false;
    expect((await print('regalo-0005')).status).toBe(501);
    driver.capabilities.nonFiscal = true;
  });

  it('/info elenca le capacità', async () => {
    expect((await call('/info')).json.capabilities).toMatchObject({
      voucher: true,
      nonFiscal: true,
    });
  });
});

describe('POST /receipt con buono', () => {
  it('il metodo «voucher» è accettato', async () => {
    const r = await call('/receipt', {
      body: {
        ...receipt,
        payments: [{ method: 'voucher', amountCents: 13000 }],
      },
      key: 'vendita-7001',
    });
    expect(r.status).toBe(200);
    expect(driver.printed[0].payments[0].method).toBe('voucher');
  });
});
