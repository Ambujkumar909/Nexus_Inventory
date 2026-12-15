// Audit module: the append-only log of every change (who, what, before and after).
// Owns tables: audit_events, audit_chain, audit_unsealed. Rows are written only
// by database triggers (migration 0008), never by the API, so no code path can
// skip them; sealing them into a hash chain (migration 0015) makes later
// changes detectable.
import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import type { Guards } from '../identity';
import { registerAuditRoutes } from './routes';

export function auditModule(app: FastifyInstance, deps: ModuleDeps, guards: Guards) {
  registerAuditRoutes(app, deps, guards);
}

export { chainHead, sealAuditEvents, verifyAuditChain, type ChainHead, type ChainProblem } from './chain';
export { touchesSuperAdmin } from './repository';
