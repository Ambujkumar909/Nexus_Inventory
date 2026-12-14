// Custody module: assigning units, taking returns and scrapping.
// Owns no tables. It changes assets and requests through their modules, inside one transaction.
import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import type { Guards } from '../identity';
import { registerCustodyRoutes } from './routes';

export { acceptReturn, assign, scrap } from './service';

export function custodyModule(app: FastifyInstance, deps: ModuleDeps, guards: Guards) {
  registerCustodyRoutes(app, deps, guards);
}
