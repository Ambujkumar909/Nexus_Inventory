import type { ReactNode } from 'react';
import { AssetStatus, RequestStatus, RevisionStatus } from '@nexus/shared/browser';
import { pageGroup } from '../lib/format';
import { Icons, type Icon } from './icons';
import { selectClass } from './styles';

const BADGE: Record<string, string> = {
  [RequestStatus.PENDING]: 'bg-amber-50 text-amber-700 border-amber-200',
  [RequestStatus.APPROVED]: 'bg-blue-50 text-blue-700 border-blue-200',
  [RequestStatus.ASSIGNED]: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  [AssetStatus.AVAILABLE]: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  [RequestStatus.REJECTED]: 'bg-rose-50 text-rose-700 border-rose-200',
  [AssetStatus.SCRAP]: 'bg-rose-50 text-rose-700 border-rose-200',
  [RequestStatus.RETURNED]: 'bg-slate-50 text-slate-700 border-slate-200',
  [AssetStatus.MAINTENANCE]: 'bg-amber-50 text-amber-700 border-amber-200',
  [RevisionStatus.STALE]: 'bg-slate-100 text-slate-600 border-slate-300',
  [RequestStatus.CANCELLED]: 'bg-slate-50 text-slate-500 border-slate-200',
  OPEN: 'bg-amber-50 text-amber-700 border-amber-200',
  COMPLETED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
};
const LABEL: Record<string, string> = { [AssetStatus.MAINTENANCE]: 'In repair', [RevisionStatus.STALE]: 'Out of date' };

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-semibold border uppercase tracking-wider whitespace-nowrap ${BADGE[status] ?? 'bg-slate-100 text-slate-600 border-slate-300'}`}>
      {LABEL[status] ?? status}
    </span>
  );
}

export function MetricCard({ title, value, icon: I, tone = 'default', hint }: { title: string; value: number | string; icon: Icon; tone?: 'default' | 'rose' | 'amber'; hint?: string }) {
  const tones = {
    default: { box: 'bg-white border-[#EAE3D5]', icon: 'bg-[#F9F6F0] text-[#2C2C2C]', title: 'text-slate-500', value: 'text-slate-900' },
    rose: { box: 'bg-rose-50 border-rose-100', icon: 'bg-white text-rose-500', title: 'text-rose-400', value: 'text-rose-900' },
    amber: { box: 'bg-amber-50 border-amber-100', icon: 'bg-white text-amber-500', title: 'text-amber-600', value: 'text-amber-900' },
  }[tone];
  return (
    <div className={`p-4 md:p-6 rounded-2xl border shadow-sm flex flex-col justify-between hover:shadow-md transition-shadow min-h-[144px] md:min-h-0 ${tones.box}`} data-testid={`metric-${title}`}>
      <div className="flex justify-between items-start mb-4">
        <div className={`p-2.5 md:p-3 rounded-xl shadow-sm ${tones.icon}`}>
          <I className="w-5 h-5 md:w-6 md:h-6" />
        </div>
        {hint && <span className="text-[10px] md:text-xs font-medium px-2 py-1 rounded-full bg-emerald-50 text-emerald-600">{hint}</span>}
      </div>
      <div>
        <p className={`text-[10px] font-black uppercase tracking-widest mb-1 ${tones.title}`}>{title}</p>
        <p className={`text-2xl md:text-3xl font-black leading-none ${tones.value}`} data-testid="metric-value">
          {value}
        </p>
      </div>
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-4">
      <div>
        <h2 className="text-3xl md:text-4xl font-black text-slate-900 tracking-tight">{title}</h2>
        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-2">{subtitle}</p>
      </div>
      {actions && <div className="flex flex-wrap gap-3">{actions}</div>}
    </header>
  );
}

export function SearchBox({ value, onChange, placeholder, label }: { value: string; onChange: (v: string) => void; placeholder: string; label: string }) {
  return (
    <div className="relative flex-1 w-full min-w-[220px]">
      <div className="absolute left-6 top-1/2 -translate-y-1/2 text-slate-400">
        <Icons.Search className="w-5 h-5" />
      </div>
      <input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        className="w-full pl-14 pr-6 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-slate-200 transition-all placeholder:text-slate-400"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={120}
      />
    </div>
  );
}

export function FilterSelect({ label, value, onChange, options, allLabel }: { label: string; value: string; onChange: (v: string) => void; options: (string | { value: string; label: string })[]; allLabel: string }) {
  return (
    <select aria-label={label} className={selectClass} value={value} onChange={(e) => onChange(e.target.value)}>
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
  return (
    <div className={`flex items-center gap-2 px-4 py-2 bg-slate-50 border rounded-2xl ${invalid ? 'border-rose-300' : 'border-slate-200'}`}>
      <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest whitespace-nowrap">{label}</span>
      <input type="date" aria-label={`${label} from`} className="bg-transparent text-xs font-bold text-slate-600 focus:outline-none" value={from} max={to || undefined} onChange={(e) => onFrom(e.target.value)} />
      <span className="text-slate-300">–</span>
      <input type="date" aria-label={`${label} to`} className="bg-transparent text-xs font-bold text-slate-600 focus:outline-none" value={to} min={from || undefined} onChange={(e) => onTo(e.target.value)} />
    </div>
  );
}

export function FilterBar({ children }: { children: ReactNode }) {
  return <div className="bg-white p-4 md:p-6 rounded-[32px] border border-[#EAE3D5] shadow-sm flex flex-wrap gap-3 items-center">{children}</div>;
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
  const btn = 'min-w-9 h-9 px-3 rounded-xl text-xs font-black transition-colors disabled:opacity-40';
  return (
    <nav className="flex flex-col sm:flex-row items-center justify-between gap-3 px-2" aria-label="Pages">
      <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest" data-testid="page-summary">
        {first}–{last} of {total.toLocaleString('en-IN')}
        {capped ? '+ (narrow the filters to see the rest)' : ''}
      </p>
      <div className="flex items-center gap-1 flex-wrap">
        <button type="button" className={`${btn} bg-white border border-[#EAE3D5] text-slate-600`} disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Prev
        </button>
        {pageGroup(page, pages).map((p, i) =>
          p === null ? (
            <span key={`gap-${i}`} className="px-1 text-slate-300">
              …
            </span>
          ) : (
            <button
              type="button"
              key={p}
              aria-current={p === page ? 'page' : undefined}
              className={`${btn} ${p === page ? 'bg-[#2C2C2C] text-white' : 'bg-white border border-[#EAE3D5] text-slate-600 hover:bg-slate-50'}`}
              onClick={() => onPage(p)}
            >
              {p}
            </button>
          ),
        )}
        <button type="button" className={`${btn} bg-white border border-[#EAE3D5] text-slate-600`} disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Next
        </button>
      </div>
    </nav>
  );
}

