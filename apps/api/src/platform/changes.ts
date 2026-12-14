/**
 * Knowing when cached reads went stale.
 *
 * `ChangeSignal.version` goes up whenever units change: on the database's change
 * notifications (from any API container) and on this container's own successful
 * writes, so a user reads their own change at once. While the change listener is
 * not connected, notifications could be missed, so nothing is served from cache.
 */
export class ChangeSignal {
  version = 0;
  /** Set by the events module: true while the change listener is connected. */
  isLive: () => boolean = () => false;

  bump(): void {
    this.version++;
  }
}

/**
 * One cached read, such as the counts behind the dashboard. Callers at the same
 * moment share one query, and the result is reused until anything changes, or
 * for `maxAgeMs` at most as a safety net.
 */
export class Snapshot<T> {
  private value: { version: number; at: number; data: T } | null = null;
  private inflight: { version: number; promise: Promise<T> } | null = null;

  constructor(
    private readonly signal: ChangeSignal,
    private readonly load: () => Promise<T>,
    private readonly maxAgeMs = 30_000,
  ) {}

  get(): Promise<T> {
    const version = this.signal.version;
    const v = this.value;
    if (v && v.version === version && this.signal.isLive() && Date.now() - v.at < this.maxAgeMs) {
      return Promise.resolve(v.data);
    }
    if (this.inflight && this.inflight.version === version) return this.inflight.promise;
    const startedAt = Date.now();
    const promise = this.load()
      .then((data) => {
        // Keep it only if nothing changed while it was read.
        if (this.signal.version === version) this.value = { version, at: startedAt, data };
        return data;
      })
      .finally(() => {
        if (this.inflight?.promise === promise) this.inflight = null;
      });
    this.inflight = { version, promise };
    return promise;
  }
}
