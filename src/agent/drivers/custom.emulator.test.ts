import {
  EmulatedPrinter,
  startEmulatorServer,
  type EmittedDocument,
  type EmulatorServer,
} from '@lucaoliano/custom-fiscal-printer/emulator';
import { afterEach, describe, expect, it } from 'vitest';
import type { DocumentReference, ReceiptRequest } from '../driver';
import { silentLogger } from '../testing';
import { createCustomDescriptor, type CustomDriver } from './custom';

/**
 * Il driver Custom contro l'emulatore della libreria, su TCP e con la libreria vera.
 * L'emulatore riproduce la lettura del protocollo della libreria, non una Q3X-F: questi test provano che driver e
 * libreria stanno insieme (sequenza di comandi, totali, recupero), non il comportamento del registratore.
 */

const SERIAL = 'EMULATORE01';
const ctx = { idempotencyKey: 'k-1' };

const receipt: ReceiptRequest = {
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
      vatRatePercent: 10,
    },
  ],
  payments: [{ method: 'card', amountCents: 13000 }],
};

let server: EmulatorServer | undefined;
let driver: CustomDriver | undefined;

afterEach(async () => {
  await driver?.disconnect();
  await server?.close();
  driver = server = undefined;
});

async function start(
  cardPaymentId: number | 'none' = 2,
  protocol: 'custom' | 'custom-dll' = 'custom',
) {
  server = await startEmulatorServer({ protocol });
  const descriptor = createCustomDescriptor();
  driver = descriptor.create(
    descriptor.parseConfig({
      host: '127.0.0.1',
      port: server.port,
      protocol,
      cardPaymentId: cardPaymentId === 'none' ? undefined : cardPaymentId,
    }),
    { logger: silentLogger },
  ) as CustomDriver;
  await driver.connect();
  return { emu: server.printer, driver };
}

/** Riferimento a un documento emesso, come lo conserva il gestionale. */
function reference(doc: EmittedDocument): DocumentReference {
  const [d, m, y] = [
    doc.date.slice(0, 2),
    doc.date.slice(2, 4),
    doc.date.slice(4),
  ];
  return {
    zReportNumber: doc.zReport,
    documentNumber: doc.number,
    date: `20${y}-${m}-${d}`,
    deviceSerial: SERIAL,
  };
}

const refundOf = (doc: EmittedDocument, cents = doc.totalCents) => ({
  lines: [
    {
      description: 'Occhiale da sole',
      quantity: 1,
      unitPriceCents: cents,
      vatRatePercent: 22,
    },
  ],
  reference: reference(doc),
});