export function EmptyRow({ colSpan, text }: { colSpan: number; text: string }) {
  return (
    <tr>
      <td colSpan={colSpan} className="p-12 text-center text-slate-300 font-bold uppercase text-[10px] tracking-[0.4em]">
        {text}
      </td>
    </tr>
  );
}

export function ListError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="bg-rose-50 border border-rose-200 rounded-2xl p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3" role="alert">
      <p className="text-sm font-bold text-rose-700">{message}</p>
      <button type="button" onClick={onRetry} className="px-4 py-2 bg-white border border-rose-200 rounded-xl text-[10px] font-black uppercase tracking-widest text-rose-700">
        Try again
      </button>
    </div>
  );
}

export function LoadingBar({ show }: { show: boolean }) {
  return <div className={`h-1 rounded-full overflow-hidden transition-opacity ${show ? 'opacity-100' : 'opacity-0'}`} aria-hidden={!show}><div className="h-full w-1/3 bg-[#2C2C2C] animate-pulse rounded-full" /></div>;
}

export function AssetLabel({ asset }: { asset: { category: string; brand: string; model: string; service_id: string } | null }) {
  if (!asset) return <span className="text-[9px] text-slate-300 font-bold uppercase tracking-widest">No unit</span>;
  return (
    <div className="leading-tight">
      <span className="bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded text-[8px] font-black uppercase mr-1">{asset.category}</span>
      <span className="text-[10px] font-bold text-slate-800">
        {asset.brand} {asset.model}
      </span>
      <p className="text-[9px] font-bold text-slate-400 uppercase mt-0.5">{asset.service_id}</p>
    </div>
  );
}
