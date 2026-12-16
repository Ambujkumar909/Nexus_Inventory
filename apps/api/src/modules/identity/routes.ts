import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { UserRole, passwordChangeSchema, passwordResetConfirmSchema, passwordResetRequestSchema, signInSchema, signUpSchema } from '@nexus/shared';
import type { ModuleDeps } from '../../platform/deps';
import { routeLimit } from '../../platform/rate-limit';
import { parse } from '../../platform/validate';
import { clearSessionCookie, type Guards } from './guards';
import { confirmPasswordReset, requestPasswordReset } from './password-reset';
import { sessionCookieName, deleteSession, findSession } from './sessions';
import * as users from './service';

const idParams = z.object({ id: z.string().uuid() });

export function actorOf(request: FastifyRequest) {
  if (!request.actor) throw new Error('Route is missing an auth guard');
  return request.actor;
}

export function registerIdentityRoutes(app: FastifyInstance, { db, config }: ModuleDeps, guards: Guards) {
  const limit = (max: number, minutes: number) => routeLimit(config, max, minutes);

  app.post('/api/auth/sign-up', { config: limit(5, 60) }, async (request, reply) => {
    await users.signUp(db, parse(signUpSchema, request.body));
    return reply.status(201).send({ message: 'Application sent. A Root admin needs to approve your account before you can sign in.' });
  });

  // Per address: 20 in a burst, then one every 45 seconds. An office behind one address shares it; guesses at one account are capped separately (10).
  app.post('/api/auth/sign-in', { config: limit(20, 15) }, async (request, reply) => {
    const input = parse(signInSchema, request.body);
    const { token, user } = await users
      .signIn(db, config, input.email, input.password, { ip: request.ip, userAgent: request.headers['user-agent'] })
      .catch((err: { code?: string }) => {
        // A security log line for every refused sign-in (OWASP ASVS 7.2.1). No email
        // or password is logged; the address and reason are enough to spot guessing.
        request.log.warn({ event: 'auth.sign_in_refused', reason: err.code ?? 'ERROR', ip: request.ip }, 'sign-in refused');
        throw err;
      });
    request.log.info({ event: 'auth.signed_in', userId: user.id, ip: request.ip }, 'signed in');
    reply.setCookie(sessionCookieName(config), token, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: config.COOKIE_SECURE,
      maxAge: config.SESSION_MAX_HOURS * 3600,
    });
    return { user };
  });

  app.post('/api/auth/sign-out', async (request, reply) => {
    const token = request.cookies[sessionCookieName(config)];
    if (token) {
      const session = await findSession(db, config, token);
      if (session) await deleteSession(db, session.sessionId);
    }
    clearSessionCookie(reply, config);
    return reply.status(204).send();
  });

  // Same answer whether or not the address has an account.
  app.post('/api/auth/password-reset/request', { config: limit(5, 15) }, async (request, reply) => {
    const { email } = parse(passwordResetRequestSchema, request.body);
    await requestPasswordReset(db, config, email, request.ip);
    request.log.info({ event: 'auth.password_reset_requested', ip: request.ip }, 'password reset requested');
    return reply.status(202).send({ message: 'If an approved account uses that email, a reset link is on its way. It works for 30 minutes.' });
  });

  app.post('/api/auth/password-reset/confirm', { config: limit(10, 15) }, async (request, reply) => {
    const { token, newPassword } = parse(passwordResetConfirmSchema, request.body);
    await confirmPasswordReset(db, token, newPassword);
    request.log.info({ event: 'auth.password_reset', ip: request.ip }, 'password reset with an emailed link');
    return reply.status(204).send();
  });

  app.get('/api/auth/me', { preHandler: guards.requireUser }, async (request) => {
    const user = await users.getUser(db, actorOf(request).id);
    return { user };
  });

  app.post('/api/auth/password', { preHandler: guards.requireUser, config: limit(10, 15) }, async (request, reply) => {
    const input = parse(passwordChangeSchema, request.body);
    await users.changeOwnPassword(db, actorOf(request), request.sessionId!, input.currentPassword, input.newPassword);
    request.log.info({ event: 'auth.password_changed', userId: actorOf(request).id, ip: request.ip }, 'password changed');
    return reply.status(204).send();
  });

  app.get('/api/users', { preHandler: guards.requireRoot }, async (request) => ({ users: await users.listUsers(db, request.actor?.role) }));

  app.patch('/api/users/:id/role', { preHandler: guards.requireRoot }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { role } = parse(z.object({ role: z.enum([UserRole.ADMIN, UserRole.ROOT]) }), request.body);
    await users.setRole(db, actorOf(request), id, role);
    request.log.info({ event: 'auth.role_changed', by: actorOf(request).id, userId: id, role }, 'role changed');
    return { user: await users.getUser(db, id) };
  });

  app.patch('/api/users/:id/approval', { preHandler: guards.requireRoot }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { approved } = parse(z.object({ approved: z.boolean() }), request.body);
    await users.setApproval(db, actorOf(request), id, approved);
    request.log.info({ event: approved ? 'auth.approved' : 'auth.suspended', by: actorOf(request).id, userId: id }, 'access changed');
    return { user: await users.getUser(db, id) };
  });

  app.delete('/api/users/:id', { preHandler: guards.requireRoot }, async (request, reply) => {
    const { id } = parse(idParams, request.params);
    await users.removeUser(db, actorOf(request), id);
    request.log.info({ event: 'auth.user_removed', by: actorOf(request).id, userId: id }, 'user removed');
    return reply.status(204).send();
  });
}
