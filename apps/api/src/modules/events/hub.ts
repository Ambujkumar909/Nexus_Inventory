import type { FastifyBaseLogger } from 'fastify';
import pg from 'pg';

export type ChangeListener = (table: string) => void;

/**
 * Listens on the 'nexus_changes' Postgres channel (filled by triggers in the
 * schema) and tells every listener which table changed. Works across several
 * API containers, because every change goes through the database.
 */
export class ChangeHub {
  private client: pg.Client | null = null;
  private listeners = new Set<ChangeListener>();
  private stopped = false;
  private retryTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly connectionString: string,
    private readonly log: FastifyBaseLogger,
  ) {}

  subscribe(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** True while LISTEN is running, so no change can be missed. */
  get connected(): boolean {
    return this.client !== null;
  }

  get size() {
    return this.listeners.size;
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.connect();
  }

  private async connect(): Promise<void> {
    const client = new pg.Client({ connectionString: this.connectionString, application_name: 'nexus-api-listen' });
    client.on('notification', (msg) => {
      try {
        const { table } = JSON.parse(msg.payload ?? '{}') as { table?: string };
        if (table) for (const l of this.listeners) l(table);
      } catch {
        // Ignore malformed payloads.
      }
    });
    client.on('error', (err) => {
      this.log.warn({ err }, 'change listener lost its connection; reconnecting');
      this.scheduleReconnect();
    });
    // A connection can also close without an error event (for example when the
    // server ends it cleanly). Reconnect then too, unless we closed it ourselves.
    client.on('end', () => {
      if (client === this.client) {
        this.log.warn('change listener connection closed; reconnecting');
        this.scheduleReconnect();
      }
    });
    try {
      await client.connect();
      await client.query('LISTEN nexus_changes');
      if (this.stopped) {
        await client.end().catch(() => {});
        return;
      }
      this.client = client;
      // After a reconnect, changes may have been missed: ask everyone to reload.
      for (const l of this.listeners) l('*');
    } catch (err) {
      this.log.warn({ err }, 'could not start change listener; retrying');
      await client.end().catch(() => {});
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect() {
    if (this.stopped || this.retryTimer) return;
    const old = this.client;
    this.client = null;
    old?.end().catch(() => {});
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, 2_000);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    await this.client?.end().catch(() => {});
    this.client = null;
  }
}
