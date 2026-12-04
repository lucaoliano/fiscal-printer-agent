import {
  CustomFiscalError,
  CustomFiscalPrinter,
  CustomTimeoutError,
  MockTransport,
} from '@lucaoliano/custom-fiscal-printer';
import { describe, expect, it } from 'vitest';
import { ConfigError, DriverError, type ReceiptRequest } from '../driver';
import { silentLogger } from '../testing';
import {
  CustomDriver,
  createCustomDescriptor,
  mapCustomError,
  parsePercent,
  parseSerial,
  parseServiceDate,
  parseTransmission,
  testPrintLines,
  toDdMmYy,
  wrapAscii,
  type CustomDriverConfig,
} from './custom';

/** Mock della libreria con risposte realistiche e la possibilità di rompere un comando. */
class ScriptedTransport extends MockTransport {
  failRead: ((cmd: string) => Error | null) | null = null;
  commands: string[] = [];

  constructor(answers: Record<string, string | { error: number }> = {}) {
    super((cmd) => {
      this.commands.push(cmd);
      const hit = Object.entries(answers).find(([prefix]) =>
        cmd.startsWith(prefix),
      );
      const v = hit?.[1];
      if (typeof v === 'object') return { error: v.error };
      if (v !== undefined) return { data: v };
      if (cmd === '7012') return { data: '2200100005000400' }; // 22, 10, 5, 4
      if (cmd === '1004') return { data: `0042${'0'.repeat(84)}` };
      if (cmd === '1003')
        return { data: `${'0'.repeat(37)}000013000${'0'.repeat(10)}` }; // totale del documento: 130,00
      if (cmd === '1104') return { data: '0007' };
      if (cmd === '1109') return { data: '00000' };
      return {};
    });
  }

  override async read(timeoutMs?: number) {
    const err = this.failRead?.(this.sentCommands.at(-1) ?? '');
    if (err) throw err;
    return super.read(timeoutMs);
  }
}

const tcp = { kind: 'tcp', host: '192.168.1.50', port: 9100 } as const;
const config: CustomDriverConfig = {
  connection: tcp,
  protocol: 'custom',
  cardPaymentId: 2,
};

function driverWith(
  transport: ScriptedTransport,
  cfg: CustomDriverConfig = config,
  identify = false,
) {
  return new CustomDriver(
    cfg,
    silentLogger,
    () =>
      new CustomFiscalPrinter(transport, {
        statusPolling: false,
        autoIdentify: identify,
        pendingOperationDelayMs: 0,
        headerLineDelayMs: 0,
      }),
  );
}

/** Risposta a `1511` con l'RT in servizio (carattere 25 = '1'): reso e annullo richiedono RT in servizio. */
const RT_IN_SERVICE = `${'0'.repeat(25)}1${'0'.repeat(12)}`;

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
      vatRatePercent: 22,
    },
  ],
  payments: [{ method: 'card', amountCents: 13000 }],
};
const ctx = { idempotencyKey: 'vendita-9001' };

