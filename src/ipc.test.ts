import { describe, expect, expectTypeOf, it } from 'vitest';
import type { AgentApi } from './ipc';
import { IPC, isTrustedSenderUrl, parseSaveRequest } from './ipc';

const valid = {
  driverId: 'custom-rt',
  driverConfig: { host: '192.168.1.50' },
  port: 47821,
  allowedOrigins: ['https://a.example'],
};

describe('parseSaveRequest (lingua)', () => {
  it('il messaggio segue la lingua', () => {
    expect(() => parseSaveRequest(null, 'it')).toThrow('Richiesta non valida.');
    expect(() => parseSaveRequest(null, 'en')).toThrow('Invalid request.');
  });
});

describe('parseSaveRequest', () => {
  it('accetta una richiesta valida', () => {
    expect(parseSaveRequest(valid, 'it')).toEqual(valid);
    expect(
      parseSaveRequest({ ...valid, driverId: null }, 'it').driverId,
    ).toBeNull();
  });

  it.each([
    [null],
    ['testo'],
    [{ ...valid, driverId: 5 }],
    [{ ...valid, driverId: 'x'.repeat(65) }],
    [{ ...valid, driverConfig: null }],
    [{ ...valid, driverConfig: [] }],
    [{ ...valid, driverConfig: { host: 5 } }],
    [{ ...valid, driverConfig: { host: 'x'.repeat(301) } }],
    [{ ...valid, port: '47821' }],
    [{ ...valid, port: 1.5 }],
    [{ ...valid, allowedOrigins: 'https://a.example' }],
    [{ ...valid, allowedOrigins: [5] }],
    [
      {
        ...valid,
        allowedOrigins: Array.from({ length: 51 }, () => 'https://a.example'),
      },
    ],
  ])('rifiuta dati ostili %j', (raw) => {
    expect(() => parseSaveRequest(raw, 'it')).toThrow(TypeError);
  });
});

describe('isTrustedSenderUrl (mittente degli IPC)', () => {
  const file = 'file:///app/renderer/main_window/index.html';

  it('app installata: solo il file index.html del renderer, confronto esatto', () => {
    expect(isTrustedSenderUrl(file, undefined, file)).toBe(true);
    for (const url of [
      undefined,
      '',
      'https://evil.example/',
      `${file}?x=1`,
      `${file}#a`,
      'file:///app/renderer/main_window/other.html',
      'file:///tmp/index.html',
    ])
      expect(isTrustedSenderUrl(url, undefined, file), String(url)).toBe(false);
  });

  it('sviluppo: solo il server di sviluppo, non un host che ne condivide il prefisso', () => {
    const dev = 'http://localhost:5173';
    expect(isTrustedSenderUrl(dev, dev, file)).toBe(true);
    expect(isTrustedSenderUrl(`${dev}/`, dev, file)).toBe(true);
    expect(isTrustedSenderUrl(`${dev}/index.html`, dev, file)).toBe(true);
    expect(isTrustedSenderUrl('http://localhost:51730/', dev, file)).toBe(
      false,
    );
    expect(
      isTrustedSenderUrl('http://localhost:5173.evil.example/', dev, file),
    ).toBe(false);
    expect(isTrustedSenderUrl(file, dev, file)).toBe(false);
  });

  it('i canali di stampa di prova e stato registratore sono distinti e fissi', () => {
    expect(IPC.testPrint).toBe('agent:test-print');
    expect(IPC.rtStatus).toBe('agent:rt-status');
    expect(new Set(Object.values(IPC)).size).toBe(Object.values(IPC).length);
  });
});

describe('IPC import channel', () => {
  it('is named as expected and takes no arguments from the window', () => {
    expect(IPC.importFile).toBe('agent:import-file');
    expectTypeOf<AgentApi['importFile']>().parameters.toEqualTypeOf<[]>();
  });
});
