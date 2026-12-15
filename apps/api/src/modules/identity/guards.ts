import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { hasRootPowers } from '@nexus/shared';
import type { Config } from '../../config';
import type { Db } from '../../db/database';
import { setActor } from '../../platform/context';
import { forbidden, unauthorized } from '../../platform/errors';
import { sessionCookieName, findSession } from './sessions';

export interface Guards {
  /** Any approved Admin or Root. */
  requireUser: preHandlerAsyncHookHandler;
  /** Root only. */
  requireRoot: preHandlerAsyncHookHandler;
}

export function clearSessionCookie(reply: FastifyReply, config: Config) {
  reply.clearCookie(sessionCookieName(config), { path: '/', httpOnly: true, sameSite: 'strict', secure: config.COOKIE_SECURE });
}

/** Server-side role checks for every protected route (issue C3). */
export function createGuards(db: Db, config: Config): Guards {
  async function authenticate(request: FastifyRequest, reply: FastifyReply) {
    const token = request.cookies[sessionCookieName(config)];
    const session = token ? await findSession(db, config, token) : null;
    if (!session) {
      if (token) clearSessionCookie(reply, config);
      throw unauthorized('Your session has ended. Please sign in again.');
    }
    request.actor = { id: session.userId, name: session.name, role: session.role };
    setActor({ t: 'user', id: session.userId, n: session.name });
    request.sessionId = session.sessionId;
  }

  return {
    requireUser: async (request, reply) => {
      await authenticate(request, reply);
    },
    requireRoot: async (request, reply) => {
      await authenticate(request, reply);
      if (!hasRootPowers(request.actor?.role)) throw forbidden('Only a Root admin can do that.');
    },
  };
}