describe('CustomDriver.printReceipt', () => {
  it("apre, registra righe e pagamenti nell'ordine, chiude e legge i numeri del documento", async () => {
    const t = new ScriptedTransport();
    const d = driverWith(t);
    await d.connect();
    const result = await d.printReceipt(receipt, ctx);

    expect(result).toEqual({
      totalCents: 13000,
      documentNumber: 42,
      zReportNumber: 8,
    });
    const sent = t.commands;
    const firstItem = sent.findIndex((c) => c.startsWith('33011'));
    const pay = sent.findIndex((c) => c.startsWith('3007'));
    expect(firstItem).toBeGreaterThan(-1);
    expect(pay).toBeGreaterThan(firstItem);
    expect(sent.filter((c) => c.startsWith('33011'))).toHaveLength(2);
    expect(sent.some((c) => c.startsWith('3004'))).toBe(false); // la carta non passa come contanti
    expect(sent[pay]).toContain('0000013000'.slice(-9)); // importo 130,00 a 9 cifre
  });

  it("contanti con resto: un solo pagamento standard con l'importo dato dal cliente", async () => {
    const t = new ScriptedTransport();
    const d = driverWith(t);
    await d.connect();
    await d.printReceipt(
      { ...receipt, payments: [{ method: 'cash', amountCents: 15000 }] },
      ctx,
    );
    const pay = t.commands.filter((c) => c.startsWith('3004'));
    expect(pay).toHaveLength(1);
    expect(pay[0]).toContain('000015000');
  });

  it('carta senza forma di pagamento configurata: rifiutata PRIMA di aprire lo scontrino', async () => {
    const t = new ScriptedTransport();
    const d = driverWith(t, { connection: tcp, protocol: 'custom' });
    await d.connect();
    const before = t.commands.length;
    await expect(d.printReceipt(receipt, ctx)).rejects.toMatchObject({
      code: 'VALIDATION',
      outcome: 'not_sent',
    });
    expect(
      t.commands
        .slice(before)
        .some((c) => c.startsWith('3010') || c.startsWith('33011')),
    ).toBe(false);
  });

  it('aliquota non programmata o 0%: rifiutata prima di emettere', async () => {
    const t = new ScriptedTransport();
    const d = driverWith(t);
    await d.connect();
    const line = (vat: number) => ({
      ...receipt,
      lines: [{ ...receipt.lines[0], vatRatePercent: vat }],
      payments: [{ method: 'card' as const, amountCents: 12000 }],
    });
    await expect(d.printReceipt(line(17), ctx)).rejects.toMatchObject({
      code: 'VALIDATION',
      outcome: 'not_sent',
    });
    await expect(d.printReceipt(line(0), ctx)).rejects.toMatchObject({
      code: 'VALIDATION',
      outcome: 'not_sent',
    });
    expect(t.commands.some((c) => c.startsWith('33011'))).toBe(false);
  });

  it('timeout mentre si registrano le righe: nessun documento emesso, ripetibile, e al giro dopo si ripulisce', async () => {
    const t = new ScriptedTransport();
    const d = driverWith(t);
    await d.connect();
    t.failRead = (cmd) =>
      cmd.startsWith('33011')
        ? Object.assign(new CustomTimeoutError('t', 10, cmd), { sent: true })
        : null;
    await expect(d.printReceipt(receipt, ctx)).rejects.toMatchObject({
      code: 'OFFLINE',
      outcome: 'not_sent',
      retryable: true,
    });

    t.failRead = null;
    t.commands.length = 0;
    await d.printReceipt(receipt, ctx);
    expect(t.commands).toContain('71020'); // resetPrinter rilegge lo stato e riporta la stampante libera
  });

  it("timeout sul pagamento dopo l'invio: esito ignoto, mai ripetibile alla cieca", async () => {
    const t = new ScriptedTransport();
    const d = driverWith(t);
    await d.connect();
    t.failRead = (cmd) =>
      cmd.startsWith('3007')
        ? Object.assign(new CustomTimeoutError('t', 10, cmd), { sent: true })
        : null;
    await expect(d.printReceipt(receipt, ctx)).rejects.toMatchObject({
      code: 'UNKNOWN_OUTCOME',
      outcome: 'unknown',
      retryable: false,
    });
  });

  it('il registratore rifiuta il primo pagamento: rifiuto pulito (nulla è stato incassato)', async () => {
    const t = new ScriptedTransport({ '3007': { error: 16 } }); // carta esaurita
    const d = driverWith(t);
    await d.connect();
    await expect(d.printReceipt(receipt, ctx)).rejects.toMatchObject({
      code: 'PAPER_OUT',
      outcome: 'rejected',
      retryable: true,
    });
  });

  it('i numeri del documento non letti non trasformano uno scontrino emesso in errore', async () => {
    const t = new ScriptedTransport();
    const d = driverWith(t);
    await d.connect();
    const emitted = d.printReceipt(receipt, ctx);
    t.failRead = (cmd) => (cmd === '1004' ? new Error('ECONNRESET') : null);
    await expect(emitted).resolves.toMatchObject({ totalCents: 13000 });
  });
});

