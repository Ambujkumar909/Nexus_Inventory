import type { ZodTypeAny, z } from 'zod';

/** Parse a request body or params with a zod schema; a ZodError becomes a 400. */
export function parse<S extends ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  return schema.parse(value ?? {});
}
