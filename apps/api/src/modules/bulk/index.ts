// Bulk module: approve, assign, return or scrap many at once.
// Owns no tables. Each item goes through the same module functions as a single action.
import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import type { Guards } from '../identity';
import { registerBulkRoutes } from './routes';

export function bulkModule(app: FastifyInstance, deps: ModuleDeps, guards: Guards) {
  registerBulkRoutes(app, deps, guards);
}
