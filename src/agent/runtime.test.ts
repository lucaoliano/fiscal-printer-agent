import net from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigError } from './driver';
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

async function create(dataDir?: string) {
  const driver = new FakeDriver();
  const registry = new DriverRegistry();
  registry.register(fakeDescriptor(driver));
  const dir = dataDir ?? (await tempDir());
  const runtime = await AgentRuntime.create({
    dataDir: dir,
    registry,
    logger: silentLogger,
    version: 'test',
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
      driverConfig: { host: '10.0.0.5' },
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
      driverConfig: { host: '10.0.0.5' },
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
      driverConfig: { host: '10.0.0.5' },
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
      driverConfig: { host: '10.0.0.5' },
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
      driverConfig: { host: '10.0.0.5' },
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
