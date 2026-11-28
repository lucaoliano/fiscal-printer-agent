import type { SerialPortInfo } from '../ipc';

/** Porte seriali presenti sul computer, per la finestra impostazioni. `serialport` si carica solo qui, quando serve. */
export async function listSerialPorts(): Promise<SerialPortInfo[]> {
  try {
    const { SerialPort } = await import('serialport');
    const ports = await SerialPort.list();
    return ports.map((p) => ({
      path: p.path,
      label: [p.path, p.manufacturer].filter(Boolean).join(' · '),
    }));
  } catch {
    return [];
  }
}
