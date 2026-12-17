// Requests module: employee requests, the public form and public tracking.
// Owns table: asset_requests.
import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import type { Guards } from '../identity';
import { registerRequestRoutes } from './routes';

export {
  countOpenForEmployee,
  findOpenLoanIdForAsset,
  getRequest,
  listForEmployee as listRequestsForEmployee,
  loansForEmployee,
  lockEmployeeRequests,
  lockOpenLoanForAsset,
  lockRequest,
  markAssigned as markRequestAssigned,
  markReturned as markRequestReturned,
  type VerifiedEmployee,
} from './repository';
export { approveRequest, cancelOwn as cancelOwnRequest, editOwn as editOwnRequest, queueDueReminders, rejectOpenForEmployee, submitAsEmployee, todayIn } from './service';

export function requestsModule(app: FastifyInstance, deps: ModuleDeps, guards: Guards) {
  registerRequestRoutes(app, deps, guards);
}