describe('CustomDriver, altre operazioni', () => {
  it('stato: coperchio e carta', async () => {
    const t = new ScriptedTransport({ '1109': '01000' });
    const d = driverWith(t);
    await d.connect();
    expect(await d.getStatus()).toEqual({
      state: 'paper_out',
      paperNearEnd: false,
      journalNearEnd: false,
      journalFull: false,
    });
  });

  it('stato: giornale elettronico in esaurimento o esaurito', async () => {
    const near = driverWith(new ScriptedTransport({ '1109': '00001' }));
    await near.connect();
    expect(await near.getStatus()).toMatchObject({
      state: 'ready',
      journalNearEnd: true,
      journalFull: false,
    });
    const full = driverWith(new ScriptedTransport({ '1109': '00010' }));
    await full.connect();
    expect(await full.getStatus()).toMatchObject({ journalFull: true });
  });

  it('reso: apre il documento sul riferimento, registra gli articoli resi e chiude senza incasso', async () => {
    const t = new ScriptedTransport({ '1511': RT_IN_SERVICE, '7101R': '0' });
    const d = driverWith(t, config, true);
    await d.connect();
    const reference = {
      zReportNumber: 7,
      documentNumber: 42,
      date: '2026-11-19',
      deviceSerial: 'STMTE110306',
    };
    await d
      .printRefund({ reference, lines: [receipt.lines[1]] }, ctx)
      .catch((e) => e);
    const refund = t.commands.find((c) => c.startsWith('7101R'));
    expect(refund).toBeDefined();
    expect(refund).toContain('191126'); // GGMMAA
    expect(
      t.commands.some((c) => c.startsWith('3004') || c.startsWith('3007')),
    ).toBe(false);
  });

  it("Z: esito ignoto se la risposta non arriva dopo l'invio", async () => {
    const t = new ScriptedTransport();
    const d = driverWith(t);
    await d.connect();
    t.failRead = (cmd) =>
      cmd === '2002'
        ? Object.assign(new CustomTimeoutError('t', 10, cmd), { sent: true })
        : null;
    await expect(d.closeDay(ctx)).rejects.toMatchObject({
      code: 'UNKNOWN_OUTCOME',
    });
  });

  it('annullo: un solo documento sul riferimento, nessun articolo né pagamento', async () => {
    const t = new ScriptedTransport({ '1511': RT_IN_SERVICE, '7101A': '1' });
    const d = driverWith(t, config, true);
    await d.connect();
    const reference = {
      zReportNumber: 7,
      documentNumber: 42,
      date: '2026-11-19',
      deviceSerial: 'STMTE110306',
    };
    await expect(d.voidReceipt({ reference }, ctx)).resolves.toEqual({
      totalCents: 0,
    });
    expect(t.commands.some((c) => c.startsWith('7101A'))).toBe(true);
    expect(
      t.commands.some((c) => c.startsWith('33011') || c.startsWith('3004')),
    ).toBe(false);
  });

  it('reso con RT non in servizio: rifiutato senza emettere nulla', async () => {
    const t = new ScriptedTransport();
    const d = driverWith(t, config, true);
    await d.connect();
    const reference = {
      zReportNumber: 7,
      documentNumber: 42,
      date: '2026-11-19',
      deviceSerial: 'STMTE110306',
    };
    await expect(
      d.printRefund({ reference, lines: [receipt.lines[1]] }, ctx),
    ).rejects.toMatchObject({ code: 'REJECTED', outcome: 'rejected' });
    expect(t.commands.some((c) => c.startsWith('7101R'))).toBe(false);
  });

  it('Z riuscita restituisce il numero', async () => {
    const t = new ScriptedTransport();
    const d = driverWith(t);
    await d.connect();
    expect(await d.closeDay(ctx)).toEqual({ zReportNumber: 7 });
  });

  it('stampante irraggiungibile alla connessione: OFFLINE non partito', async () => {
    const d = new CustomDriver(config, silentLogger, () => {
      const t = new ScriptedTransport();
      t.connect = async () => {
        throw new Error('ECONNREFUSED');
      };
      return new CustomFiscalPrinter(t, { statusPolling: false });
    });
    await expect(d.connect()).rejects.toMatchObject({
      code: 'OFFLINE',
      outcome: 'not_sent',
    });
  });
});

