// Reporting module: the read side. Builds lists, the dashboard and unit
// profiles by reading across tables. Owns no table and never writes.
import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import type { AssetsReadModel } from '../assets';
import type { Guards } from '../identity';
import { registerReportingRoutes } from './routes';

export function reportingModule(app: FastifyInstance, deps: ModuleDeps, guards: Guards, assets: AssetsReadModel) {
  registerReportingRoutes(app, deps, guards, assets);
}