describe('CustomDriver contro l’emulatore: vendite', () => {
  it('vendita con carta: totale, aliquote, forma di pagamento e numeri del documento', async () => {
    const { emu, driver } = await start();
    const result = await driver.printReceipt(receipt, ctx);

    expect(result).toEqual({
      totalCents: 13000,
      documentNumber: 1,
      zReportNumber: 1,
    });
    const doc = emu.documents[0];
    expect(doc.totalCents).toBe(13000);
    expect(doc.lines.map((l) => l.vatRatePercent)).toEqual([22, 10]);
    expect(doc.payments.map((p) => [p.form, p.amountCents])).toEqual([
      [2, 13000],
    ]);
    expect(emu.unknownCommands).toEqual([]);
    expect(emu.snapshot().phase).toBeNull();
  });

  it('carta e contanti con resto: il resto esce solo dal contante', async () => {
    const { emu, driver } = await start();
    await driver.printReceipt(
      {
        ...receipt,
        payments: [
          { method: 'card', amountCents: 5000 },
          { method: 'cash', amountCents: 10000 },
        ],
      },
      ctx,
    );
    const doc = emu.documents[0];
    expect(doc.changeCents).toBe(2000);
    expect(doc.payments.map((p) => p.form)).toEqual([2, null]);
    expect(emu.unknownCommands).toEqual([]);
  });

  it('i numeri del documento seguono la giornata: dopo la Z si riparte da 1 con la Z successiva', async () => {
    const { driver } = await start();
    expect(await driver.printReceipt(receipt, ctx)).toMatchObject({
      documentNumber: 1,
      zReportNumber: 1,
    });
    expect(await driver.printReceipt(receipt, ctx)).toMatchObject({
      documentNumber: 2,
      zReportNumber: 1,
    });
    expect(await driver.closeDay(ctx)).toEqual({ zReportNumber: 1 });
    expect(await driver.printReceipt(receipt, ctx)).toMatchObject({
      documentNumber: 1,
      zReportNumber: 2,
    });
  });

  it('carta senza forma di pagamento configurata: nessun comando di vendita arriva alla stampante', async () => {
    const { emu, driver } = await start('none');
    await expect(driver.printReceipt(receipt, ctx)).rejects.toMatchObject({
      code: 'VALIDATION',
      outcome: 'not_sent',
    });
    expect(emu.commandLog.some((c) => c.startsWith('33011'))).toBe(false);
    expect(emu.documents).toHaveLength(0);
  });

  it('aliquota non programmata: rifiutata prima di emettere', async () => {
    const { emu, driver } = await start();
    await expect(
      driver.printReceipt(
        {
          lines: [{ ...receipt.lines[0], vatRatePercent: 17 }],
          payments: [{ method: 'cash', amountCents: 12000 }],
        },
        ctx,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION', outcome: 'not_sent' });
    expect(emu.documents).toHaveLength(0);
  });

  it('totali con quantità decimali: il totale della stampante coincide con quello calcolato dall’agent', async () => {
    const { emu, driver } = await start();
    const result = await driver.printReceipt(
      {
        lines: [
          {
            description: 'Lenti',
            quantity: 2.5,
            unitPriceCents: 333,
            vatRatePercent: 22,
          },
          {
            description: 'Liquido',
            quantity: 0.333,
            unitPriceCents: 999,
            vatRatePercent: 22,
          },
        ],
        payments: [{ method: 'cash', amountCents: 2000 }],
      },
      ctx,
    );
    expect(result.totalCents).toBe(
      Math.round(2.5 * 333) + Math.round(0.333 * 999),
    );
    expect(emu.documents[0].totalCents).toBe(result.totalCents);
  });
});

describe('CustomDriver contro l’emulatore: reso, annullo e chiusure', () => {
  it('reso parziale emesso sul documento originale', async () => {
    const { emu, driver } = await start();
    await driver.printReceipt(receipt, ctx);
    const original = emu.documents[0];

    const result = await driver.printRefund(refundOf(original, 12000), ctx);
    expect(result.totalCents).toBe(12000);
    expect(emu.documents.map((d) => d.kind)).toEqual(['sale', 'refund']);
    expect(emu.documents[1].reference).toMatchObject({
      zReport: original.zReport,
      number: original.number,
    });
    expect(emu.snapshot().refundTotalCents).toBe(12000);
    expect(emu.snapshot().phase).toBeNull();
    expect(emu.unknownCommands).toEqual([]);
  });

  it('reso oltre l’importo del documento: la stampante rifiuta e lo scontrino non resta aperto', async () => {
    const { emu, driver } = await start();
    await driver.printReceipt(receipt, ctx);
    const original = emu.documents[0];

    await expect(
      driver.printRefund(refundOf(original, 13001), ctx),
    ).rejects.toBeDefined();
    expect(emu.documents).toHaveLength(1);

    // Il giro dopo la stampante si ripulisce da sola e lavora.
    await driver.printReceipt(receipt, ctx);
    expect(emu.documents).toHaveLength(2);
    expect(emu.snapshot().phase).toBeNull();
  });

  it('reso di un documento inesistente: rifiutato, nulla emesso', async () => {
    const { emu, driver } = await start();
    await driver.printReceipt(receipt, ctx);
    const original = emu.documents[0];
    const request = refundOf(original);
    request.reference = { ...request.reference, documentNumber: 99 };
    await expect(driver.printRefund(request, ctx)).rejects.toMatchObject({
      outcome: 'rejected',
    });
    expect(emu.documents).toHaveLength(1);
  });

  it('annullo: il documento originale risulta annullato e un secondo annullo è rifiutato', async () => {
    const { emu, driver } = await start();
    await driver.printReceipt(receipt, ctx);
    const original = emu.documents[0];

    await driver.voidReceipt({ reference: reference(original) }, ctx);
    expect(original.voided).toBe(true);
    expect(emu.documents.map((d) => d.kind)).toEqual(['sale', 'void']);

    await expect(
      driver.voidReceipt({ reference: reference(original) }, ctx),
    ).rejects.toMatchObject({ outcome: 'rejected' });
    expect(emu.documents).toHaveLength(2);
  });

  it('lettura X e stato', async () => {
    const { emu, driver } = await start();
    await driver.printXReport(ctx);
    expect(emu.snapshot().xReports).toBe(1);
    expect(await driver.getStatus()).toEqual({
      state: 'ready',
      paperNearEnd: false,
      journalNearEnd: false,
      journalFull: false,
    });
    emu.setPaper({ nearEnd: true });
    expect(await driver.getStatus()).toEqual({
      state: 'ready',
      paperNearEnd: true,
      journalNearEnd: false,
      journalFull: false,
    });
    emu.setCoverOpen(true);
    expect(await driver.getStatus()).toMatchObject({ state: 'cover_open' });
    emu.setCoverOpen(false);
    emu.setPaper({ empty: true });
    expect(await driver.getStatus()).toMatchObject({ state: 'paper_out' });
  });
});

describe('CustomDriver contro l’emulatore: guasti', () => {
  it('carta esaurita: nessun documento, e a carta rimessa la vendita riesce', async () => {
    const { emu, driver } = await start();
    emu.setPaper({ empty: true });
    await expect(driver.printReceipt(receipt, ctx)).rejects.toMatchObject({
      code: 'PAPER_OUT',
      retryable: true,
    });
    expect(emu.documents).toHaveLength(0);

    emu.setPaper({ empty: false });
    await driver.printReceipt(receipt, ctx);
    expect(emu.documents).toHaveLength(1);
    expect(emu.snapshot().phase).toBeNull();
  });

  it('coperchio aperto: COVER_OPEN, nessun documento', async () => {
    const { emu, driver } = await start();
    emu.setCoverOpen(true);
    await expect(driver.printReceipt(receipt, ctx)).rejects.toMatchObject({
      code: 'COVER_OPEN',
    });
    expect(emu.documents).toHaveLength(0);
  });

  it('risposta persa alla chiusura (comando eseguito): esito ignoto, il documento c’è, e il giro dopo non lo duplica', async () => {
    const { emu, driver } = await start();
    emu.inject('3011', { kind: 'lose-reply' }); // prefisso: vale anche per 30112

    await expect(driver.printReceipt(receipt, ctx)).rejects.toMatchObject({
      code: 'UNKNOWN_OUTCOME',
      outcome: 'unknown',
      retryable: false,
    });
    expect(emu.documents).toHaveLength(1);

    // Riconnessione e recupero: solo il taglio, nessun secondo documento.
    await driver.printReceipt(receipt, ctx);
    expect(emu.documents).toHaveLength(2);
    expect(emu.documents.map((d) => d.number)).toEqual([1, 2]);
    expect(emu.snapshot().phase).toBeNull();
  });

  it('comando di chiusura perso (non eseguito): esito ignoto per il client, ma la stampante torna libera', async () => {
    const { emu, driver } = await start();
    emu.inject('3011', { kind: 'lose-command' }); // prefisso: vale anche per 30112

    await expect(driver.printReceipt(receipt, ctx)).rejects.toMatchObject({
      code: 'UNKNOWN_OUTCOME',
      outcome: 'unknown',
    });
    expect(emu.documents).toHaveLength(0);

    // Cosa faccia il recupero di uno scontrino pagato e non chiuso su una stampante vera non è noto:
    // l'emulatore lo emette (ipotesi). Qui conta che poi la stampante sia libera e lavori una volta sola.
    const before = emu.documents.length;
    await driver.printReceipt(receipt, ctx);
    expect(emu.documents.length - before).toBeGreaterThanOrEqual(1);
    expect(emu.snapshot().phase).toBeNull();
  });

  it('connessione caduta mentre si registrano le righe: nessun documento emesso, e il giro dopo funziona', async () => {
    const { emu, driver } = await start();
    emu.inject('33011', { kind: 'lose-command' });

    await expect(driver.printReceipt(receipt, ctx)).rejects.toBeDefined();
    expect(emu.documents).toHaveLength(0);

    await driver.printReceipt(receipt, ctx);
    expect(emu.documents).toHaveLength(1);
    expect(emu.snapshot().phase).toBeNull();
    expect(emu.unknownCommands).toEqual([]);
  });

  it('il primo pagamento rifiutato dalla stampante: rifiuto pulito e scontrino abbandonato', async () => {
    const { emu, driver } = await start();
    emu.inject('3007', { kind: 'error', code: 16 });
    await expect(driver.printReceipt(receipt, ctx)).rejects.toMatchObject({
      code: 'PAPER_OUT',
      outcome: 'rejected',
    });
    expect(emu.documents).toHaveLength(0);

    await driver.printReceipt(receipt, ctx);
    expect(emu.documents).toHaveLength(1);
  });

  // Con `reconnect: true` la libreria riprova la connessione iniziale (5 tentativi con attesa crescente, ~6 s).
  it(
    'stampante spenta alla connessione: OFFLINE, non partito',
    { timeout: 20_000 },
    async () => {
      const dead = await startEmulatorServer();
      const port = dead.port;
      await dead.close();
      const descriptor = createCustomDescriptor();
      const d = descriptor.create(
        descriptor.parseConfig({ host: '127.0.0.1', port }),
        { logger: silentLogger },
      );
      await expect(d.connect()).rejects.toMatchObject({
        code: 'OFFLINE',
        outcome: 'not_sent',
      });
    },
  );
});

describe('CustomDriver contro l’emulatore: stampa di prova e stato RT', () => {
  const testCtx = { idempotencyKey: 'k-1', locale: 'it' as const };

  it('la stampa di prova non emette documenti né cambia i totali, e la stampante resta libera', async () => {
    const { emu, driver } = await start();
    const before = emu.snapshot();
    await driver.testPrint(testCtx);
    const after = emu.snapshot();
    expect(emu.documents).toHaveLength(0);
    expect(after).toEqual(before);
    expect(after.nonFiscalOpen).toBe(false);
    expect(emu.unknownCommands).toEqual([]);
    expect(emu.commandLog).toContain('40011');
    expect(emu.commandLog).toContain('4004');
    // e una vendita subito dopo riesce
    await driver.printReceipt(receipt, ctx);
    expect(emu.documents).toHaveLength(1);
  });

  it('risposta persa alla chiusura: nulla di fiscale emesso, il documento non fiscale non blocca la vendita dopo', async () => {
    const { emu, driver } = await start();
    emu.inject('4004', { kind: 'lose-command' });
    await expect(driver.testPrint(testCtx)).rejects.toMatchObject({
      outcome: 'not_sent',
    });
    await driver.printReceipt(receipt, ctx);
    expect(emu.documents).toHaveLength(1);
    expect(emu.snapshot().nonFiscalOpen).toBe(false);
  });

  it('stato RT: matricola, servizio e addestramento; il resto non è supportato dall’emulatore e dà null', async () => {
    const { driver } = await start();
    const s = await driver.getRtStatus();
    expect(s.isRT).toBe(true);
    expect(s.inService).toBe(true);
    expect(s.trainingMode).toBe(false);
    expect(s.serialNumber).toBe(SERIAL);
  });

  it('stato RT con registratore non in servizio', async () => {
    const { emu, driver } = await start();
    emu.setRtInService(false);
    expect(await driver.getRtStatus()).toMatchObject({
      isRT: true,
      inService: false,
    });
  });
});

describe('CustomDriver contro l’emulatore: protocollo CUSTOM DLL', () => {
  it('vendita con carta e chiusura giornata con la stampante impostata su CUSTOM DLL', async () => {
    const { emu, driver } = await start(2, 'custom-dll');
    expect(await driver.printReceipt(receipt, ctx)).toEqual({
      totalCents: 13000,
      documentNumber: 1,
      zReportNumber: 1,
    });
    expect(emu.documents[0].totalCents).toBe(13000);
    expect(emu.unknownCommands).toEqual([]);
    expect(await driver.getStatus()).toMatchObject({ state: 'ready' });
    expect(await driver.closeDay(ctx)).toEqual({ zReportNumber: 1 });
  });

  // Con `reconnect: true` la libreria ritenta la connessione iniziale prima di arrendersi.
  it(
    'protocollo sbagliato: la connessione fallisce con un messaggio che indica il protocollo',
    { timeout: 30_000 },
    async () => {
      server = await startEmulatorServer({ protocol: 'custom-dll' });
      const descriptor = createCustomDescriptor();
      const d = descriptor.create(
        descriptor.parseConfig({
          host: '127.0.0.1',
          port: server.port,
          protocol: 'custom',
        }),
        { logger: silentLogger },
      );
      await expect(d.connect()).rejects.toMatchObject({
        code: 'OFFLINE',
        message: expect.stringContaining('«Protocollo»'),
      });
    },
  );
});

describe('EmulatedPrinter come dipendenza', () => {
  it('è importabile dal sottopercorso e non dal modulo principale', async () => {
    const main = await import('@lucaoliano/custom-fiscal-printer');
    expect('EmulatedPrinter' in main).toBe(false);
    expect(new EmulatedPrinter().snapshot().receiptNumber).toBe(0);
  });
});

describe('CustomDriver contro l’emulatore: documento non fiscale', () => {
  it('righe e codice a barre senza emettere documenti, e la vendita dopo riesce', async () => {
    const { emu, driver } = await start();
    const before = emu.snapshot();
    await driver.printNonFiscal(
      { lines: ['SCONTRINO REGALO', 'Montatura'], barcode: '2900000000018' },
      ctx,
    );
    expect(emu.documents).toHaveLength(0);
    expect(emu.snapshot()).toEqual(before);
    expect(emu.unknownCommands).toEqual([]);
    expect(emu.commandLog.some((c) => c.startsWith('3023'))).toBe(true);
    await driver.printReceipt(receipt, ctx);
    expect(emu.documents).toHaveLength(1);
  });
});
