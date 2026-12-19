/** FIFO async mutex whose waiters can be cancelled via AbortSignal (used to serialize model inference globally). */
export class Mutex {
  private tail: Promise<void> = Promise.resolve();

  async acquire(signal?: AbortSignal): Promise<() => void> {
    let release!: () => void;
    const mine = new Promise<void>((r) => (release = r));
    const prev = this.tail;
    this.tail = prev.then(() => mine);
    if (!signal) {
      await prev;
      return release;
    }
    if (signal.aborted) {
      release();
      throw new Error('aborted');
    }
    let onAbort!: () => void;
    const aborted = new Promise<'aborted'>((res) => {
      onAbort = () => res('aborted');
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const r = await Promise.race([prev.then(() => 'ok' as const), aborted]);
    signal.removeEventListener('abort', onAbort);
    if (r === 'aborted') {
      release();
      throw new Error('aborted');
    }
    return release;
  }
}
