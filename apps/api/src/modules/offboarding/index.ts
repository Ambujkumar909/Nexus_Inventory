// Offboarding module: a checklist of everything someone holds when they leave.
// Owns table: offboardings. Returns and write-offs go through the custody module.
import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import type { Guards } from '../identity';
import { registerOffboardingRoutes } from './routes';

export function offboardingModule(app: FastifyInstance, deps: ModuleDeps, guards: Guards) {
  registerOffboardingRoutes(app, deps, guards);
}
