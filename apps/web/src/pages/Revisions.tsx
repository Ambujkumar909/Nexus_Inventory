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
  service_id: 'Asset tag',
  specs: 'Specs',
  purchase_date: 'Purchase date',
};
const show = (field: EditableAssetField, v: unknown) => (v === null || v === undefined || v === '' ? '—' : field === 'purchase_date' ? formatDay(String(v)) : String(v));

/** Only the fields this edit changes, old value then new (issue H7). */
function Changes({ r }: { r: RevisionRow }) {
  const fields = EDITABLE_ASSET_FIELDS.filter((f) => f in r.new_values);
  if (fields.length === 0) return <span className="text-xs text-ink-3 font-medium">No changes</span>;
  return (
    <ul className="space-y-1">
      {fields.map((f) => (
        <li key={f} className="text-xs leading-snug">
          <span className="font-semibold text-ink-3 mr-1">{FIELD_LABEL[f]}:</span>
          <span className="line-through text-rose-500 break-all">{show(f, r.old_values[f])}</span>
          <span className="mx-1 text-ink-3">→</span>
          <span className="font-medium text-emerald-700 break-all">{show(f, r.new_values[f])}</span>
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
    const label = r.asset ? `${r.asset.brand} ${r.asset.model} (${r.asset.service_id})` : 'this device';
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
      <PageHeader title="Edit approvals" />
      <div className="flex gap-2" role="tablist" aria-label="Edit approvals view">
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
            className={`px-5 py-2.5 rounded-xl text-xs font-medium border ${view === v ? 'bg-accent-fill text-white border-accent' : 'bg-surface text-ink-3 border-line'}`}
          >
            {v === 'pending' ? 'Pending' : 'Reviewed'}
          </button>
        ))}
      </div>
      <FilterBar>
        <SearchBox label="Search edits" placeholder="Search device, serial, tag or admin…" value={filters.q} onChange={(v) => set('q', v)} />
        {view === 'history' && (
          <FilterSelect
            label="Outcome"
            allLabel="All outcomes"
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
              <th className="px-4 sm:px-6 py-3">Device</th>
              <th className="px-4 sm:px-6 py-3">Changes</th>
              <th className="px-4 sm:px-6 py-3">Proposed</th>
              <th className="px-4 sm:px-6 py-3 text-right">{view === 'pending' ? 'Decision' : 'Outcome'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data && data.items.length === 0 ? (
              <EmptyRow colSpan={4} text={view === 'pending' ? 'No edits waiting' : 'No reviewed edits'} />
            ) : (
              data?.items.map((r) => (
                <tr key={r.id} className="hover:bg-subtle align-top" data-testid="revision-row">
                  <td data-label="Device" className="px-4 sm:px-6 py-3">
                    {r.asset ? (
                      <>
                        <p className="text-sm text-ink">
                          {r.asset.brand} {r.asset.model}
                        </p>
                        <p className="text-xs font-mono text-ink-3">{r.asset.service_id}</p>
                      </>
                    ) : (
                      <span className="text-xs text-ink-3 font-medium">Device removed</span>
                    )}
                  </td>
                  <td data-label="Changes" className="px-4 sm:px-6 py-3 max-w-md">
                    <Changes r={r} />
                  </td>
                  <td data-label="Proposed" className="px-4 sm:px-6 py-3 text-xs text-ink-3">
                    {r.proposed_by_name ?? 'Unknown'}
                    <br />
                    {formatDateTime(r.requested_at)}
                  </td>
                  <td data-label={view === 'pending' ? 'Decision' : 'Outcome'} className="px-4 sm:px-6 py-3 text-left md:text-right">
                    {view === 'pending' ? (
                      <div className="flex md:justify-end gap-2">
                        <button type="button" disabled={busy === r.id} onClick={() => void decide(r, true)} className="px-3 py-1.5 bg-emerald-solid text-white rounded-lg text-xs font-medium hover:bg-emerald-solid/90 disabled:opacity-40">
                          Apply
                        </button>
                        <button type="button" disabled={busy === r.id} onClick={() => void decide(r, false)} className="px-3 py-1.5 bg-surface border border-rose-200 text-rose-600 rounded-lg text-xs font-medium hover:bg-rose-50 disabled:opacity-40">
                          Reject
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <StatusBadge status={r.status} />
                        <p className="text-xs text-ink-3">
                          {r.reviewed_by_name ?? ''} {r.reviewed_at ? formatDateTime(r.reviewed_at) : ''}
                        </p>
                        {r.rejection_reason && <p className="text-xs text-rose-600 break-words">{r.rejection_reason}</p>}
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
