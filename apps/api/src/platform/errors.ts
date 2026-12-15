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
  assets_serial_number_key: 'Another device already has this serial number.',
  assets_service_id_key: 'Another device already has this asset tag.',
  users_email_key: 'An account with this email already exists.',
  users_employee_id_key: 'An account with this employee ID already exists.',
  asset_requests_one_open_loan: 'This device is already out on another request.',
  employees_employee_id_key: 'Someone in the directory already has this employee ID.',
  employees_email_key: 'Someone in the directory already has this email.',
  offboardings_one_open: 'An offboarding is already open for this person.',
};

/** Field names as people know them. Anything else is turned from camelCase into words. */
const FIELD_LABELS: Record<string, string> = {
  employeeId: 'Employee ID',
  serialNumber: 'Serial number',
  serial_number: 'Serial number',
  serviceId: 'Asset tag',
  service_id: 'Asset tag',
  assetId: 'Device',
  assetIds: 'Devices',
  accessoryId: 'Accessory',
  requestId: 'Request',
  requestIds: 'Requests',
  items: 'Items',
  returnDate: 'Return date',
  lastDay: 'Last day',
  purchaseDate: 'Purchase date',
  purchase_date: 'Purchase date',
  replacementServiceId: 'Asset tag of the device being replaced',
  newPassword: 'New password',
  currentPassword: 'Current password',
  csv: 'File',
  id: 'ID',
};

function fieldLabel(path: PropertyKey[]): string {
  const key = [...path].reverse().find((p) => typeof p === 'string') as string | undefined;
  if (!key) return 'This value';
  if (FIELD_LABELS[key]) return FIELD_LABELS[key];
  const words = key.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** zod's own wording ("Invalid input: expected string, received undefined") is for developers. */
const BUILT_IN_MESSAGE = /^(Invalid|Too (big|small)|Unrecognized|Expected|Required$)/;

type Issue = ZodError['issues'][number];

/** A short message a person can act on, for one validation problem. */
export function plainIssue(issue: Issue): string {
  if (!BUILT_IN_MESSAGE.test(issue.message)) return issue.message;
  const label = fieldLabel(issue.path);
  const i = issue as Issue & { origin?: string; minimum?: number | bigint; maximum?: number | bigint; format?: string };
  switch (issue.code) {
    case 'invalid_type':
      return /received (undefined|null)$/.test(issue.message) ? `${label} is required.` : `${label} is not valid.`;
    case 'too_small':
      if (i.origin === 'string') return Number(i.minimum) <= 1 ? `${label} is required.` : `${label} must be at least ${i.minimum} characters.`;
      if (i.origin === 'array' || i.origin === 'set') return `Choose at least ${i.minimum}.`;
      return `${label} must be at least ${i.minimum}.`;
    case 'too_big':
      if (i.origin === 'string') return `${label} is too long (${i.maximum} characters at most).`;
      if (i.origin === 'array' || i.origin === 'set') return `Choose at most ${i.maximum} at a time.`;
      return `${label} must be ${i.maximum} or less.`;
    case 'invalid_format':
      return i.format === 'email' ? 'Enter a valid email address.' : `${label} is not in the right format.`;
    case 'invalid_value':
      return `Choose a valid ${label.toLowerCase()}.`;
    case 'unrecognized_keys':
      return 'This form is out of date. Please reload the page and try again.';
    default:
      return `${label} is not valid.`;
  }
}

export function zodDetails(err: ZodError) {
  return err.issues.map((i) => ({ path: i.path.join('.'), message: plainIssue(i) }));
}

/** Plain messages for the web server's own refusals (bad JSON, a body too big, and so on). */
function plainHttpError(status: number): { error: string; message: string } {
  if (status === 401) return { error: 'UNAUTHORIZED', message: 'Please sign in.' };
  if (status === 403) return { error: 'FORBIDDEN', message: 'You do not have permission to do that.' };
  if (status === 404) return { error: 'NOT_FOUND', message: 'Not found.' };
  if (status === 405) return { error: 'NOT_ALLOWED', message: 'This action is not available.' };
  if (status === 413) return { error: 'TOO_LARGE', message: 'This is too large to upload. Please split it into smaller parts.' };
  if (status === 415) return { error: 'UNSUPPORTED', message: 'This kind of upload is not supported.' };
  if (status === 429) return { error: 'TOO_MANY_REQUESTS', message: 'Too many attempts. Please wait a few minutes and try again.' };
  return { error: 'BAD_REQUEST', message: 'This request could not be processed. Please reload the page and try again.' };
}

export function registerErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((err: FastifyError | AppError | ZodError | Error, request, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.statusCode).send({ error: err.code, message: err.message, details: err.details });
    }
    if (err instanceof ZodError) {
      const details = zodDetails(err);
      return reply.status(400).send({ error: 'VALIDATION', message: details[0]?.message ?? 'Please check the form and try again.', details });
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
      return reply.status(409).send({ error: 'CONFLICT', message: 'This change conflicts with existing records, so it was not saved. Please refresh and check.' });
    }
    if (code === PG.DEADLOCK_DETECTED || code === PG.SERIALIZATION_FAILURE) {
      request.log.warn({ err }, 'transaction lost a race after retries');
      return reply.status(409).send({ error: 'BUSY', message: 'Someone else changed this at the same moment. Please refresh and try again.' });
    }
    if (code === '22021' || code === '22P05') {
      // Text the database cannot store (a NUL byte or invalid encoding). A last line of defence behind parse().
      return reply.status(400).send({ error: 'VALIDATION', message: 'The text contains a character that cannot be saved. Please remove it and try again.' });
    }
    if (code === PG.QUERY_CANCELED) {
      request.log.warn({ err }, 'query ran past the statement time limit');
      return reply.status(503).header('Retry-After', '5').send({ error: 'TIMEOUT', message: 'The server took too long to answer. Please try again in a moment.' });
    }
    if (isDatabaseUnavailable(err)) {
      request.log.error({ err }, 'database unavailable');
      return reply.status(503).header('Retry-After', '5').send({ error: 'UNAVAILABLE', message: 'The service is temporarily unavailable. Please try again in a moment.' });
    }
    const status = (err as FastifyError).statusCode;
    if (status && status >= 400 && status < 500) {
      request.log.info({ err }, 'request refused');
      return reply.status(status).send(plainHttpError(status));
    }
    request.log.error({ err }, 'unhandled error');
    return reply.status(500).send({ error: 'INTERNAL', message: 'Something went wrong on the server. Please try again.' });
  });

  app.setNotFoundHandler((_request, reply) => {
    reply.status(404).send({ error: 'NOT_FOUND', message: 'Not found.' });
  });
}
