import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { reasonSchema, revisionProposalSchema } from '@nexus/shared';
import type { ModuleDeps } from '../../platform/deps';
import { conflict } from '../../platform/errors';
import { parse } from '../../platform/validate';
import { actorOf, type Guards } from '../identity';
import * as revisions from './service';

const uuidParams = z.object({ id: z.string().uuid() });

export function registerRevisionRoutes(app: FastifyInstance, { db }: ModuleDeps, guards: Guards) {
  app.get('/api/revisions', { preHandler: guards.requireUser }, async () => ({ revisions: await revisions.listRevisions(db) }));

  app.post('/api/assets/:id/revisions', { preHandler: guards.requireUser }, async (request, reply) => {
    const { id } = parse(uuidParams, request.params);
    const revision = await revisions.propose(db, actorOf(request), id, parse(revisionProposalSchema, request.body));
    return reply.status(201).send({ revision });
  });

  app.post('/api/revisions/:id/approve', { preHandler: guards.requireRoot }, async (request) => {
    const { id } = parse(uuidParams, request.params);
    const revision = await revisions.approve(db, actorOf(request), id);
    if ('stale' in revision) {
      throw conflict('This unit was changed after the edit was proposed, so the edit was marked out of date. Ask for a new edit if it is still needed.', 'STALE_REVISION');
    }
    return { revision };
  });

  app.post('/api/revisions/:id/reject', { preHandler: guards.requireRoot }, async (request) => {
    const { id } = parse(uuidParams, request.params);
    const { reason } = parse(reasonSchema, request.body);
    return { revision: await revisions.reject(db, actorOf(request), id, reason) };
  });
}
