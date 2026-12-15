import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { PG, isDatabaseUnavailable, pgConstraint, pgErrorCode } from '../db/database';

/** An error the browser is meant to see, with a stable code and a plain message. */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, details?: unknown) => new AppError(400, 'BAD_REQUEST', message, details);
export const unauthorized = (message = 'Please sign in.') => new AppError(401, 'UNAUTHORIZED', message);
export const forbidden = (message = 'You do not have permission to do that.') => new AppError(403, 'FORBIDDEN', message);
export const notFound = (message = 'Not found.') => new AppError(404, 'NOT_FOUND', message);
export const conflict = (message: string, code = 'CONFLICT') => new AppError(409, code, message);
export const tooMany = (message: string) => new AppError(429, 'TOO_MANY_REQUESTS', message);

/** Friendly messages for unique indexes, so a duplicate never looks like success (issue H3). */
const CONSTRAINT_MESSAGES: Record<string, string> = {
  assets_serial_number_key: 'Another unit already has this serial number.',
  assets_service_id_key: 'Another unit already has this service ID.',
  users_email_key: 'An account with this email already exists.',
  users_employee_id_key: 'An account with this employee ID already exists.',
  asset_requests_one_open_loan: 'This unit is already out on another request.',
  employees_employee_id_key: 'Someone in the directory already has this employee ID.',
  employees_email_key: 'Someone in the directory already has this email.',
  offboardings_one_open: 'An offboarding is already open for this person.',
};

export function zodDetails(err: ZodError) {
  return err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}

export function registerErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((err: FastifyError | AppError | ZodError | Error, request, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.statusCode).send({ error: err.code, message: err.message, details: err.details });
    }
    if (err instanceof ZodError) {
      const details = zodDetails(err);
      return reply.status(400).send({ error: 'VALIDATION', message: details[0]?.message ?? 'Invalid input.', details });
    }
    const code = pgErrorCode(err);
    if (code === PG.OFFBOARDING_OPEN) {
      return reply.status(409).send({ error: 'OFFBOARDING', message: 'This person is being offboarded, so nothing new can go out to them.' });
    }
    if (code === PG.OFFBOARDING_ID_LOCKED) {
      return reply.status(409).send({ error: 'OFFBOARDING', message: 'This person has an open offboarding. Finish or cancel it before changing their employee ID.' });
    }
    if (code === PG.UNIQUE_VIOLATION) {
      const message = CONSTRAINT_MESSAGES[pgConstraint(err) ?? ''] ?? 'That would create a duplicate record.';
      return reply.status(409).send({ error: 'DUPLICATE', message });
    }
    if (code === PG.CHECK_VIOLATION || code === PG.FOREIGN_KEY_VIOLATION) {
      request.log.warn({ err }, 'constraint rejected a write');
      return reply.status(409).send({ error: 'CONFLICT', message: 'The database refused this change because it would break a rule.' });
    }
    if (code === PG.DEADLOCK_DETECTED || code === PG.SERIALIZATION_FAILURE) {
      request.log.warn({ err }, 'transaction lost a race after retries');
      return reply.status(409).send({ error: 'BUSY', message: 'Someone else changed this at the same moment. Please refresh and try again.' });
    }
    if (code === '22021' || code === '22P05') {
      // Text the database cannot store (a NUL byte or invalid encoding). A last line of defence behind parse().
      return reply.status(400).send({ error: 'VALIDATION', message: 'The input contains a character that cannot be saved.' });
    }
    if (code === PG.QUERY_CANCELED) {
      request.log.warn({ err }, 'query ran past the statement time limit');
      return reply.status(503).header('Retry-After', '5').send({ error: 'TIMEOUT', message: 'The server took too long to answer. Please try again in a moment.' });
    }
    if (isDatabaseUnavailable(err)) {
      request.log.error({ err }, 'database unavailable');
      return reply.status(503).header('Retry-After', '5').send({ error: 'UNAVAILABLE', message: 'The database is not reachable right now. Please try again in a moment.' });
    }
    const status = (err as FastifyError).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.status(status).send({ error: (err as FastifyError).code ?? 'BAD_REQUEST', message: err.message });
    }
    request.log.error({ err }, 'unhandled error');
    return reply.status(500).send({ error: 'INTERNAL', message: 'Something went wrong on the server. Please try again.' });
  });

  app.setNotFoundHandler((_request, reply) => {
    reply.status(404).send({ error: 'NOT_FOUND', message: 'No such endpoint.' });
  });
}
