import type { ReactNode } from 'react';
import { AssetStatus, RequestStatus, RevisionStatus } from '@nexus/shared/browser';
import { pageGroup } from '../lib/format';
import { Icons, type Icon } from './icons';
import { selectClass } from './styles';

// Status reads by colour and by word: a dot in the state colour, the label in text that passes AA on its tint.
const OK = 'bg-emerald-50 text-emerald-700 border-emerald-200 [--dot:rgb(var(--ok-mid))]';
const WARN = 'bg-amber-50 text-amber-700 border-amber-200 [--dot:rgb(var(--warn-mid))]';
const BAD = 'bg-rose-50 text-rose-700 border-rose-200 [--dot:rgb(var(--danger-mid))]';
const INFO = 'bg-blue-50 text-blue-700 border-blue-200 [--dot:rgb(var(--info-mid))]';
const NEUTRAL = 'bg-subtle text-ink-2 border-line [--dot:rgb(var(--ink-3))]';
const BADGE: Record<string, string> = {
  [RequestStatus.PENDING]: WARN,
  [RequestStatus.APPROVED]: INFO,
  [RequestStatus.ASSIGNED]: OK,
  [AssetStatus.AVAILABLE]: OK,
  [RequestStatus.REJECTED]: BAD,
  [AssetStatus.SCRAP]: BAD,
  [RequestStatus.RETURNED]: NEUTRAL,
  [AssetStatus.MAINTENANCE]: WARN,
  [RevisionStatus.STALE]: NEUTRAL,
  [RequestStatus.CANCELLED]: NEUTRAL,
  OPEN: WARN,
  COMPLETED: OK,
};
const LABEL: Record<string, string> = { [AssetStatus.MAINTENANCE]: 'In repair', [AssetStatus.SCRAP]: 'Scrapped', [RevisionStatus.STALE]: 'Out of date' };

