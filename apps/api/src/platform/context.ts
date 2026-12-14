import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Who is behind the current request, for the audit log. Kept in
 * AsyncLocalStorage so every database write made while handling a request can
 * be tagged with it, however deep in a module it happens, without passing it
 * through every function.
 *
 * Short keys keep the value small: it is sent to Postgres on many connections.
 */
export interface AuditActor {
  /** user = Admin or Root, employee = signed-in employee, public = no sign-in, system = jobs and command-line tools. */
  t: 'user' | 'employee' | 'public' | 'system';
  id?: string;
  n?: string;
  ip?: string;
}

interface Store {
  actor: AuditActor;
  /** Reads never write audited rows, so they don't need the actor on their connection. */
  writes: boolean;
}

const storage = new AsyncLocalStorage<Store>();

export function currentContext(): Store | undefined {
  return storage.getStore();
}

/** Runs `fn` with a fresh context. Used once per HTTP request, and by jobs and tools. */
export function runWithActor<T>(actor: AuditActor, fn: () => T, writes = true): T {
  return storage.run({ actor, writes }, fn);
}

/** Called by the auth guards once they know who is signed in. Keeps the request's IP address. */
export function setActor(actor: Omit<AuditActor, 'ip'>): void {
  const store = storage.getStore();
  if (store) store.actor = { ...actor, ip: store.actor.ip };
}

/** The value sent to Postgres as the session setting nexus.actor ('' when nobody is set). */
export function actorSetting(): string | null {
  const store = storage.getStore();
  if (!store) return '';
  if (!store.writes) return null;
  return JSON.stringify(store.actor);
}
