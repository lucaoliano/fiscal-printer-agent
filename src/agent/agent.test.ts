import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Agent, OperationBlockedError } from './agent';
import { DriverError } from './driver';
import { OperationJournal } from './journal';
import { DriverRegistry } from './registry';
import { FakeDriver, fakeDescriptor, silentLogger, tempDir } from './testing';

let driver: FakeDriver;
let agent: Agent;
let dir: string;

async function openAgent(): Promise<Agent> {
  const registry = new DriverRegistry();
  registry.register(fakeDescriptor(driver));
  const a = new Agent(
    registry,
    await OperationJournal.open(path.join(dir, 'journal.jsonl')),
    silentLogger,
  );
  await a.configure('fake', { host: '192.168.1.50' });
  return a;
}

beforeEach(async () => {
  dir = await tempDir();
  driver = new FakeDriver();
  agent = await openAgent();
});

afterEach(() => agent.shutdown());

describe('Agent.testPrint', () => {
  it('è journalata come test-print e la stessa chiave è un replay', async () => {
    const first = await agent.testPrint('prova-1001', 'it');
    expect(first.replay).toBe(false);
    expect(agent.operation('prova-1001')).toMatchObject({
      kind: 'test-print',
      status: 'completed',
    });
    const second = await agent.testPrint('prova-1001', 'en');
    expect(second).toMatchObject({ replay: true });
    expect(driver.testPrints).toHaveLength(1);
  });

  it('passa dalla stessa coda delle altre operazioni', async () => {
    let release!: () => void;
    driver.gate = new Promise<void>((r) => (release = r));
    const sale = agent.execute('receipt', 'vendita-1', { a: 1 }, (d) =>
      d.printReceipt(
        { lines: [], payments: [] },
        { idempotencyKey: 'vendita-1' },
      ),
    );
    await vi.waitFor(() => expect(agent.activity().commandInFlight).toBe(true));
    const test = agent.testPrint('prova-1002', 'it');
    await vi.waitFor(() =>
      expect(agent.operation('prova-1002')?.status).toBe('running'),
    );
    expect(driver.testPrints).toHaveLength(0); // in attesa dietro lo scontrino
    release();
    await sale;
    await test;
    expect(driver.testPrints).toHaveLength(1);
  });

  it('due richieste con la stessa chiave: una stampa, l’altra è bloccata', async () => {
    let release!: () => void;
    driver.testPrintGate = new Promise<void>((r) => (release = r));
    const a = agent.testPrint('prova-1003', 'it');
    await vi.waitFor(() => expect(agent.activity().commandInFlight).toBe(true));
    await expect(agent.testPrint('prova-1003', 'it')).rejects.toBeInstanceOf(
      OperationBlockedError,
    );
    release();
    await a;
    expect(driver.testPrints).toHaveLength(1);
  });

  it('una stampa in corso conta come operazione aperta (blocca gli aggiornamenti), poi no', async () => {
    let release!: () => void;
    driver.testPrintGate = new Promise<void>((r) => (release = r));
    const a = agent.testPrint('prova-1004', 'it');
    await vi.waitFor(() =>
      expect(agent.activity()).toMatchObject({
        commandInFlight: true,
        runningOperations: 1,
      }),
    );
    release();
    await a;
    expect(agent.activity()).toEqual({
      commandInFlight: false,
      runningOperations: 0,
      unknownOperations: 0,
    });
  });

  it('esito ignoto: resta da riconciliare e conta per gli aggiornamenti; non si ripete alla cieca', async () => {
    driver.nextError = new DriverError('UNKNOWN_OUTCOME', 'unknown', 'Non so.');
    await expect(agent.testPrint('prova-1005', 'it')).rejects.toMatchObject({
      outcome: 'unknown',
    });
    expect(agent.activity().unknownOperations).toBe(1);
    await expect(agent.testPrint('prova-1005', 'it')).rejects.toBeInstanceOf(
      OperationBlockedError,
    );
    expect(driver.testPrints).toHaveLength(0);
    // la riconciliazione manuale vale come per le altre operazioni
    await agent.resolve('prova-1005', false);
    expect((await agent.testPrint('prova-1005', 'it')).replay).toBe(false);
  });

  it('un errore non classificato diventa esito ignoto', async () => {
    driver.nextError = new Error('boom');
    await expect(agent.testPrint('prova-1006', 'it')).rejects.toMatchObject({
      code: 'UNKNOWN_OUTCOME',
      outcome: 'unknown',
    });
  });

  it('la chiave di un altro tipo di operazione non si riutilizza', async () => {
    await agent.execute('x-report', 'chiave-1007', null, async () => ({}));
    await expect(agent.testPrint('chiave-1007', 'it')).rejects.toMatchObject({
      code: 'KEY_REUSED',
    });
  });

  it('capacità assente: UNSUPPORTED non partito, la chiave resta riutilizzabile', async () => {
    driver.capabilities.testPrint = false;
    await expect(agent.testPrint('prova-1008', 'it')).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      outcome: 'not_sent',
    });
    driver.capabilities.testPrint = true;
    expect((await agent.testPrint('prova-1008', 'it')).replay).toBe(false);
  });

  it('il journal sopravvive al riavvio: la chiave completata è un replay', async () => {
    await agent.testPrint('prova-1009', 'it');
    await agent.shutdown();
    agent = await openAgent();
    expect((await agent.testPrint('prova-1009', 'it')).replay).toBe(true);
    expect(driver.testPrints).toHaveLength(1);
  });
});

describe('Agent.getRtStatus', () => {
  it('non passa dal journal e non lascia operazioni aperte', async () => {
    const report = await agent.getRtStatus();
    expect(report).toMatchObject({
      state: 'ready',
      serialNumber: '99IEB000000',
    });
    expect(agent.unresolvedOperations()).toEqual([]);
    expect(agent.activity()).toMatchObject({ runningOperations: 0 });
  });

  it('busy: risponde senza attendere e senza leggere', async () => {
    let release!: () => void;
    driver.testPrintGate = new Promise<void>((r) => (release = r));
    const printing = agent.testPrint('prova-2001', 'it');
    await vi.waitFor(() => expect(agent.activity().commandInFlight).toBe(true));
    expect(await agent.getRtStatus()).toMatchObject({
      state: 'busy',
      serialNumber: null,
      transmission: null,
    });
    expect(driver.rtStatusReads).toBe(0);
    release();
    await printing;
  });

  it('offline: nessun errore, state offline; con la connessione ripristinata torna ready', async () => {
    driver.failConnect = true;
    expect((await agent.getRtStatus()).state).toBe('offline');
    driver.failConnect = false;
    expect((await agent.getRtStatus()).state).toBe('ready');
  });

  it('un errore del driver non di collegamento si propaga', async () => {
    driver.nextError = new DriverError('REJECTED', 'rejected', 'No.');
    await expect(agent.getRtStatus()).rejects.toMatchObject({
      code: 'REJECTED',
    });
  });

  it('senza stampante: NOT_CONFIGURED; senza capacità: UNSUPPORTED', async () => {
    driver.capabilities.rtStatus = false;
    await expect(agent.getRtStatus()).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
    await agent.configure(null, null);
    await expect(agent.getRtStatus()).rejects.toMatchObject({
      code: 'NOT_CONFIGURED',
    });
  });
});
