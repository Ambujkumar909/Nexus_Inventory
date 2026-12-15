import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requestListQuerySchema, revisionListQuerySchema, timeZoneQuerySchema } from '@nexus/shared';
import type { ModuleDeps } from '../../platform/deps';
import { notFound } from '../../platform/errors';
import { parse } from '../../platform/validate';
import type { AssetsReadModel } from '../assets';
import type { Guards } from '../identity';
import * as q from './queries';

export function registerReportingRoutes(app: FastifyInstance, { db }: ModuleDeps, guards: Guards, assets: AssetsReadModel) {
  const auth = { preHandler: guards.requireUser };

  app.get('/api/reports/dashboard', auth, async (request) => q.dashboard(db, parse(timeZoneQuerySchema, request.query).tz, assets.counts));

  app.get('/api/reports/requests', auth, async (request) => q.listRequests(db, parse(requestListQuerySchema, request.query)));

  app.get('/api/reports/requests/export', auth, async (request) => q.exportRequests(db, parse(requestListQuerySchema, request.query)));

  app.get('/api/reports/requests/:id', auth, async (request) => {
    const { id } = parse(z.object({ id: z.string().min(1).max(40) }), request.params);
    const row = await q.getRequestRow(db, id);
    if (!row) throw notFound('That request no longer exists.');
    return { request: row };
  });

  app.get('/api/reports/revisions', auth, async (request) => q.listRevisions(db, parse(revisionListQuerySchema, request.query)));

  app.get('/api/reports/assets/:id/timeline', auth, async (request) => {
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const events = await q.assetTimeline(db, id, request.actor?.role);
    if (!events) throw notFound('That device no longer exists.');
    return { events };
  });

  app.get('/api/reports/assets/:id', auth, async (request) => {
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const profile = await q.assetProfile(db, id);
    if (!profile) throw notFound('That device no longer exists.');
    return profile;
  });
}
