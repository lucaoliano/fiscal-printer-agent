import type { DriverDescriptor } from './driver';

export class DriverRegistry {
  private readonly drivers = new Map<string, DriverDescriptor>();

  register<C>(descriptor: DriverDescriptor<C>): void {
    if (this.drivers.has(descriptor.id)) {
      throw new Error(`Driver già registrato: ${descriptor.id}`);
    }
    this.drivers.set(descriptor.id, descriptor as DriverDescriptor);
  }

  get(id: string): DriverDescriptor | undefined {
    return this.drivers.get(id);
  }

  list(): DriverDescriptor[] {
    return [...this.drivers.values()];
  }
}
