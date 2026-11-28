import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { JournalError, OperationJournal, hashRequest } from './journal';
import { tempDir } from './testing';

const H1 = hashRequest({ a: 1 });
const H2 = hashRequest({ a: 2 });

describe('OperationJournal', () => {
  it('una operazione completata si rilegge dopo il riavvio e si rigioca come replay', async () => {
    const file = path.join(await tempDir(), 'journal.jsonl');
    const j = await OperationJournal.open(file);
    expect(await j.begin('vendita-0001', 'receipt', H1)).toEqual({
      action: 'run',
    });
    await j.complete('vendita-0001', { documentNumber: 12 });

    const reopened = await OperationJournal.open(file);
    expect(await reopened.begin('vendita-0001', 'receipt', H1)).toEqual({
      action: 'replay',
      result: { documentNumber: 12 },
    });
  });

  it('un started senza esito diventa unknown al riavvio e blocca la ripetizione', async () => {
    const file = path.join(await tempDir(), 'journal.jsonl');
    const j = await OperationJournal.open(file);
    await j.begin('vendita-0002', 'receipt', H1); // crash prima dell'esito

    const reopened = await OperationJournal.open(file);
    expect(reopened.get('vendita-0002')?.status).toBe('unknown');
    const again = await reopened.begin('vendita-0002', 'receipt', H1);
    expect(again.action).toBe('blocked');
  });

  it('due richieste uguali in parallelo: una sola parte', async () => {
    const j = await OperationJournal.open(
      path.join(await tempDir(), 'journal.jsonl'),
    );
    const [a, b] = await Promise.all([
      j.begin('vendita-0003', 'receipt', H1),
      j.begin('vendita-0003', 'receipt', H1),
    ]);
    expect([a.action, b.action].sort()).toEqual(['blocked', 'run']);
  });

  it('una chiave riusata con contenuto o tipo diversi è rifiutata', async () => {
    const j = await OperationJournal.open(
      path.join(await tempDir(), 'journal.jsonl'),
    );
    await j.begin('vendita-0004', 'receipt', H1);
    await j.complete('vendita-0004', {});
    await expect(j.begin('vendita-0004', 'receipt', H2)).rejects.toMatchObject({
      code: 'KEY_REUSED',
    });
    await expect(j.begin('vendita-0004', 'void', H1)).rejects.toMatchObject({
      code: 'KEY_REUSED',
    });
  });

  it('dopo un rifiuto la stessa chiave si può ripetere, anche con contenuto corretto', async () => {
    const j = await OperationJournal.open(
      path.join(await tempDir(), 'journal.jsonl'),
    );
    await j.begin('vendita-0005', 'receipt', H1);
    await j.fail('vendita-0005', {
      code: 'REJECTED',
      outcome: 'rejected',
      message: 'IVA non valida',
    });
    expect(await j.begin('vendita-0005', 'receipt', H2)).toEqual({
      action: 'run',
    });
  });

  it('un fallimento con esito ignoto resta bloccato finché non si riconcilia', async () => {
    const j = await OperationJournal.open(
      path.join(await tempDir(), 'journal.jsonl'),
    );
    await j.begin('vendita-0006', 'receipt', H1);
    await j.fail('vendita-0006', {
      code: 'UNKNOWN_OUTCOME',
      outcome: 'unknown',
      message: 'timeout',
    });
    expect((await j.begin('vendita-0006', 'receipt', H1)).action).toBe(
      'blocked',
    );

    await j.resolve('vendita-0006', false);
    expect(await j.begin('vendita-0006', 'receipt', H1)).toEqual({
      action: 'run',
    });
  });

  it('riconciliare come emesso rende la chiave un replay con il risultato indicato', async () => {
    const j = await OperationJournal.open(
      path.join(await tempDir(), 'journal.jsonl'),
    );
    await j.begin('vendita-0007', 'receipt', H1);
    await j.fail('vendita-0007', {
      code: 'UNKNOWN_OUTCOME',
      outcome: 'unknown',
      message: 'timeout',
    });
    await j.resolve('vendita-0007', true, { documentNumber: 55 });
    expect(await j.begin('vendita-0007', 'receipt', H1)).toEqual({
      action: 'replay',
      result: { documentNumber: 55 },
    });
  });

  it('si riconcilia solo ciò che è davvero ignoto', async () => {
    const j = await OperationJournal.open(
      path.join(await tempDir(), 'journal.jsonl'),
    );
    await j.begin('vendita-0008', 'receipt', H1);
    await j.complete('vendita-0008', {});
    await expect(j.resolve('vendita-0008', true, {})).rejects.toBeInstanceOf(
      JournalError,
    );
    await expect(j.resolve('inesistente-1', true, {})).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it("una riga troncata da un crash non impedisce l'apertura", async () => {
    const file = path.join(await tempDir(), 'journal.jsonl');
    const j = await OperationJournal.open(file);
    await j.begin('vendita-0009', 'receipt', H1);
    await appendFile(file, '{"phase":"completed","key":"vendita-00'); // scrittura interrotta a metà
    const reopened = await OperationJournal.open(file);
    expect(reopened.get('vendita-0009')?.status).toBe('unknown');
    expect(
      (await readFile(file, 'utf8')).startsWith('{"phase":"started"'),
    ).toBe(true);
  });

  it('openCounts distingue operazioni in corso da quelle con esito ignoto', async () => {
    const file = path.join(await tempDir(), 'journal.jsonl');
    const j = await OperationJournal.open(file);
    expect(j.openCounts()).toEqual({ running: 0, unknown: 0 });
    await j.begin('vendita-0101', 'receipt', H1);
    expect(j.openCounts()).toEqual({ running: 1, unknown: 0 });
    await j.complete('vendita-0101', {});
    expect(j.openCounts()).toEqual({ running: 0, unknown: 0 });
    await j.begin('vendita-0102', 'receipt', H1);
    const reopened = await OperationJournal.open(file);
    expect(reopened.openCounts()).toEqual({ running: 0, unknown: 1 });
  });
});
