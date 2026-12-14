import type { Actor } from './actor';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the identity module's auth hook on signed-in requests. */
    actor: Actor | null;
    sessionId: string | null;
  }
  interface FastifyInstance {
    /** Every route with the access it requires. Used by tests to find unguarded routes. */
    routeAccess: () => { method: string; url: string; access: 'public' | 'user' | 'root' }[];
  }
}

export {};
