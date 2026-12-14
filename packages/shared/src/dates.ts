/** Today's date as YYYY-MM-DD in the local time zone of whoever runs this code. */
export function localToday(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Today's date (YYYY-MM-DD) in an IANA time zone, such as the browser's. */
export function todayInZone(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** True when y-m-d is a real calendar date. */
export function isRealDate(y: number, m: number, d: number): boolean {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const pad = (n: number) => String(n).padStart(2, '0');

export type DateParseResult = { ok: true; value: string } | { ok: false; reason: string };

/**
 * Accepts DD-MM-YYYY, DD/MM/YYYY, DD.MM.YYYY, YYYY-MM-DD and YYYY/MM/DD.
 * Returns an ISO date (YYYY-MM-DD) or a reason the value was refused.
 */
export function parseFlexibleDate(raw: string): DateParseResult {
  const value = (raw ?? '').trim();
  if (!value) return { ok: false, reason: 'Date is empty' };

  let y: number, m: number, d: number;
  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(value);
  if (match) {
    y = Number(match[1]);
    m = Number(match[2]);
    d = Number(match[3]);
  } else {
    match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(value);
    if (!match) {
      return { ok: false, reason: `Unrecognised date '${value}' (use DD-MM-YYYY or YYYY-MM-DD)` };
    }
    d = Number(match[1]);
    m = Number(match[2]);
    y = Number(match[3]);
  }

  if (!isRealDate(y, m, d)) return { ok: false, reason: `'${value}' is not a real date` };
  return { ok: true, value: `${y}-${pad(m)}-${pad(d)}` };
}

/** True when an ISO date string is a real date in YYYY-MM-DD form. */
export function isIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return !!match && isRealDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

/**
 * A loan's due date means "by the end of that day" in local time.
 * Returns the moment it becomes overdue.
 */
export function endOfLocalDay(isoDate: string): Date {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 999);
}

/** Hours until a loan is overdue (negative when it already is). */
export function hoursUntilDue(isoDate: string, now: Date = new Date()): number {
  return (endOfLocalDay(isoDate).getTime() - now.getTime()) / 3_600_000;
}
