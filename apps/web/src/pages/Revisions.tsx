import { useMemo, useState } from 'react';
import { EDITABLE_ASSET_FIELDS, RevisionStatus, type EditableAssetField, type RevisionRow } from '@nexus/shared/browser';
import { revisions } from '../api/endpoints';
import { formatDateTime, formatDay } from '../lib/format';
import { useLiveVersion } from '../state/live';
import { useDebounced, useFilters, usePaged } from '../state/usePaged';
import { useConfirm } from '../ui/Confirm';
import { EmptyRow, FilterBar, FilterSelect, ListError, LoadingBar, PageHeader, Pagination, SearchBox, StatusBadge } from '../ui/bits';
import { tableWrap, theadClass } from '../ui/styles';
import { useRunner } from './useActions';

const PAGE_SIZE = 50;
const FIELD_LABEL: Record<EditableAssetField, string> = {
  brand: 'Brand',
  model: 'Model',
  category: 'Category',
  serial_number: 'Serial number',
  service_id: 'Service tag',
  specs: 'Specs',
  purchase_date: 'Purchase date',
};
const show = (field: EditableAssetField, v: unknown) => (v === null || v === undefined || v === '' ? '—' : field === 'purchase_date' ? formatDay(String(v)) : String(v));

/** Only the fields this edit changes, old value then new (issue H7). */
function Changes({ r }: { r: RevisionRow }) {
  const fields = EDITABLE_ASSET_FIELDS.filter((f) => f in r.new_values);
  if (fields.length === 0) return <span className="text-[10px] text-slate-300 font-bold">No changes</span>;
  return (
    <ul className="space-y-1">
      {fields.map((f) => (
        <li key={f} className="text-[10px] leading-snug">
          <span className="font-black uppercase tracking-widest text-slate-400 mr-1">{FIELD_LABEL[f]}:</span>
          <span className="line-through text-rose-500 break-all">{show(f, r.old_values[f])}</span>
          <span className="mx-1 text-slate-300">→</span>
          <span className="font-bold text-emerald-700 break-all">{show(f, r.new_values[f])}</span>
        </li>
      ))}
    </ul>
  );
}

export default function Revisions() {
  const version = useLiveVersion('asset_revisions', 'assets');
  const [view, setView] = useState<'pending' | 'history'>('pending');
  const { filters, set, page, setPage } = useFilters({ q: '', status: 'ALL' });
  const q = useDebounced(filters.q);
  const query = useMemo(() => ({ view, q, status: view === 'history' ? filters.status : '', page, pageSize: PAGE_SIZE }), [view, q, filters.status, page]);
  const { data, loading, error, reload } = usePaged(revisions.list, query, version);
  const confirm = useConfirm();
  const run = useRunner();
  const [busy, setBusy] = useState<string | null>(null);

  async function decide(r: RevisionRow, approve: boolean) {
    const label = r.asset ? `${r.asset.brand} ${r.asset.model} (${r.asset.service_id})` : 'this unit';
    const ok = approve
      ? await confirm({ title: 'Apply edit', message: `Apply ${r.proposed_by_name ?? 'this'}'s edit to ${label}?`, confirmLabel: 'Apply' })
      : await confirm({ title: 'Reject edit', danger: true, confirmLabel: 'Reject', message: `Reject the edit to ${label}?`, input: { label: 'Reason', required: true, multiline: true } });
    if (!ok) return;
    setBusy(r.id);
    try {
      await run(() => (approve ? revisions.approve(r.id) : revisions.reject(r.id, ok.text)), approve ? 'Edit applied.' : 'Edit rejected.');
      // A stale edit is marked "Out of date" on the server even when applying fails, so reload either way.
      reload();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader title="Revision Queue" subtitle="Edits proposed by admins, applied only after review" />
      <div className="flex gap-2" role="tablist" aria-label="Revision view">
        {(['pending', 'history'] as const).map((v) => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={view === v}
            onClick={() => {
              setView(v);
              setPage(1);
            }}
            className={`px-5 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest border ${view === v ? 'bg-[#2C2C2C] text-white border-[#2C2C2C]' : 'bg-white text-slate-500 border-[#EAE3D5]'}`}
          >
            {v === 'pending' ? 'Pending' : 'Reviewed'}
          </button>
        ))}
      </div>
      <FilterBar>
        <SearchBox label="Search edits" placeholder="Search unit, serial, tag or admin…" value={filters.q} onChange={(v) => set('q', v)} />
        {view === 'history' && (
          <FilterSelect
            label="Outcome"
            allLabel="All Outcomes"
            value={filters.status}
            onChange={(v) => set('status', v)}
            options={[
              { value: RevisionStatus.APPROVED, label: 'Applied' },
              { value: RevisionStatus.REJECTED, label: 'Rejected' },
              { value: RevisionStatus.STALE, label: 'Out of date' },
            ]}
          />
        )}
      </FilterBar>
      <LoadingBar show={loading} />
      {error && <ListError message={error} onRetry={reload} />}
      <div className={tableWrap}>
        <table className="w-full text-left mobile-stack-table">
          <thead className={theadClass}>
            <tr>
              <th className="px-6 py-4">Unit</th>
              <th className="px-6 py-4">Changes</th>
              <th className="px-6 py-4">Proposed</th>
              <th className="px-6 py-4 text-right">{view === 'pending' ? 'Decision' : 'Outcome'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EAE3D5]">
            {data && data.items.length === 0 ? (
              <EmptyRow colSpan={4} text={view === 'pending' ? 'No Edits Waiting' : 'No Reviewed Edits'} />
            ) : (
              data?.items.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50 align-top" data-testid="revision-row">
                  <td data-label="Unit" className="px-6 py-4">
                    {r.asset ? (
                      <>
                        <p className="text-xs font-bold text-slate-800">
                          {r.asset.brand} {r.asset.model}
                        </p>
                        <p className="text-[9px] font-mono text-slate-400">{r.asset.service_id}</p>
                      </>
                    ) : (
                      <span className="text-[10px] text-slate-300 font-bold">Unit removed</span>
                    )}
                  </td>
                  <td data-label="Changes" className="px-6 py-4 max-w-md">
                    <Changes r={r} />
                  </td>
                  <td data-label="Proposed" className="px-6 py-4 text-[10px] font-bold text-slate-500">
                    {r.proposed_by_name ?? 'Unknown'}
                    <br />
                    {formatDateTime(r.requested_at)}
                  </td>
                  <td data-label={view === 'pending' ? 'Decision' : 'Outcome'} className="px-6 py-4 text-left md:text-right">
                    {view === 'pending' ? (
                      <div className="flex md:justify-end gap-2">
                        <button type="button" disabled={busy === r.id} onClick={() => void decide(r, true)} className="px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-[9px] font-black uppercase tracking-widest hover:bg-emerald-700 disabled:opacity-40">
                          Apply
                        </button>
                        <button type="button" disabled={busy === r.id} onClick={() => void decide(r, false)} className="px-3 py-1.5 bg-white border border-rose-200 text-rose-600 rounded-lg text-[9px] font-black uppercase tracking-widest hover:bg-rose-50 disabled:opacity-40">
                          Reject
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <StatusBadge status={r.status} />
                        <p className="text-[10px] font-bold text-slate-400">
                          {r.reviewed_by_name ?? ''} {r.reviewed_at ? formatDateTime(r.reviewed_at) : ''}
                        </p>
                        {r.rejection_reason && <p className="text-[10px] text-rose-600 break-words">{r.rejection_reason}</p>}
                      </div>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {data && <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} capped={data.capped} onPage={setPage} />}
    </div>
  );
}