function statusLabel(status: string): string {
  return LABEL[status] ?? status.charAt(0) + status.slice(1).toLowerCase();
}

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 h-6 pl-2 pr-2.5 rounded-full text-xs font-medium border whitespace-nowrap ${BADGE[status] ?? NEUTRAL}`}>
      <span className="w-1.5 h-1.5 rounded-full bg-[var(--dot)]" aria-hidden="true" />
      {statusLabel(status)}
    </span>
  );
}

export function MetricCard({ title, value, icon: I, tone = 'default', hint }: { title: string; value: number | string; icon: Icon; tone?: 'default' | 'rose' | 'amber'; hint?: string }) {
  const tones = {
    default: { value: 'text-ink', icon: 'text-ink-3', edge: 'before:bg-transparent' },
    rose: { value: 'text-rose-600', icon: 'text-rose-500', edge: 'before:bg-rose-500' },
    amber: { value: 'text-amber-600', icon: 'text-amber-500', edge: 'before:bg-amber-500' },
  }[tone];
  return (
    <div
      className={`relative overflow-hidden p-4 sm:p-5 rounded-2xl border border-line bg-surface shadow-sm flex flex-col gap-3 before:absolute before:inset-x-0 before:top-0 before:h-0.5 ${tones.edge}`}
      data-testid={`metric-${title}`}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-ink-2 truncate">{title}</p>
        <I className={`w-4 h-4 shrink-0 ${tones.icon}`} />
      </div>
      <div className="flex items-end justify-between gap-2">
        <p className={`text-[28px] leading-8 font-semibold tabular-nums tracking-tight ${tones.value}`} data-testid="metric-value">
          {value}
        </p>
        {hint && <span className="text-xs font-medium text-emerald-600">{hint}</span>}
      </div>
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between mb-2">
      <div className="min-w-0">
        <h1 className="text-2xl sm:text-[28px] sm:leading-9 font-semibold text-ink">{title}</h1>
        {subtitle && <p className="text-sm text-ink-3 mt-1">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">{actions}</div>}
    </header>
  );
}

export function SearchBox({ value, onChange, placeholder, label }: { value: string; onChange: (v: string) => void; placeholder: string; label: string }) {
  return (
    <div className="relative w-full sm:flex-1 sm:min-w-[240px]">
      <Icons.Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-3" />
      <input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        className="w-full min-h-11 sm:min-h-10 pl-9 pr-3 py-2 rounded-lg border border-line bg-surface text-sm text-ink placeholder:text-ink-3 outline-none transition-colors duration-150 hover:border-line-strong focus:border-accent focus:ring-2 focus:ring-accent/20"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={120}
      />
    </div>
  );
}

export function FilterSelect({ label, value, onChange, options, allLabel }: { label: string; value: string; onChange: (v: string) => void; options: (string | { value: string; label: string })[]; allLabel: string }) {
  return (
    <select aria-label={label} className={`${selectClass} w-full sm:w-auto`} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="ALL">{allLabel}</option>
      {options.map((o) => {
        const v = typeof o === 'string' ? o : o.value;
        const l = typeof o === 'string' ? o : o.label;
        return (
          <option key={v} value={v}>
            {l}
          </option>
        );
      })}
    </select>
  );
}

export function DateRange({ label, from, to, onFrom, onTo }: { label: string; from: string; to: string; onFrom: (v: string) => void; onTo: (v: string) => void }) {
  const invalid = Boolean(from && to && from > to);
  const date = 'min-w-0 flex-1 bg-transparent text-sm text-ink outline-none';
  return (
    <div
      className={`flex w-full sm:w-auto flex-wrap items-center gap-x-2 gap-y-1 min-h-11 sm:min-h-10 px-3 py-1.5 rounded-lg border bg-surface ${invalid ? 'border-rose-300' : 'border-line'}`}
    >
      <span className="text-sm text-ink-3 whitespace-nowrap">{label}</span>
      <div className="flex flex-1 items-center gap-2 min-w-[220px]">
        <input type="date" aria-label={`${label} from`} className={date} value={from} max={to || undefined} onChange={(e) => onFrom(e.target.value)} />
        <span className="text-ink-3" aria-hidden="true">
          to
        </span>
        <input type="date" aria-label={`${label} to`} className={date} value={to} min={from || undefined} onChange={(e) => onTo(e.target.value)} />
      </div>
    </div>
  );
}

export function FilterBar({ children }: { children: ReactNode }) {
  // Phones: two filters per row, search and date ranges across the full width.
  return (
    <div className="bg-surface p-3 sm:p-4 rounded-2xl border border-line shadow-sm grid grid-cols-2 gap-2 [&>*]:min-w-0 [&>div]:col-span-2 [&>label]:col-span-2 sm:flex sm:flex-wrap sm:items-center">
      {children}
    </div>
  );
}

export function Pagination({
  page,
  pageSize,
  total,
  capped = false,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  /** More rows match than the server counts: total is a floor. */
  capped?: boolean;
  onPage: (p: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total === 0) return null;
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  const btn = 'min-w-9 h-9 px-2.5 rounded-lg text-sm font-medium tabular-nums transition-colors duration-150 disabled:opacity-40 disabled:cursor-not-allowed';
  const idle = 'border border-line bg-surface text-ink-2 hover:bg-subtle';
  return (
    <nav className="flex flex-col sm:flex-row items-center justify-between gap-3" aria-label="Pages">
      <p className="text-sm text-ink-3 tabular-nums" data-testid="page-summary">
        {first}–{last} of {total.toLocaleString('en-IN')}
        {capped ? '+ (narrow the filters to see the rest)' : ''}
      </p>
      <div className="flex items-center gap-1 flex-wrap justify-center">
        <button type="button" className={`${btn} ${idle}`} disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Prev
        </button>
        {pageGroup(page, pages).map((p, i) =>
          p === null ? (
            <span key={`gap-${i}`} className="px-1 text-ink-3">
              …
            </span>
          ) : (
            <button
              type="button"
              key={p}
              aria-current={p === page ? 'page' : undefined}
              className={`${btn} ${p === page ? 'bg-accent-fill text-white' : idle}`}
              onClick={() => onPage(p)}
            >
              {p}
            </button>
          ),
        )}
        <button type="button" className={`${btn} ${idle}`} disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Next
        </button>
      </div>
    </nav>
  );
}

export function EmptyRow({ colSpan, text }: { colSpan: number; text: string }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-6 py-12 text-center text-sm text-ink-3">
        {text}
      </td>
    </tr>
  );
}

export function ListError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3" role="alert">
      <p className="text-sm font-medium text-rose-700">{message}</p>
      <button type="button" onClick={onRetry} className="min-h-9 px-3 bg-surface border border-rose-200 rounded-lg text-sm font-medium text-rose-700 hover:bg-rose-50">
        Try again
      </button>
    </div>
  );
}

export function LoadingBar({ show }: { show: boolean }) {
  return (
    <div className={`h-0.5 rounded-full overflow-hidden bg-line transition-opacity duration-150 ${show ? 'opacity-100' : 'opacity-0'}`} aria-hidden={!show}>
      <div className="h-full w-1/3 bg-accent rounded-full animate-[loading_1.1s_ease-in-out_infinite]" />
    </div>
  );
}

export function AssetLabel({ asset }: { asset: { category: string; brand: string; model: string; service_id: string } | null }) {
  if (!asset) return <span className="text-sm text-ink-3">No device</span>;
  return (
    <div className="leading-tight min-w-0">
      <p className="text-sm font-medium text-ink truncate">
        {asset.brand} {asset.model}
      </p>
      <p className="mt-1 flex items-center gap-1.5 text-xs text-ink-3">
        <span>{asset.category}</span>
        <span className="tag">{asset.service_id}</span>
      </p>
    </div>
  );
}
