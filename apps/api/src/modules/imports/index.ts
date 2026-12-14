// Imports module: bulk CSV import of units.
// Owns no tables. Writes units through the assets module.
import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import type { Guards } from '../identity';
import { registerImportRoutes } from './routes';

export { importCsv } from './service';

export function importsModule(app: FastifyInstance, deps: ModuleDeps, guards: Guards) {
  registerImportRoutes(app, deps, guards);
}
