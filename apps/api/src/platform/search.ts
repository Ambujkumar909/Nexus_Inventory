import { sql, type RawBuilder } from 'kysely';

// Lower-casing for lookups happens in Postgres, never in JavaScript. The two follow
// different Unicode tables, so a letter that JavaScript lower-cases and Postgres
// keeps (from a newer script, say) would make a unit impossible to find by its own text.

/** Escapes LIKE wildcards so a search for "50%" finds that text, not everything. */
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** A LIKE pattern for "contains this text", lower-cased the way the indexed columns are. */
export function likeContains(text: string): RawBuilder<string> {
  return sql<string>`lower(${`%${escapeLike(text)}%`})`;
}

/** A spec filter value as the generated spec_tokens column stores it. */
export function specToken(text: string): RawBuilder<string> {
  return sql<string>`lower(regexp_replace(${text}, '\\s+', '', 'g'))`;
}

/** A LIKE pattern for "a spec item contains this text", normalised like spec_tokens. */
export function specContains(text: string): RawBuilder<string> {
  return sql<string>`lower(regexp_replace(${`%${escapeLike(text)}%`}, '\\s+', '', 'g'))`;
}

/** The value lower-cased by Postgres, to compare with a lower(column) index. */
export function lowered(text: string): RawBuilder<string> {
  return sql<string>`lower(${text})`;
}

/** The first day after an inclusive YYYY-MM-DD "to" date, for half-open ranges. */
export function dayAfter(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