describe('mapCustomError', () => {
  const phase = (inPayment: boolean, registered = 0) => ({
    inPayment,
    registered,
  });

  it('errori del registratore: categorie e ripetibilità', () => {
    expect(mapCustomError(new CustomFiscalError(64, 'ERR64'))).toMatchObject({
      code: 'COVER_OPEN',
      outcome: 'rejected',
      retryable: true,
    });
    expect(mapCustomError(new CustomFiscalError(8, 'ERR08'))).toMatchObject({
      code: 'BUSY',
      retryable: true,
    });
    expect(mapCustomError(new CustomFiscalError(3, 'ERR03'))).toMatchObject({
      code: 'REJECTED',
      retryable: false,
    });
  });

  it('un rifiuto dopo pagamenti già accettati non è più un rifiuto pulito', () => {
    expect(
      mapCustomError(new CustomFiscalError(3, 'ERR03'), phase(true, 1)),
    ).toMatchObject({ outcome: 'unknown' });
  });

  it("errore di trasporto: prima del pagamento non partito; dopo l'invio ignoto; con sent=false e nessun pagamento, pulito", () => {
    const t = (sent?: boolean) =>
      Object.assign(new CustomTimeoutError('t', 1), { sent });
    expect(mapCustomError(t(true), phase(false))).toMatchObject({
      outcome: 'not_sent',
    });
    expect(mapCustomError(t(true), phase(true))).toMatchObject({
      outcome: 'unknown',
    });
    expect(mapCustomError(t(false), phase(true))).toMatchObject({
      outcome: 'not_sent',
    });
    expect(mapCustomError(t(false), phase(true, 1))).toMatchObject({
      outcome: 'unknown',
    });
  });

  it('errore sconosciuto: ignoto solo dal pagamento in poi; RangeError è un dato non valido', () => {
    expect(mapCustomError(new Error('boom'), phase(true))).toMatchObject({
      outcome: 'unknown',
    });
    expect(mapCustomError(new Error('boom'), phase(false))).toMatchObject({
      outcome: 'not_sent',
    });
    expect(mapCustomError(new RangeError('x'))).toMatchObject({
      code: 'VALIDATION',
      outcome: 'not_sent',
    });
    expect(
      mapCustomError(new DriverError('PAPER_OUT', 'not_sent', 'x')),
    ).toMatchObject({ code: 'PAPER_OUT' });
  });
});

describe('configurazione', () => {
  const d = createCustomDescriptor();

  it('campi del modulo e errori di configurazione nelle due lingue', () => {
    const it = d.fields('it');
    const en = d.fields('en');
    expect(en.map((f) => f.key)).toEqual(it.map((f) => f.key));
    expect(it[0].label).toBe('Collegamento');
    expect(en[0].label).toBe('Connection');
    expect(en.find((f) => f.key === 'protocol')?.hint).toMatch(
      /programming menu/,
    );
    for (const locale of ['it', 'en'] as const) {
      for (const f of d.fields(locale)) {
        expect(f.label).not.toBe('');
        for (const o of f.options ?? []) expect(o.label).not.toBe('');
      }
    }
    let error: unknown;
    try {
      d.parseConfig({ host: 'http://x' });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).message).toMatch(
      /^Indirizzo della stampante non valido/,
    );
    expect((error as ConfigError).localize('en')).toMatch(
      /^Invalid printer address/,
    );
  });

  it('valori di default e campi opzionali', () => {
    expect(d.parseConfig({ host: '192.168.1.50' })).toEqual({
      connection: { kind: 'tcp', host: '192.168.1.50', port: 9100 },
      protocol: 'custom',
      cardPaymentId: undefined,
      otherPaymentId: undefined,
    });
    expect(
      d.parseConfig({
        host: 'rt-cassa1.local',
        port: '9101',
        cardPaymentId: '2',
      }),
    ).toMatchObject({
      connection: { kind: 'tcp', port: 9101 },
      cardPaymentId: 2,
    });
  });

  it('protocollo: assente o vuoto vale «custom», «custom-dll» è accettato', () => {
    expect(d.parseConfig({ host: '10.0.0.1' }).protocol).toBe('custom');
    expect(d.parseConfig({ host: '10.0.0.1', protocol: '' }).protocol).toBe(
      'custom',
    );
    expect(
      d.parseConfig({ host: '10.0.0.1', protocol: 'custom-dll' }).protocol,
    ).toBe('custom-dll');
    expect(
      d.parseConfig({
        connection: 'serial',
        path: 'COM3',
        protocol: 'custom-dll',
      }).protocol,
    ).toBe('custom-dll');
  });

  it('il protocollo scelto arriva alla libreria', () => {
    const seen: string[] = [];
    const desc = createCustomDescriptor((cfg) => {
      seen.push(cfg.protocol);
      throw new Error('stop');
    });
    const dr = desc.create(
      desc.parseConfig({ host: '10.0.0.1', protocol: 'custom-dll' }),
      { logger: silentLogger },
    );
    return expect(dr.connect())
      .rejects.toThrow()
      .then(() => {
        expect(seen).toEqual(['custom-dll']);
      });
  });

  it('collegamento seriale con velocità di default', () => {
    expect(
      d.parseConfig({ connection: 'serial', path: '/dev/ttyACM0' }).connection,
    ).toEqual({ kind: 'serial', path: '/dev/ttyACM0', baudRate: 19200 });
    expect(
      d.parseConfig({ connection: 'serial', path: 'COM3', baudRate: '115200' })
        .connection,
    ).toEqual({ kind: 'serial', path: 'COM3', baudRate: 115200 });
  });

  it.each([
    [{ host: '' }],
    [{ host: 'http://192.168.1.50' }],
    [{ host: '192.168.1.50:9100' }],
    [{ host: '192.168.1.50 ; rm -rf' }],
    [{ host: '10.0.0.1', port: 0 }],
    [{ host: '10.0.0.1', port: 70000 }],
    [{ host: '10.0.0.1', port: 'abc' }],
    [{ host: '10.0.0.1', cardPaymentId: 11 }],
    [{ host: '10.0.0.1', protocol: 'xon-xoff' }],
    [{ host: '10.0.0.1', protocol: 'CUSTOM' }],
    [{ host: '10.0.0.1', protocol: 5 }],
    [{ connection: 'serial', path: '' }],
    [{ connection: 'serial', path: '/etc/passwd' }],
    [{ connection: 'serial', path: '/dev/../etc/passwd' }],
    [{ connection: 'serial', path: '/dev/../etc/passwd; x' }],
    [{ connection: 'serial', path: 'COM3', baudRate: 12345 }],
    [{ connection: 'bluetooth', host: '10.0.0.1' }],
    [null],
  ])('configurazione non valida %j', (raw) => {
    expect(() => d.parseConfig(raw)).toThrow();
  });

  it('data del documento nel formato del registratore', () => {
    expect(toDdMmYy('2026-11-19')).toBe('191126');
  });
});

