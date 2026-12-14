import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { listQueryParts, markLostSchema, offboardingStartSchema } from '@nexus/shared';
import type { ModuleDeps } from '../../platform/deps';
import { parse } from '../../platform/validate';
import { actorOf, type Guards } from '../identity';
import * as service from './service';

const idParams = z.object({ id: z.string().uuid() });

export function registerOffboardingRoutes(app: FastifyInstance, { db }: ModuleDeps, guards: Guards) {
  const listQuery = z.object({
    page: listQueryParts.paging.page,
    pageSize: listQueryParts.paging.pageSize,
    status: z.enum(['OPEN', 'COMPLETED', 'CANCELLED']).optional(),
  });

  // Admins see the checklists and take returns; Root starts, closes and writes off.
  app.get('/api/offboardings', { preHandler: guards.requireUser }, async (request) => service.listOffboardings(db, parse(listQuery, request.query)));

  app.get('/api/offboardings/:id', { preHandler: guards.requireUser }, async (request) => {
    const { id } = parse(idParams, request.params);
    return service.getOffboarding(db, id);
  });

  app.post('/api/offboardings', { preHandler: guards.requireRoot }, async (request, reply) => {
    const result = await service.startOffboarding(db, actorOf(request), parse(offboardingStartSchema, request.body));
    return reply.status(201).send(result);
  });

  app.post('/api/offboardings/:id/items/:requestId/lost', { preHandler: guards.requireRoot }, async (request) => {
    const { id, requestId } = parse(z.object({ id: z.string().uuid(), requestId: z.string().min(1).max(40) }), request.params);
    const { note } = parse(markLostSchema, request.body);
    return service.markLost(db, actorOf(request), id, requestId, note);
  });

  app.post('/api/offboardings/:id/complete', { preHandler: guards.requireRoot }, async (request) => {
    const { id } = parse(idParams, request.params);
    return service.completeOffboarding(db, actorOf(request), id);
  });

  app.post('/api/offboardings/:id/cancel', { preHandler: guards.requireRoot }, async (request) => {
    const { id } = parse(idParams, request.params);
    return service.cancelOffboarding(db, actorOf(request), id);
  });
}
