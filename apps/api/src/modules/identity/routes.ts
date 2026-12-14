import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { UserRole, passwordChangeSchema, signInSchema, signUpSchema } from '@nexus/shared';
import type { ModuleDeps } from '../../platform/deps';
import { parse } from '../../platform/validate';
import { clearSessionCookie, type Guards } from './guards';
import { SESSION_COOKIE, deleteSession, findSession } from './sessions';
import * as users from './service';

const idParams = z.object({ id: z.string().uuid() });

export function actorOf(request: FastifyRequest) {
  if (!request.actor) throw new Error('Route is missing an auth guard');
  return request.actor;
}

export function registerIdentityRoutes(app: FastifyInstance, { db, config }: ModuleDeps, guards: Guards) {
  const limit = (max: number, minutes: number) =>
    config.RATE_LIMIT_ENABLED ? { rateLimit: { max, timeWindow: minutes * 60_000 } } : {};

  app.post('/api/auth/sign-up', { config: limit(5, 60) }, async (request, reply) => {
    await users.signUp(db, parse(signUpSchema, request.body));
    return reply.status(201).send({ message: 'Application sent. A Root admin needs to approve your account before you can sign in.' });
  });

  app.post('/api/auth/sign-in', { config: limit(10, 15) }, async (request, reply) => {
    const input = parse(signInSchema, request.body);
    const { token, user } = await users.signIn(db, config, input.email, input.password, {
      ip: request.ip,
      userAgent: request.headers['user-agent'],
    });
    reply.setCookie(SESSION_COOKIE, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: config.COOKIE_SECURE,
      maxAge: config.SESSION_MAX_HOURS * 3600,
    });
    return { user };
  });

  app.post('/api/auth/sign-out', async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    if (token) {
      const session = await findSession(db, config, token);
      if (session) await deleteSession(db, session.sessionId);
    }
    clearSessionCookie(reply, config);
    return reply.status(204).send();
  });

  app.get('/api/auth/me', { preHandler: guards.requireUser }, async (request) => {
    const user = await users.getUser(db, actorOf(request).id);
    return { user };
  });

  app.post('/api/auth/password', { preHandler: guards.requireUser, config: limit(10, 15) }, async (request, reply) => {
    const input = parse(passwordChangeSchema, request.body);
    await users.changeOwnPassword(db, actorOf(request), request.sessionId!, input.currentPassword, input.newPassword);
    return reply.status(204).send();
  });

  app.get('/api/users', { preHandler: guards.requireRoot }, async () => ({ users: await users.listUsers(db) }));

  app.patch('/api/users/:id/role', { preHandler: guards.requireRoot }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { role } = parse(z.object({ role: z.enum([UserRole.ADMIN, UserRole.ROOT]) }), request.body);
    await users.setRole(db, actorOf(request), id, role);
    return { user: await users.getUser(db, id) };
  });

  app.patch('/api/users/:id/approval', { preHandler: guards.requireRoot }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { approved } = parse(z.object({ approved: z.boolean() }), request.body);
    await users.setApproval(db, actorOf(request), id, approved);
    return { user: await users.getUser(db, id) };
  });

  app.delete('/api/users/:id', { preHandler: guards.requireRoot }, async (request, reply) => {
    const { id } = parse(idParams, request.params);
    await users.removeUser(db, actorOf(request), id);
    return reply.status(204).send();
  });
}
