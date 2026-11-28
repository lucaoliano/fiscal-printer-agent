/** Coda FIFO: una sola operazione alla volta sul registratore. */
export class Mutex {
  private tail: Promise<void> = Promise.resolve();
  private waiting = 0;

  get isLocked(): boolean {
    return this.waiting > 0;
  }

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.waiting++;
    await previous;
    try {
      return await fn();
    } finally {
      this.waiting--;
      release();
    }
  }

  /** Esegue `fn` solo se nessuno ha il lock o è in coda; altrimenti restituisce `undefined` senza attendere. */
  async tryRunExclusive<T>(fn: () => Promise<T>): Promise<T | undefined> {
    if (this.waiting > 0) return undefined;
    return this.runExclusive(fn);
  }
}
