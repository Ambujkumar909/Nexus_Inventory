import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { listQueryParts, UserRole } from '@nexus/shared';
import type { ModuleDeps } from '../../platform/deps';
import { badRequest, conflict, notFound } from '../../platform/errors';
import { parse } from '../../platform/validate';
import { superAdminEmail, type Guards } from '../identity';
import { listOutbox, retryEmail } from './outbox';

const listQuery = z.object({
  page: listQueryParts.paging.page,
  pageSize: listQueryParts.paging.pageSize,
  status: z.enum(['QUEUED', 'SENDING', 'SENT', 'FAILED']).optional(),
});

/** Root can see what email the app has sent or failed to send, without the bodies. */
export function registerNotificationRoutes(app: FastifyInstance, { db }: ModuleDeps, guards: Guards) {
  app.get('/api/emails', { preHandler: guards.requireRoot }, async (request) => {
    const q = parse(listQuery, request.query);
    const hideTo = request.actor?.role === UserRole.SUPER_ADMIN ? null : await superAdminEmail(db);
    const { rows, total } = await listOutbox(db, { ...q, hideTo });
    return { items: rows, total, page: q.page, pageSize: q.pageSize, capped: false };
  });

  app.post('/api/emails/:id/retry', { preHandler: guards.requireRoot }, async (request) => {
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const outcome = await retryEmail(db, id);
    if (outcome === 'missing') throw notFound('That email no longer exists.');
    if (outcome === 'sensitive') throw badRequest('Sign-in and password emails cannot be sent again. Ask the person to request a new link.');
    if (outcome === 'not_failed') throw conflict('Only a failed email can be sent again.');
    return { ok: true };
  });
}
