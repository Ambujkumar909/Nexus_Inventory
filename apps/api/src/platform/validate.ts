import type { z } from 'zod';

/** Parse a request body or params with a zod schema; a ZodError becomes a 400. */
export function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  return schema.parse(value ?? {});
}
