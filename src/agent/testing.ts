import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  DeviceStatus,
  DriverDescriptor,
  ExecContext,
  FiscalPrinterDriver,
  ReceiptRequest,
  ReceiptResult,
} from './driver';
import { ConfigError } from './driver';

export const silentLogger = { info() {}, warn() {}, error() {} };

export async function tempDir(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'fiscal-agent-'));
}

/** Driver finto: conta le emissioni e può essere istruito a fallire. */
export class FakeDriver implements FiscalPrinterDriver {
  readonly capabilities = {
    refund: true,
    void: true,
    lottery: true,
    xReport: true,
  };
  printed: ReceiptRequest[] = [];
  connects = 0;
  failConnect = false;
  nextError: Error | null = null;
  status: DeviceStatus = { state: 'ready', paperNearEnd: false };
  /** Se valorizzata, `printReceipt` attende questa promise (per simulare un'emissione lenta). */
  gate: Promise<void> | null = null;

  async connect(): Promise<void> {
    this.connects++;
    if (this.failConnect) throw new Error('ECONNREFUSED');
  }
  async disconnect(): Promise<void> {}
  async getStatus(): Promise<DeviceStatus> {
    return this.status;
  }
  async printReceipt(
    request: ReceiptRequest,
    _ctx: ExecContext,
  ): Promise<ReceiptResult> {
    await this.gate;
    if (this.nextError) {
      const e = this.nextError;
      this.nextError = null;
      throw e;
    }
    this.printed.push(request);
    return {
      totalCents: 0,
      documentNumber: this.printed.length,
      zReportNumber: 7,
    };
  }
  async printRefund(): Promise<ReceiptResult> {
    return { totalCents: 0, documentNumber: 99 };
  }
  async voidReceipt(): Promise<ReceiptResult> {
    return { totalCents: 0, documentNumber: 100 };
  }
  async closeDay() {
    return { zReportNumber: 8 };
  }
  async printXReport(): Promise<void> {}
}

export function fakeDescriptor(
  driver: FakeDriver,
): DriverDescriptor<{ host: string }> {
  return {
    id: 'fake',
    label: 'Stampante finta',
    fields: [{ key: 'host', label: 'Indirizzo', type: 'text', required: true }],
    parseConfig(raw) {
      const host = (raw as { host?: unknown } | null)?.host;
      if (typeof host !== 'string' || !host)
        throw new ConfigError('Indirizzo mancante.');
      return { host };
    },
    create: () => driver,
  };
}
