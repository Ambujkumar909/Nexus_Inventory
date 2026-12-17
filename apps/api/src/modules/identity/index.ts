// Identity module: accounts, passwords, sessions and role checks.
// Owns tables: users, sessions.
import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import { createGuards, type Guards } from './guards';
import { registerIdentityRoutes } from './routes';

export type { Guards } from './guards';
export { actorOf } from './routes';
export { sessionCookieName, findSession, purgeExpiredSessions } from './sessions';
export { ACCOUNT_BUCKET, countRoots, grantStaff, revokeStaff, setPassword, staffLogin, staffRolesByEmail, visibleStaffLogin, upsertRoot, upsertSuperAdmin, superAdminEmail, listUsers } from './service';
export { burnVerifyTime, hashPassword, passwordProblem, verifyPassword } from './passwords';
export { purgeExpiredResetTokens } from './password-reset';

export function identityModule(app: FastifyInstance, deps: ModuleDeps): Guards {
  const guards = createGuards(deps.db, deps.config);
  registerIdentityRoutes(app, deps, guards);
  return guards;
}