/** Testo delle righe `4003`: dopo il comando e il passo (1 cifra) viene la descrizione dinamica. */
function printedTexts(t: ScriptedTransport): string[] {
  return t.commands.filter((c) => c.startsWith('4003')).map((c) => c.slice(7));
}

describe('CustomDriver.testPrint', () => {
  const at = new Date(2026, 0, 15, 9, 5);
  const testCtx = (locale: 'it' | 'en' = 'it') => ({
    idempotencyKey: 'k-1',
    locale,
  });
  const driverAt = (t: ScriptedTransport) =>
    new CustomDriver(
      config,
      silentLogger,
      () =>
        new CustomFiscalPrinter(t, {
          statusPolling: false,
          autoIdentify: false,
          pendingOperationDelayMs: 0,
          headerLineDelayMs: 0,
        }),
      () => at,
    );

  it('apre un documento non fiscale, stampa testi fissi e lo chiude: nessun comando fiscale', async () => {
    const t = new ScriptedTransport();
    const d = driverAt(t);
    await d.connect();
    const result = await d.testPrint(testCtx());
    expect(result).toEqual({ printedAt: at.toISOString() });

    const begin = t.commands.indexOf('40011');
    const end = t.commands.lastIndexOf('4004');
    const lines = t.commands.flatMap((c, i) =>
      c.startsWith('4003') ? [i] : [],
    );
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(lines.every((i) => i > begin && i < end)).toBe(true);
    const text = printedTexts(t).join('\n');
    expect(text.replace(/\n/g, ' ')).toContain(
      'DOCUMENTO NON FISCALE - STAMPA DI PROVA',
    );
    expect(text).toContain('15/01/2026 09:05');
    expect(printedTexts(t).every((l) => l.length <= 32)).toBe(true);
    // niente vendite, pagamenti, chiusure o report
    expect(
      t.commands.filter((c) => /^(3301|3004|3007|3011|2002|2001|2003)/.test(c)),
    ).toEqual([]);
  });

  it('in inglese i testi sono in inglese', async () => {
    const t = new ScriptedTransport();
    const d = driverAt(t);
    await d.connect();
    await d.testPrint(testCtx('en'));
    expect(printedTexts(t).join(' ')).toContain(
      'NON-FISCAL DOCUMENT - TEST PRINT',
    );
  });

  it('una riga rifiutata dopo l’apertura: documento chiuso, errore classificato, mai esito ignoto', async () => {
    const t = new ScriptedTransport({ '4003': { error: 9 } });
    const d = driverAt(t);
    await d.connect();
    await expect(d.testPrint(testCtx())).rejects.toMatchObject({
      code: 'REJECTED',
      outcome: 'rejected',
    });
    expect(t.commands.at(-1)).toBe('4004');
  });

  it('collegamento caduto a metà: OFFLINE non partito, chiusura tentata, e il comando dopo parte da un reset', async () => {
    const t = new ScriptedTransport();
    const d = driverAt(t);
    await d.connect();
    t.failRead = (cmd) =>
      cmd.startsWith('4003')
        ? Object.assign(new CustomTimeoutError('t', 10, cmd), { sent: true })
        : null;
    await expect(d.testPrint(testCtx())).rejects.toMatchObject({
      code: 'OFFLINE',
      outcome: 'not_sent',
    });
    expect(t.commands).toContain('4004');
    t.failRead = null;
    t.commands.length = 0;
    await d.printXReport(ctx);
    // prima di un documento si rilegge lo stato della stampante
    expect(t.commands).toContain('71020');
  });

  it('un documento non fiscale rimasto aperto non blocca la vendita successiva', async () => {
    const t = new ScriptedTransport();
    const d = driverAt(t);
    await d.connect();
    // `4004` non arriva: il documento resta aperto nella libreria
    t.failRead = (cmd) =>
      cmd === '4004'
        ? Object.assign(new CustomTimeoutError('t', 10, cmd), { sent: false })
        : null;
    await expect(d.testPrint(testCtx())).rejects.toMatchObject({
      outcome: 'not_sent',
    });
    t.failRead = null;
    await expect(d.printReceipt(receipt, ctx)).resolves.toMatchObject({
      totalCents: 13000,
    });
  });
});

