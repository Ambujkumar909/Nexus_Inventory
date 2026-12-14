// Revisions module: proposed edits to units and their review.
// Owns table: asset_revisions.
import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import type { Guards } from '../identity';
import { registerRevisionRoutes } from './routes';

export function revisionsModule(app: FastifyInstance, deps: ModuleDeps, guards: Guards) {
  registerRevisionRoutes(app, deps, guards);
}
