import type { FastifyInstance } from 'fastify';
import { auditListQuerySchema } from '@nexus/shared';
import type { ModuleDeps } from '../../platform/deps';
import { parse } from '../../platform/validate';
import type { Guards } from '../identity';
import { listAuditEvents } from './repository';

export function registerAuditRoutes(app: FastifyInstance, { db }: ModuleDeps, guards: Guards) {
  // The full log, with IP addresses, is for Root only.
  app.get('/api/audit', { preHandler: guards.requireRoot }, async (request) => listAuditEvents(db, parse(auditListQuerySchema, request.query), request.actor?.role));
}
