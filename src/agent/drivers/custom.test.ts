import {
  CustomFiscalError,
  CustomFiscalPrinter,
  CustomTimeoutError,
  MockTransport,
} from '@lucaoliano/custom-fiscal-printer';
import { describe, expect, it } from 'vitest';
import { DriverError, type ReceiptRequest } from '../driver';
import { silentLogger } from '../testing';
import {
  CustomDriver,
  createCustomDescriptor,
  mapCustomError,
  toDdMmYy,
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

const tcp = { kind: 'tcp', host: '10.0.0.5', port: 9100 } as const;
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
    });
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
