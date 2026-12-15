import { hoursUntilDue } from '@nexus/shared/browser';

/** "14 Dec 2026" for a YYYY-MM-DD date, read as a calendar day (no time zone shift). */
export function formatDay(isoDate: string | null | undefined): string {
  if (!isoDate) return '—';
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return '—';
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "14 Dec 2026, 5:30 pm" for a timestamp, in the user's time zone. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** The user's calendar day of a timestamp, as YYYY-MM-DD. */
export function localDayOf(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export interface DueState {
  hoursLeft: number;
  overdue: boolean;
  label: string;
}

/** A loan is due at the end of its return day, in the user's time zone (issue L2). */
export function dueState(returnDate: string, now: Date = new Date()): DueState {
  const hoursLeft = hoursUntilDue(returnDate, now);
  if (hoursLeft < 0) {
    const days = Math.floor(-hoursLeft / 24);
    return { hoursLeft, overdue: true, label: days >= 1 ? `Overdue by ${days} day${days === 1 ? '' : 's'}` : 'Overdue' };
  }
  if (hoursLeft < 24) return { hoursLeft, overdue: false, label: 'Due today' };
  const days = Math.ceil(hoursLeft / 24) - 1;
  return { hoursLeft, overdue: false, label: days <= 1 ? 'Due tomorrow' : `Due in ${days} days` };
}

/** Border colour by how long ago a unit was bought, as the old registry showed it. */
export function ageTone(purchaseDate: string | null, now: Date = new Date()): string {
  if (!purchaseDate) return 'border-slate-300';
  const [y, m, d] = purchaseDate.split('-').map(Number);
  const days = (now.getTime() - new Date(y, m - 1, d).getTime()) / 86_400_000;
  if (days < 90) return 'border-rose-400';
  if (days < 365) return 'border-amber-400';
  if (days < 730) return 'border-emerald-400';
  if (days < 1095) return 'border-blue-400';
  if (days < 1460) return 'border-purple-400';
  return 'border-slate-400';
}

/** Page numbers to show, with null where a gap goes: 1 … 4 5 6 … 20. */
export function pageGroup(current: number, total: number): (number | null)[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = new Set([1, total, current - 1, current, current + 1]);
  if (current <= 3) [2, 3, 4].forEach((p) => pages.add(p));
  if (current >= total - 2) [total - 3, total - 2, total - 1].forEach((p) => pages.add(p));
  const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const out: (number | null)[] = [];
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1] > 1) out.push(null);
    out.push(p);
  });
  return out;
}

/** "PERMANENT" → "Permanent", for request types shown to people. */
export function typeLabel(type: string | null | undefined): string {
  return type ? type.charAt(0) + type.slice(1).toLowerCase() : '';
}
