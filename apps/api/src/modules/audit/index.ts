// Audit module: the append-only log of every change (who, what, before and after).
// Owns table: audit_events. Rows are written only by database triggers
// (migration 0008), never by the API, so no code path can skip them.
import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import type { Guards } from '../identity';
import { registerAuditRoutes } from './routes';

export function auditModule(app: FastifyInstance, deps: ModuleDeps, guards: Guards) {
  registerAuditRoutes(app, deps, guards);
}
