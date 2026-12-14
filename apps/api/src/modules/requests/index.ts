// Requests module: employee requests, the public form and public tracking.
// Owns table: asset_requests.
import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import type { Guards } from '../identity';
import { registerRequestRoutes } from './routes';

export {
  findOpenLoanIdForAsset,
  getRequest,
  lockOpenLoanForAsset,
  lockRequest,
  markAssigned as markRequestAssigned,
  markReturned as markRequestReturned,
} from './repository';

export function requestsModule(app: FastifyInstance, deps: ModuleDeps, guards: Guards) {
  registerRequestRoutes(app, deps, guards);
}