describe('testo della stampa di prova', () => {
  const at = new Date(2026, 11, 3, 18, 30);

  it.each([22, 30, 44])(
    'nessuna riga supera %i colonne, in entrambe le lingue',
    (width) => {
      for (const locale of ['it', 'en'] as const) {
        for (const line of testPrintLines(locale, at, width))
          expect(line.length).toBeLessThanOrEqual(width);
      }
    },
  );

  it('solo ASCII stampabile', () => {
    for (const locale of ['it', 'en'] as const)
      expect(testPrintLines(locale, at, 44).join('')).toMatch(/^[\x20-\x7e]+$/);
  });

  it('wrapAscii: a capo sulle parole, parole lunghe spezzate, accenti e trattini tolti', () => {
    expect(wrapAscii('uno due tre', 7)).toEqual(['uno due', 'tre']);
    expect(wrapAscii('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    expect(wrapAscii('Perché – così\u0007', 44)).toEqual(['Perche - cosi?']);
    expect(wrapAscii('   ', 10)).toEqual([]);
  });
});

/** Risposta `1511`: [0] RT, [1..12) matricola, [12..22) matr. 83, [25] in servizio, [26..32) data, [33] addestramento. */
function rtAnswer(o: {
  serial?: string;
  inService?: boolean;
  training?: boolean;
  date?: string;
}): string {
  const chars = '0'.repeat(37).split('');
  const put = (at: number, text: string) =>
    text.split('').forEach((c, i) => (chars[at + i] = c));
  put(1, (o.serial ?? '99IEB000000').padEnd(11, ' '));
  chars[25] = o.inService === false ? '0' : '1';
  put(26, (o.date ?? '150324').padEnd(6, ' '));
  chars[33] = o.training ? '1' : '0';
  return chars.join('');
}

describe('CustomDriver.getRtStatus', () => {
  const answers = {
    '1511': rtAnswer({}),
    '1109': '00001', // giornale quasi esaurito
    '8008': '42.5',
    '1510': `1${'INVIO CORRISPETTIVI'.padEnd(20)}000200000`,
  };

  it('legge identità, giornale e ultimo invio', async () => {
    const d = driverWith(new ScriptedTransport(answers));
    await d.connect();
    expect(await d.getRtStatus()).toEqual({
      isRT: true,
      inService: true,
      trainingMode: false,
      serialNumber: '99IEB000000',
      inServiceSince: '2024-03-15',
      journal: { usedPercent: 42.5, nearEnd: true, full: false },
      transmission: {
        ok: true,
        errorCodes: { application: '000', http: '200', xml: '000' },
      },
    });
  });

  it('addestramento attivo e non in servizio sono riportati così come sono', async () => {
    const d = driverWith(
      new ScriptedTransport({
        ...answers,
        '1511': rtAnswer({ inService: false, training: true }),
      }),
    );
    await d.connect();
    expect(await d.getRtStatus()).toMatchObject({
      inService: false,
      trainingMode: true,
    });
  });

  it('una lettura che fallisce dà null solo per la sua parte', async () => {
    const d = driverWith(
      new ScriptedTransport({
        ...answers,
        '8008': { error: 9 },
        '1510': { error: 9 },
      }),
    );
    await d.connect();
    const s = await d.getRtStatus();
    expect(s.journal).toEqual({
      usedPercent: null,
      nearEnd: true,
      full: false,
    });
    expect(s.transmission).toBeNull();
    expect(s.serialNumber).toBe('99IEB000000');
  });

  it('valori strani della libreria: vuoti, data impossibile, matricola con simboli', async () => {
    const d = driverWith(
      new ScriptedTransport({
        ...answers,
        '1511': rtAnswer({ serial: 'AB-12 <x>', date: '310224' }),
        '1510': '',
      }),
    );
    await d.connect();
    const s = await d.getRtStatus();
    expect(s.serialNumber).toBeNull();
    expect(s.inServiceSince).toBeNull();
    expect(s.transmission).toBeNull();
  });

  it('risposta 1511 vuota: non è un RT, nessun dato inventato', async () => {
    const d = driverWith(
      new ScriptedTransport({ ...answers, '1511': { error: 5 } }),
    );
    await d.connect();
    expect(await d.getRtStatus()).toMatchObject({
      isRT: false,
      inService: false,
      trainingMode: false,
      serialNumber: null,
      inServiceSince: null,
    });
  });

  it('collegamento caduto: la prima lettura fallita ferma le altre e, senza dati, lancia OFFLINE', async () => {
    const t = new ScriptedTransport(answers);
    const d = driverWith(t);
    await d.connect();
    t.failRead = () => new CustomTimeoutError('t', 10, 'x');
    await expect(d.getRtStatus()).rejects.toMatchObject({
      code: 'OFFLINE',
      outcome: 'not_sent',
    });
    expect(t.commands.filter((c) => c === '1511')).toHaveLength(1);
    expect(t.commands).not.toContain('8008');
  });

  it('collegamento caduto a metà: si restituisce ciò che era stato letto', async () => {
    const t = new ScriptedTransport(answers);
    const d = driverWith(t);
    await d.connect();
    t.failRead = (cmd) =>
      cmd === '8008' ? new CustomTimeoutError('t', 10, cmd) : null;
    const s = await d.getRtStatus();
    expect(s.serialNumber).toBe('99IEB000000');
    expect(s.journal.usedPercent).toBeNull();
    expect(s.transmission).toBeNull();
  });

  it('la matricola non finisce nel log', async () => {
    const warnings: unknown[] = [];
    const t = new ScriptedTransport({ ...answers, '1510': { error: 9 } });
    const d = new CustomDriver(
      config,
      { ...silentLogger, warn: (m, meta) => warnings.push([m, meta]) },
      () =>
        new CustomFiscalPrinter(t, {
          statusPolling: false,
          autoIdentify: false,
        }),
    );
    await d.connect();
    await d.getRtStatus();
    expect(JSON.stringify(warnings)).not.toContain('99IEB000000');
  });
});

describe('lettura dei valori del registratore', () => {
  it('parseServiceDate', () => {
    expect(parseServiceDate('150324')).toBe('2024-03-15');
    expect(parseServiceDate(' 290224 ')).toBe('2024-02-29');
    for (const bad of [
      '',
      '      ',
      '000000',
      '310224',
      '290225',
      '1503',
      '15032024',
      'ab0324',
      null,
      undefined,
      150324,
    ])
      expect(parseServiceDate(bad), String(bad)).toBeNull();
  });

  it('parsePercent', () => {
    expect(parsePercent(42.54)).toBe(42.5);
    expect(parsePercent(0)).toBe(0);
    expect(parsePercent(100)).toBe(100);
    for (const bad of [Number.NaN, Infinity, -1, 100.5, '42', null, undefined])
      expect(parsePercent(bad), String(bad)).toBeNull();
  });

  it('parseSerial', () => {
    expect(parseSerial(' 99IEB000000 ')).toBe('99IEB000000');
    for (const bad of ['', '   ', 'AB 12', 'x'.repeat(17), '<script>', null, 5])
      expect(parseSerial(bad), String(bad)).toBeNull();
  });

  it('parseTransmission', () => {
    const ok = {
      commandStatus: '1',
      applError: '000',
      httpError: '200',
      xmlError: '000',
    };
    expect(parseTransmission(ok)).toMatchObject({ ok: true });
    expect(parseTransmission({ ...ok, httpError: '503' })).toMatchObject({
      ok: false,
    });
    expect(parseTransmission({ ...ok, applError: '017' })).toMatchObject({
      ok: false,
    });
    expect(parseTransmission({ ...ok, xmlError: '002' })).toMatchObject({
      ok: false,
    });
    // stato del comando non riconosciuto e nessun errore: non si dice né sì né no
    expect(parseTransmission({ ...ok, commandStatus: '7' })).toMatchObject({
      ok: null,
    });
    // risposta vuota o con testo non interpretabile: non disponibile
    expect(
      parseTransmission({
        commandStatus: '',
        applError: '',
        httpError: '',
        xmlError: '',
      }),
    ).toBeNull();
    expect(parseTransmission({})).toBeNull();
    expect(
      parseTransmission({ ...ok, applError: '<b>!!', httpError: 5 })
        ?.errorCodes,
    ).toEqual({ application: null, http: null, xml: '000' });
  });
});

describe('CustomDriver.printReceipt con buono', () => {
  const split: ReceiptRequest = {
    ...receipt,
    payments: [
      { method: 'voucher', amountCents: 3000 },
      { method: 'cash', amountCents: 10000 },
    ],
  };

  it('il buono va sulla forma di pagamento programmata, prima dei contanti', async () => {
    const t = new ScriptedTransport();
    const d = driverWith(t, {
      connection: tcp,
      protocol: 'custom',
      voucherPaymentId: 5,
    });
    await d.connect();
    await d.printReceipt(split, ctx);
    const pay = t.commands.filter((c) => /^300[47]/.test(c));
    expect(pay).toHaveLength(2);
    expect(pay[0]).toMatch(/^30070500.*Buono.*000003000$/);
    expect(pay[1].startsWith('3004')).toBe(true);
  });

  it('senza forma di pagamento configurata: rifiutato prima di aprire lo scontrino', async () => {
    const t = new ScriptedTransport();
    const d = driverWith(t);
    await d.connect();
    await expect(d.printReceipt(split, ctx)).rejects.toMatchObject({
      code: 'VALIDATION',
      outcome: 'not_sent',
    });
    expect(t.commands.some((c) => c.startsWith('33011'))).toBe(false);
  });

  it.each([0, 11, 'x'])(
    'indice del buono non valido: %j',
    (voucherPaymentId) => {
      expect(() =>
        createCustomDescriptor().parseConfig({
          host: '10.0.0.1',
          voucherPaymentId,
        }),
      ).toThrow();
    },
  );
});

describe('CustomDriver.printNonFiscal', () => {
  const lines = [
    'SCONTRINO REGALO',
    'Occhiale da sole “Aviatore” – montatura in metallo con lenti polarizzate',
    'Cambio entro il 03/01/2027',
  ];

  it('stampa righe adattate e codice a barre in un documento non fiscale, senza comandi fiscali', async () => {
    const t = new ScriptedTransport();
    const d = driverWith(t);
    await d.connect();
    await d.printNonFiscal({ lines, barcode: '2900000000018' }, ctx);
    const begin = t.commands.indexOf('40011');
    const end = t.commands.lastIndexOf('4004');
    const barcode = t.commands.findIndex((c) => c.startsWith('3023'));
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(barcode).toBeGreaterThan(begin);
    expect(end).toBeGreaterThan(barcode);
    expect(t.commands[barcode]).toContain('2900000000018');
    const texts = printedTexts(t);
    expect(texts.every((l) => l.length <= 32)).toBe(true);
    expect(texts.join(' ')).toContain('"Aviatore" - montatura');
    expect(
      t.commands.filter((c) => /^(3301|3004|3007|3011|2002|2001|2003)/.test(c)),
    ).toEqual([]);
  });

  it('senza codice a barre non ne stampa', async () => {
    const t = new ScriptedTransport();
    const d = driverWith(t);
    await d.connect();
    await d.printNonFiscal({ lines }, ctx);
    expect(t.commands.some((c) => c.startsWith('3023'))).toBe(false);
  });

  it('una riga rifiutata: documento chiuso e mai esito ignoto', async () => {
    const t = new ScriptedTransport({ '4003': { error: 9 } });
    const d = driverWith(t);
    await d.connect();
    await expect(d.printNonFiscal({ lines }, ctx)).rejects.toMatchObject({
      outcome: 'rejected',
    });
    expect(t.commands.at(-1)).toBe('4004');
  });
});
