import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { assignSchema } from '@nexus/shared';
import type { ModuleDeps } from '../../platform/deps';
import { parse } from '../../platform/validate';
import { actorOf, type Guards } from '../identity';
import * as custody from './service';

const requestParams = z.object({ id: z.string().min(1).max(40) });
const assetParams = z.object({ id: z.string().uuid() });

export function registerCustodyRoutes(app: FastifyInstance, { db, config }: ModuleDeps, guards: Guards) {
  // Admins and Root can assign and take returns (default decision; see README).
  app.post('/api/requests/:id/assign', { preHandler: guards.requireUser }, async (request) => {
    const { id } = parse(requestParams, request.params);
    const { assetId } = parse(assignSchema, request.body);
    return custody.assign(db, config, actorOf(request), id, assetId);
  });

  app.post('/api/requests/:id/return', { preHandler: guards.requireUser }, async (request) => {
    const { id } = parse(requestParams, request.params);
    const body = parse(z.object({ toRepair: z.boolean().optional(), note: z.string().trim().max(500).optional() }), request.body);
    return custody.acceptReturn(db, config, actorOf(request), id, body);
  });

  app.post('/api/assets/:id/scrap', { preHandler: guards.requireRoot }, async (request) => {
    const { id } = parse(assetParams, request.params);
    const { reason } = parse(z.object({ reason: z.string().trim().max(500).optional() }), request.body);
    return custody.scrap(db, actorOf(request), id, reason);
  });
}
