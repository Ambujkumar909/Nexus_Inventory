import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { RequestStatus, publicRequestSchema, trackSchema } from '@nexus/shared';
import type { ModuleDeps } from '../../platform/deps';
import { conflict, forbidden, notFound, tooMany } from '../../platform/errors';
import { routeLimit } from '../../platform/rate-limit';
import { parse } from '../../platform/validate';
import { actorOf, type Guards } from '../identity';
import { notifyRequest } from '../notifications';
import * as repo from './repository';
import { approveRequest } from './service';

const idParams = z.object({ id: z.string().min(1).max(40) });

export function registerRequestRoutes(app: FastifyInstance, { db, config }: ModuleDeps, guards: Guards) {
  const limit = (max: number, minutes: number) => routeLimit(config, max, minutes);

  // ---- Public: no sign-in. Checked and limited on the server (issue H8).
  app.post('/api/public/requests', { config: limit(10, 60) }, async (request, reply) => {
    if (config.REQUIRE_EMPLOYEE_SIGN_IN) {
      throw forbidden('Please sign in with your work email to send a request.');
    }
    const input = parse(publicRequestSchema, request.body);
    // Count and insert inside one transaction that holds a lock per employee ID
    // and per email, so parallel submissions can't all pass the limit check.
    const created = await db.transaction().execute(async (trx) => {
      await repo.lockPublicLimits(trx, input.employeeId, input.email);
      if ((await repo.countOpenForEmployee(trx, input.employeeId)) >= config.PUBLIC_MAX_OPEN_PER_EMPLOYEE) {
        throw tooMany(`This employee ID already has ${config.PUBLIC_MAX_OPEN_PER_EMPLOYEE} open requests. Please wait for those to be handled.`);
      }
      if ((await repo.countRecentForEmail(trx, input.email)) >= config.PUBLIC_MAX_PER_EMAIL_PER_DAY) {
        throw tooMany('Too many requests from this email today. Please try again tomorrow.');
      }
      return repo.insertPublicRequest(trx, input, request.ip);
    });
    return reply.status(201).send({ id: created.id, status: created.status });
  });

  app.post('/api/public/track', { config: limit(30, 15) }, async (request) => {
    if (config.REQUIRE_EMPLOYEE_SIGN_IN) {
      throw forbidden('Please sign in to see your requests.');
    }
    const { requestId, employeeId } = parse(trackSchema, request.body);
    const result = await repo.track(db, requestId, employeeId);
    // Same answer whether the ID is wrong or belongs to someone else.
    if (!result) throw notFound('No request matches that request ID and employee ID.');
    return { request: result };
  });

  // ---- Signed-in

  app.post('/api/requests/:id/approve', { preHandler: guards.requireUser }, async (request) => {
    const { id } = parse(idParams, request.params);
    return { request: await approveRequest(db, config, actorOf(request), id) };
  });

  app.post('/api/requests/:id/reject', { preHandler: guards.requireUser }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { reason } = parse(z.object({ reason: z.string().trim().max(500).optional() }), request.body);
    const updated = await db.transaction().execute(async (trx) => {
      const r = await repo.lockRequest(trx, id);
      if (!r) throw notFound('That request no longer exists.');
      if (r.status !== RequestStatus.PENDING && r.status !== RequestStatus.APPROVED) {
        throw conflict(`This request is already ${r.status.toLowerCase()}.`);
      }
      await repo.markRejected(trx, id, actorOf(request), reason || null);
      await notifyRequest(trx, config, 'rejected', { ...r, rejection_reason: reason || null });
      return repo.getRequest(trx, id);
    });
    return { request: updated };
  });
}
