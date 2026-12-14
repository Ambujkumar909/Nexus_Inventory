import type { Actor } from './actor';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the identity module's auth hook on signed-in requests. */
    actor: Actor | null;
    sessionId: string | null;
  }
}

export {};
