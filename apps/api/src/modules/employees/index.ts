// Employees module: the employee directory, and email sign-in for employees.
// Owns tables: employees, employee_sign_in_tokens, employee_sessions.
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import type { Guards } from '../identity';
import { createEmployeeGuard } from './guard';
import { registerEmployeeRoutes } from './routes';

export { findByEmployeeId as findEmployeeByEmployeeId, markLeftByEmployeeId, type EmployeeDto } from './directory';
export { createEmployeeSession, purgeExpiredEmployeeSessions, employeeCookieName } from './sessions';
export { SIGN_IN_LINK_MINUTES } from './sign-in';

export function employeesModule(app: FastifyInstance, deps: ModuleDeps, guards: Guards): { requireEmployee: preHandlerAsyncHookHandler } {
  const requireEmployee = createEmployeeGuard(deps.db, deps.config);
  registerEmployeeRoutes(app, deps, guards, requireEmployee);
  return { requireEmployee };
}
