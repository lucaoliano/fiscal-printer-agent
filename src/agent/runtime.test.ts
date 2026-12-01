import net from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigError, DriverError } from './driver';
import { msg } from './i18n';
import { DriverRegistry } from './registry';
import { AgentRuntime } from './runtime';
import { FakeDriver, fakeDescriptor, silentLogger, tempDir } from './testing';

const runtimes: AgentRuntime[] = [];
const servers: net.Server[] = [];

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((r) => r.stop()));
  await Promise.all(
    servers.splice(0).map((s) => new Promise((r) => s.close(r))),
  );
});

async function create(dataDir?: string, locale: 'it' | 'en' = 'it') {
  const driver = new FakeDriver();
  const registry = new DriverRegistry();
  registry.register(fakeDescriptor(driver));
  const dir = dataDir ?? (await tempDir());
  const runtime = await AgentRuntime.create({
    dataDir: dir,
    registry,
    logger: silentLogger,
    version: 'test',
    locale,
    portRange: [0, 65535],
  });
  runtimes.push(runtime);
  return { runtime, driver, dir };
}

const withPort = async (runtime: AgentRuntime, port = 0) => {
  const s = runtime.state().settings;
  return { ...s, http: { ...s.http, port } };
};

describe('AgentRuntime', () => {
  it('al primo avvio crea le impostazioni con un token e parte senza stampante', async () => {
    const { runtime, dir } = await create();
    await runtime.apply(await withPort(runtime)); // porta effimera per il test
    const state = runtime.state();
    expect(state.settings.driverId).toBeNull();
    expect(state.settings.http.token.length).toBeGreaterThanOrEqual(16);
    expect(state.serverPort).not.toBeNull();
    expect(dir).toBeTruthy();
  });

  it('applica una stampante valida, la salva e la ritrova al riavvio', async () => {
    const first = await create();
    await first.runtime.apply({
      ...(await withPort(first.runtime)),
      driverId: 'fake',
      driverConfig: { host: '192.168.1.50' },
    });
    await first.runtime.stop();

    const second = await create(first.dir);
    await second.runtime.start();
    expect(second.runtime.state().settings.driverId).toBe('fake');
    expect(second.runtime.state().driverError).toBeNull();
    expect((await second.runtime.checkConnection()).ok).toBe(true);
  });

  it("una configurazione non valida lascia tutto com'era", async () => {
    const { runtime } = await create();
    await runtime.apply({
      ...(await withPort(runtime)),
      driverId: 'fake',
      driverConfig: { host: '192.168.1.50' },
    });
    const before = runtime.state();

    await expect(
      runtime.apply({ ...before.settings, driverConfig: { host: '' } }),
    ).rejects.toBeInstanceOf(ConfigError);
    await expect(
      runtime.apply({ ...before.settings, driverId: 'inesistente' }),
    ).rejects.toThrow('non supportata');
    expect(runtime.state().settings).toEqual(before.settings);
    expect((await runtime.checkConnection()).ok).toBe(true);
  });

  it('origini non valide sono rifiutate con un messaggio chiaro', async () => {
    const { runtime } = await create();
    const base = await withPort(runtime);
    for (const bad of [
      'gestionale.example',
      'http://gestionale.example',
      'https://gestionale.example/app',
      'javascript:alert(1)',
    ]) {
      await expect(
        runtime.apply({
          ...base,
          http: { ...base.http, allowedOrigins: [bad] },
        }),
      ).rejects.toThrow(/Origine non valida/);
    }
    await runtime.apply({
      ...base,
      http: {
        ...base.http,
        allowedOrigins: [
          'https://gestionale.example',
          'https://gestionale.example',
          'http://localhost:4200',
        ],
      },
    });
    expect(runtime.state().settings.http.allowedOrigins).toEqual([
      'https://gestionale.example',
      'http://localhost:4200',
    ]);
  });

  it('porta già occupata: errore chiaro e si resta sulla porta di prima', async () => {
    const { runtime } = await create();
    await runtime.apply(await withPort(runtime));

    const busy = net.createServer();
    servers.push(busy);
    await new Promise<void>((r) => busy.listen(0, '127.0.0.1', r));
    const busyPort = (busy.address() as net.AddressInfo).port;

    await expect(
      runtime.apply(await withPort(runtime, busyPort)),
    ).rejects.toThrow('già in uso');
    const state = runtime.state();
    expect(state.serverPort).not.toBeNull();
    expect(state.settings.http.port).toBe(0); // impostazioni invariate (0 = porta effimera del test)
    const res = await fetch(
      `http://127.0.0.1:${state.serverPort}/api/v1/health`,
    );
    expect(res.status).toBe(200);
  });

  it('rigenerare il token invalida quello vecchio', async () => {
    const { runtime } = await create();
    await runtime.apply(await withPort(runtime));
    const oldToken = runtime.state().settings.http.token;
    await runtime.regenerateToken();
    const state = runtime.state();
    expect(state.settings.http.token).not.toBe(oldToken);
    const call = (token: string) =>
      fetch(`http://127.0.0.1:${state.serverPort}/api/v1/status`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    expect((await call(oldToken)).status).toBe(401);
    expect((await call(state.settings.http.token)).status).not.toBe(401);
  });

  it('token troppo corto rifiutato', async () => {
    const { runtime } = await create();
    const base = await withPort(runtime);
    await expect(
      runtime.apply({ ...base, http: { ...base.http, token: 'corto' } }),
    ).rejects.toThrow('almeno 16');
  });

  it("con un driver salvato e poi non più valido l'agent parte comunque e lo dice", async () => {
    const { runtime, dir } = await create();
    await runtime.apply({
      ...(await withPort(runtime)),
      driverId: 'fake',
      driverConfig: { host: '192.168.1.50' },
    });
    await runtime.stop();

    const { writeFile, readFile } = await import('node:fs/promises');
    const file = path.join(dir, 'settings.json');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    saved.driverConfig = { host: '' };
    saved.http.port = 0;
    await writeFile(file, JSON.stringify(saved));

    const again = await create(dir);
    await again.runtime.start();
    expect(again.runtime.state().driverError).toContain('Indirizzo mancante');
    expect(again.runtime.state().serverPort).not.toBeNull();
    expect((await again.runtime.checkConnection()).ok).toBe(false);
  });

  it('segnala le operazioni con esito ignoto', async () => {
    const { runtime } = await create();
    await runtime.apply({
      ...(await withPort(runtime)),
      driverId: 'fake',
      driverConfig: { host: '192.168.1.50' },
    });
    expect(runtime.state().unresolvedOperations).toBe(0);
  });
});

describe('impostazioni danneggiate', () => {
  it("un settings.json illeggibile non impedisce l'avvio: si conserva e si riparte da zero", async () => {
    const dir = await tempDir();
    const { writeFile, readdir } = await import('node:fs/promises');
    await writeFile(path.join(dir, 'settings.json'), '{ non json');
    const { runtime } = await create(dir);
    expect(runtime.state().settings.driverId).toBeNull();
    expect(
      (await readdir(dir)).some((f) => f.startsWith('settings.json.corrotto-')),
    ).toBe(true);
  });

  it('activity: comando in corso mentre il driver emette, poi di nuovo fermo', async () => {
    const { runtime, driver } = await create();
    await runtime.apply({
      ...(await withPort(runtime)),
      driverId: 'fake',
      driverConfig: { host: '192.168.1.50' },
    });
    expect(runtime.agent.activity()).toEqual({
      commandInFlight: false,
      runningOperations: 0,
      unknownOperations: 0,
    });
    let open!: () => void;
    driver.gate = new Promise<void>((r) => (open = r));
    const printing = runtime.agent.execute(
      'receipt',
      'vendita-7001',
      { x: 1 },
      (d) =>
        d.printReceipt({ lines: [], payments: [] } as never, {
          idempotencyKey: 'vendita-7001',
        }),
    );
    // Gestita subito: se un'asserzione fallisce, la chiusura del test non lascia una promise rifiutata senza gestore.
    const settled = printing.catch(() => undefined);
    // Niente attese a tempo: prima del comando c'è la scrittura del journal su disco, lenta su Windows.
    await vi.waitFor(() =>
      expect(runtime.agent.activity()).toMatchObject({
        commandInFlight: true,
        runningOperations: 1,
      }),
    );
    open();
    await settled;
    expect(runtime.agent.activity().commandInFlight).toBe(false);
  });
});

describe("lingua dell'interfaccia", () => {
  it('stato, verifica e errori di configurazione seguono la lingua del sistema', async () => {
    const it = await create();
    const en = await create(undefined, 'en');
    expect(it.runtime.state().locale).toBe('it');
    expect(en.runtime.state().locale).toBe('en');
    expect((await it.runtime.checkConnection()).message).toBe(
      'Scegli e salva una stampante prima di verificare.',
    );
    expect((await en.runtime.checkConnection()).message).toBe(
      'Choose and save a printer before checking.',
    );
    // `apply` lancia errori con chiave: la finestra li rende nella lingua del sistema (main.ts, `fail`).
    const reason = async (p: Promise<unknown>) => {
      const e = await p.then(
        () => undefined,
        (x: unknown) => x,
      );
      expect(e).toBeInstanceOf(ConfigError);
      return (e as ConfigError).localize('en');
    };
    const base = await withPort(en.runtime);
    expect(await reason(en.runtime.apply({ ...base, driverId: 'nope' }))).toBe(
      'Printer not supported.',
    );
    expect(
      await reason(
        en.runtime.apply({ ...base, http: { ...base.http, port: 70000 } }),
      ),
    ).toBe('Invalid agent port: a number from 0 to 65535 is required.');
    expect(
      await reason(
        en.runtime.apply({
          ...base,
          http: { ...base.http, allowedOrigins: ['http://evil.example'] },
        }),
      ),
    ).toMatch(/^Invalid origin/);
  });

  it('la stampante fuori linea e la porta occupata sono spiegate nella lingua scelta', async () => {
    const { runtime, driver } = await create(undefined, 'en');
    await runtime.apply({
      ...(await withPort(runtime)),
      driverId: 'fake',
      driverConfig: { host: '192.168.1.50' },
    });
    driver.status = { state: 'paper_out', paperNearEnd: false };
    expect((await runtime.checkConnection()).message).toBe(
      'Out of paper: replace the roll.',
    );
    const busy = await new Promise<net.Server>((resolve) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => resolve(s));
    });
    servers.push(busy);
    const port = (busy.address() as net.AddressInfo).port;
    const clash = await runtime
      .apply({
        ...(await withPort(runtime)),
        driverId: 'fake',
        driverConfig: { host: '192.168.1.50' },
        http: { ...runtime.state().settings.http, port },
      })
      .catch((e: unknown) => e);
    // la porta occupata arriva già nella lingua del sistema, perché il runtime la rende subito
    expect((clash as ConfigError).message).toMatch(
      `Port ${port} is already in use`,
    );
  });
});

