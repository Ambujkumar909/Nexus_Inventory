import { useMemo, useState } from 'react';
import { AUDIT_ACTIONS, AUDIT_ENTITIES, AUDIT_ENTITY_LABELS, describeAuditEvent, EmailStatus, type AuditEventDto } from '@nexus/shared/browser';
import { audit, emails } from '../api/endpoints';
import { formatDateTime } from '../lib/format';
import { useDebounced, useFilters, usePaged } from '../state/usePaged';
import { DateRange, EmptyRow, FilterBar, FilterSelect, ListError, LoadingBar, PageHeader, Pagination, SearchBox } from '../ui/bits';
import { tableWrap, theadClass } from '../ui/styles';
import { useRunner } from './useActions';

const PAGE_SIZE = 50;
const EMAIL_TONE: Record<string, string> = {
  QUEUED: 'bg-amber-50 text-amber-700 border-amber-200',
  SENDING: 'bg-blue-50 text-blue-700 border-blue-200',
  SENT: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  FAILED: 'bg-rose-50 text-rose-700 border-rose-200',
};
const ACTOR_LABELS: Record<string, string> = { user: 'Admin', employee: 'Employee', public: 'Request form', system: 'System' };

/** The changed fields of an update, as "field: old → new", for the expanded row. */
function Changes({ e }: { e: AuditEventDto }) {
  const hidden = new Set(['id', 'password_hash', 'created_at', 'updated_at']);
  const keys = Object.keys(e.after ?? e.before ?? {}).filter((k) => !hidden.has(k) && (!k.endsWith('_id') || k === 'employee_id' || k === 'service_id'));
  if (keys.length === 0) return null;
  const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  return (
    <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[10px]">
      {keys.slice(0, 12).map((k) => (
        <div key={k} className="contents">
          <dt className="font-black uppercase tracking-widest text-slate-400">{k.replace(/_/g, ' ')}</dt>
          <dd className="font-bold text-slate-600 break-all">
            {e.action === 'update' ? `${show(e.before?.[k])} → ${show(e.after?.[k])}` : show((e.after ?? e.before)?.[k])}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function AuditLog() {
  const { filters, set, page, setPage } = useFilters({ entity: 'ALL', action: 'ALL', actorType: 'ALL', actor: '', from: '', to: '' });
  const actor = useDebounced(filters.actor);
  const badRange = Boolean(filters.from && filters.to && filters.from > filters.to);
  const query = useMemo(
    () => ({ entity: filters.entity, action: filters.action, actorType: filters.actorType, actor, from: badRange ? '' : filters.from, to: badRange ? '' : filters.to, page, pageSize: PAGE_SIZE }),
    [filters.entity, filters.action, filters.actorType, actor, filters.from, filters.to, badRange, page],
  );
  const { data, loading, error, reload } = usePaged(audit.list, query);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <>
      <FilterBar>
        <SearchBox label="Search by who made the change" placeholder="Who made the change…" value={filters.actor} onChange={(v) => set('actor', v)} />
        <FilterSelect label="What changed" allLabel="Everything" value={filters.entity} onChange={(v) => set('entity', v)} options={AUDIT_ENTITIES.map((e) => ({ value: e, label: AUDIT_ENTITY_LABELS[e] }))} />
        <FilterSelect label="Kind of change" allLabel="Any change" value={filters.action} onChange={(v) => set('action', v)} options={AUDIT_ACTIONS.map((a) => ({ value: a, label: a[0]!.toUpperCase() + a.slice(1) }))} />
        <FilterSelect label="Made by" allLabel="Anyone" value={filters.actorType} onChange={(v) => set('actorType', v)} options={Object.entries(ACTOR_LABELS).map(([value, label]) => ({ value, label }))} />
        <DateRange label="When" from={filters.from} to={filters.to} onFrom={(v) => set('from', v)} onTo={(v) => set('to', v)} />
      </FilterBar>
      <LoadingBar show={loading} />
      {error && <ListError message={error} onRetry={reload} />}
      <div className={tableWrap}>
        <table className="w-full text-left mobile-stack-table">
          <thead className={theadClass}>
            <tr>
              <th className="px-6 py-4">When</th>
              <th className="px-6 py-4">Who</th>
              <th className="px-6 py-4">What happened</th>
              <th className="px-6 py-4">Record</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EAE3D5]">
            {data && data.items.length === 0 ? (
              <EmptyRow colSpan={4} text="Nothing recorded for these filters" />
            ) : (
              data?.items.map((e) => (
                <tr key={e.id} className="hover:bg-slate-50 align-top cursor-pointer" data-testid="audit-row" onClick={() => setOpen(open === e.id ? null : e.id)}>
                  <td data-label="When" className="px-6 py-4 text-[10px] font-bold text-slate-500 whitespace-nowrap">{formatDateTime(e.at)}</td>
                  <td data-label="Who" className="px-6 py-4">
                    <p className="text-xs font-bold text-slate-800">{e.actor_name ?? ACTOR_LABELS[e.actor_type]}</p>
                    <p className="text-[9px] font-bold text-slate-400">
                      {ACTOR_LABELS[e.actor_type]}
                      {e.ip ? ` · ${e.ip}` : ''}
                    </p>
                  </td>
                  <td data-label="What happened" className="px-6 py-4">
                    <p className="text-xs font-bold text-slate-700">{describeAuditEvent(e)}</p>
                    {open === e.id && <Changes e={e} />}
                  </td>
                  <td data-label="Record" className="px-6 py-4">
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{AUDIT_ENTITY_LABELS[e.entity_type as keyof typeof AUDIT_ENTITY_LABELS] ?? e.entity_type}</p>
                    {e.record_label && <p className="text-[10px] font-semibold text-slate-600 break-all">{e.record_label}</p>}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {data && <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} capped={data.capped} onPage={setPage} />}
    </>
  );
}

function EmailOutbox() {
  const { filters, set, page, setPage } = useFilters({ status: 'ALL' });
  const query = useMemo(() => ({ status: filters.status, page, pageSize: PAGE_SIZE }), [filters.status, page]);
  const { data, loading, error, reload } = usePaged(emails.list, query);
  const run = useRunner();
  const [busy, setBusy] = useState<string | null>(null);

  return (
    <>
      <FilterBar>
        <FilterSelect label="Email status" allLabel="All emails" value={filters.status} onChange={(v) => set('status', v)} options={Object.values(EmailStatus).map((s) => ({ value: s, label: s[0] + s.slice(1).toLowerCase() }))} />
        <p className="text-[10px] font-bold text-slate-400">Sign-in and password emails are not kept after sending, so they can't be sent again.</p>
      </FilterBar>
      <LoadingBar show={loading} />
      {error && <ListError message={error} onRetry={reload} />}
      <div className={tableWrap}>
        <table className="w-full text-left mobile-stack-table">
          <thead className={theadClass}>
            <tr>
              <th className="px-6 py-4">Queued</th>
              <th className="px-6 py-4">To</th>
              <th className="px-6 py-4">Subject</th>
              <th className="px-6 py-4">Status</th>
              <th className="px-6 py-4 text-right">Control</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EAE3D5]">
            {data && data.items.length === 0 ? (
              <EmptyRow colSpan={5} text="No emails" />
            ) : (
              data?.items.map((m) => (
                <tr key={m.id} className="hover:bg-slate-50" data-testid="email-row">
                  <td data-label="Queued" className="px-6 py-4 text-[10px] font-bold text-slate-500">{formatDateTime(m.created_at)}</td>
                  <td data-label="To" className="px-6 py-4 text-[10px] font-bold text-slate-600 break-all">{m.to_address}</td>
                  <td data-label="Subject" className="px-6 py-4">
                    <p className="text-xs font-bold text-slate-700">{m.subject}</p>
                    {m.last_error && <p className="text-[10px] font-bold text-rose-600 mt-1">{m.last_error}</p>}
                  </td>
                  <td data-label="Status" className="px-6 py-4">
                    <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-semibold border uppercase tracking-wider ${EMAIL_TONE[m.status]}`}>{m.status}</span>
                    {m.attempts > 0 && <p className="text-[9px] font-bold text-slate-400 mt-1">{`${m.attempts} tr${m.attempts === 1 ? 'y' : 'ies'}`}</p>}
                  </td>
                  <td data-label="Control" className="px-6 py-4 text-left md:text-right">
                    {m.status === 'FAILED' && m.kind.startsWith('request') && (
                      <button
                        type="button"
                        disabled={busy === m.id}
                        onClick={async () => {
                          setBusy(m.id);
                          try {
                            if (await run(() => emails.retry(m.id), 'Queued to send again.')) reload();
                          } finally {
                            setBusy(null);
                          }
                        }}
                        className="px-3 py-1.5 bg-white border border-[#EAE3D5] rounded-lg text-[9px] font-black uppercase tracking-widest text-slate-700 disabled:opacity-40"
                      >
                        Send again
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {data && <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} capped={data.capped} onPage={setPage} />}
    </>
  );
}

/** Root's view of everything that changed, and of the email the app sends. */
export default function Activity() {
  const [view, setView] = useState<'log' | 'emails'>('log');
  const tab = (v: typeof view, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={view === v}
      onClick={() => setView(v)}
      className={`px-5 py-3 rounded-2xl text-xs font-black uppercase tracking-widest ${view === v ? 'bg-[#2C2C2C] text-white' : 'bg-white border border-[#EAE3D5] text-slate-600'}`}
    >
      {label}
    </button>
  );
  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader title="Audit Log" subtitle="Every change, who made it and when" actions={<div role="tablist" className="flex gap-2">{tab('log', 'Changes')}{tab('emails', 'Emails')}</div>} />
      {view === 'log' ? <AuditLog /> : <EmailOutbox />}
    </div>
  );
}
