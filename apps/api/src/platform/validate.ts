import type { z } from 'zod';
import { badRequest } from './errors';

/**
 * PostgreSQL text cannot hold a NUL character, so a value containing one would
 * fail inside the database as a 500. Refuse it up front, anywhere in the input.
 */
function hasNul(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return value.includes('\u0000');
  if (depth > 20 || value === null || typeof value !== 'object') return false;
  for (const v of Object.values(value as Record<string, unknown>)) if (hasNul(v, depth + 1)) return true;
  return false;
}

/** Parse a request body, query or params with a zod schema; a ZodError becomes a 400. */
export function parse<S extends z.ZodType>(schema: S, value: unknown, options: { allowNul?: boolean } = {}): z.output<S> {
  if (!options.allowNul && hasNul(value)) throw badRequest('The text contains a character that cannot be saved. Please remove it and try again.');
  return schema.parse(value ?? {});
}
