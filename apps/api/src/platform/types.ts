import type { Actor } from './actor';

/** An employee signed in with an emailed link (employees module). */
export interface EmployeeOnRequest {
  sessionId: string;
  id: string;
  employeeId: string;
  name: string;
  email: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the identity module's auth hook on signed-in requests. */
    actor: Actor | null;
    sessionId: string | null;
    /** Set by the employees module's guard on employee requests. */
    employee: EmployeeOnRequest | null;
  }
  interface FastifyInstance {
    /** Every route with the access it requires. Used by tests to find unguarded routes. */
    routeAccess: () => { method: string; url: string; access: 'public' | 'employee' | 'user' | 'root' }[];
  }
}

export {};
