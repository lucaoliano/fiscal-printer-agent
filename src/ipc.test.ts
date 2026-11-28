import { describe, expect, it } from 'vitest';
import { parseSaveRequest } from './ipc';

const valid = {
  driverId: 'custom-rt',
  driverConfig: { host: '10.0.0.5' },
  port: 47821,
  allowedOrigins: ['https://a.example'],
};

describe('parseSaveRequest', () => {
  it('accetta una richiesta valida', () => {
    expect(parseSaveRequest(valid)).toEqual(valid);
    expect(parseSaveRequest({ ...valid, driverId: null }).driverId).toBeNull();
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
    expect(() => parseSaveRequest(raw)).toThrow(TypeError);
  });
});
