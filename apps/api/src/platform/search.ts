/** Escapes LIKE wildcards so a search for "50%" finds that text, not everything. */
export function likeContains(text: string): string {
  return `%${text.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** A spec filter value as the generated spec_tokens column stores it. */
export function specToken(text: string): string {
  return text.toLowerCase().replace(/\s+/g, '');
}

/** The first day after an inclusive YYYY-MM-DD "to" date, for half-open ranges. */
export function dayAfter(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