describe('stampa di prova e stato registratore dalla finestra impostazioni', () => {
  async function configured(locale: 'it' | 'en' = 'it') {
    const ctx = await create(undefined, locale);
    await ctx.runtime.apply({
      ...(await withPort(ctx.runtime)),
      driverId: 'fake',
      driverConfig: { host: '192.168.1.50' },
    });
    return ctx;
  }

  it('senza stampante: messaggio chiaro, nessuna operazione', async () => {
    const { runtime, driver } = await create();
    expect(await runtime.testPrint('settings-test-print-1')).toEqual({
      ok: false,
      message: 'Scegli e salva una stampante prima di verificare.',
    });
    expect((await runtime.rtStatus()).ok).toBe(false);
    expect(driver.testPrints).toHaveLength(0);
  });

  it('stampa di prova: nella lingua dell’interfaccia, journalata, e ogni chiave è una stampa', async () => {
    const { runtime, driver } = await configured('en');
    expect(await runtime.testPrint('settings-test-print-1')).toEqual({
      ok: true,
      value: null,
    });
    await runtime.testPrint('settings-test-print-2');
    expect(driver.testPrints.map((c) => c.locale)).toEqual(['en', 'en']);
    expect(runtime.agent.operation('settings-test-print-1')?.kind).toBe(
      'test-print',
    );
  });

  it('errore del driver: testo localizzato, senza nomi interni', async () => {
    const { runtime, driver } = await configured('en');
    driver.nextError = new DriverError(
      'PAPER_OUT',
      'rejected',
      msg('runtime.paperOut'),
    );
    expect(await runtime.testPrint('settings-test-print-3')).toEqual({
      ok: false,
      message: 'Out of paper: replace the roll.',
    });
    driver.nextError = new Error('boom');
    const unknown = await runtime.testPrint('settings-test-print-4');
    expect(unknown.ok).toBe(false);
    expect(JSON.stringify(unknown)).not.toMatch(/boom|UNKNOWN_OUTCOME/);
  });

  it('stato registratore: dati e offline', async () => {
    const { runtime, driver } = await configured();
    const ok = await runtime.rtStatus();
    expect(ok).toMatchObject({
      ok: true,
      value: { state: 'ready', serialNumber: '99IEB000000' },
    });
    driver.nextError = new DriverError(
      'OFFLINE',
      'not_sent',
      msg('runtime.offline'),
    );
    expect(await runtime.rtStatus()).toMatchObject({
      ok: true,
      value: { state: 'offline' },
    });
  });
});
