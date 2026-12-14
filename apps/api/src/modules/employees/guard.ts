import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import type { Config } from '../../config';
import type { Db } from '../../db/database';
import { setActor } from '../../platform/context';
import { unauthorized } from '../../platform/errors';
import { employeeCookieName, findEmployeeSession } from './sessions';

export function clearEmployeeCookie(reply: FastifyReply, config: Config) {
  reply.clearCookie(employeeCookieName(config), { path: '/', httpOnly: true, sameSite: 'strict', secure: config.COOKIE_SECURE });
}

/** Lets in an employee signed in with an emailed link. Admin sessions don't count here. */
export function createEmployeeGuard(db: Db, config: Config): preHandlerAsyncHookHandler {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const token = request.cookies[employeeCookieName(config)];
    const session = token ? await findEmployeeSession(db, token) : null;
    if (!session) {
      if (token) clearEmployeeCookie(reply, config);
      throw unauthorized('Your sign-in has ended. Please ask for a new link.');
    }
    request.employee = session;
    setActor({ t: 'employee', id: session.id, n: session.name });
  };
}
