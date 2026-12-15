// Notifications module: outgoing email through a transactional outbox.
// Owns table: email_outbox.
import type { FastifyInstance } from 'fastify';
import type { Config } from '../../config';
import type { Executor } from '../../db/database';
import type { ModuleDeps } from '../../platform/deps';
import type { Guards } from '../identity';
import { enqueueEmail } from './outbox';
import { registerNotificationRoutes } from './routes';
import { requestEmail, type RequestEvent, type RequestFacts, type UnitFacts } from './templates';

export { enqueueEmail, drainOutbox, purgeOldEmails, backoffMs, MAX_ATTEMPTS, type QueuedEmail, type DrainResult, type DrainOptions } from './outbox';
export { createMailer, logMailer, memoryMailer, messageIdFor, smtpMailer, type Mailer, type OutgoingEmail } from './mailer';
export type { RequestEvent, RequestFacts, UnitFacts } from './templates';

/**
 * Queues an email to the employee about their request, in the caller's
 * transaction. Does nothing when employee emails are off or no address is known.
 * The dedupe key means a retried transaction never sends the same news twice.
 */
export async function notifyRequest(
  db: Executor,
  config: Config,
  event: RequestEvent,
  request: RequestFacts,
  unit?: UnitFacts,
  dedupeSuffix = '',
): Promise<boolean> {
  if (!config.NOTIFY_EMPLOYEES || !request.employee_email) return false;
  const { subject, body } = requestEmail(config, event, request, unit);
  return enqueueEmail(db, {
    kind: `request.${event}`,
    to: request.employee_email,
    subject,
    body,
    dedupeKey: `request:${request.id}:${event}${dedupeSuffix}`,
  });
}

export function notificationsModule(app: FastifyInstance, deps: ModuleDeps, guards: Guards) {
  registerNotificationRoutes(app, deps, guards);
}
