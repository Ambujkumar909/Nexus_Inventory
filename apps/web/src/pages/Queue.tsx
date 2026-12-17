import { useMemo, useState } from 'react';
import { typeLabel } from '../lib/format';
import { ASSET_CATEGORIES, RequestStatus, RequestType, type RequestRow } from '@nexus/shared/browser';
import { bulk, requests } from '../api/endpoints';
import { BulkBar, PhoneSelectAll, SelectBox } from '../ui/bulk';
import { useBulkRunner, useSelection } from '../state/useSelection';
import { useConfirm } from '../ui/Confirm';
import { useLiveVersion } from '../state/live';
import { useDebounced, useFilters, usePaged } from '../state/usePaged';
import { AssetLabel, EmptyRow, FilterBar, FilterSelect, ListError, LoadingBar, PageHeader, Pagination, SearchBox, StatusBadge } from '../ui/bits';
import { Icons } from '../ui/icons';
import { tableWrap, theadClass, bulkButton } from '../ui/styles';
import { RequestDetails } from './RequestDetails';
import { useRequestActions } from './useActions';

const PAGE_SIZE = 50;
const iconBtn = 'p-1.5 rounded-lg transition-colors disabled:opacity-40';

export default function Queue({ onAssign }: { onAssign: (r: RequestRow) => void }) {
  const version = useLiveVersion('asset_requests', 'assets');
  const { filters, set, page, setPage } = useFilters({ q: '', category: 'ALL', status: 'ALL', type: 'ALL', includeRejected: false as boolean });
  const q = useDebounced(filters.q);
  const query = useMemo(
    () => ({ view: 'queue', q, category: filters.category, status: filters.status, type: filters.type, includeRejected: filters.includeRejected ? 'true' : '', page, pageSize: PAGE_SIZE }),
    [q, filters.category, filters.status, filters.type, filters.includeRejected, page],
  );
  const { data, loading, error, reload } = usePaged(requests.list, query, version);
  const [viewing, setViewing] = useState<RequestRow | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const actions = useRequestActions();
  const confirm = useConfirm();
  const runBulk = useBulkRunner();
  // Root can approve many pending requests at once.
  const pendingIds = useMemo(() => (data?.items ?? []).filter((r) => r.status === RequestStatus.PENDING).map((r) => r.id), [data]);
  const sel = useSelection(pendingIds);
  const approveSelected = async () => {
    const ok = await confirm({ title: 'Approve requests', message: `Approve ${sel.ids.length} pending request${sel.ids.length === 1 ? '' : 's'}?`, confirmLabel: 'Approve all' });
    if (!ok) return;
    if (await runBulk(() => bulk.approve(sel.ids), 'Approved')) {
      sel.clear();
      reload();
    }
  };

  const act = async (id: string, fn: () => Promise<boolean>) => {
    setBusy(id);
    try {
      if (await fn()) reload();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader title="Requests" />
      <FilterBar>
        <SearchBox label="Search the queue" placeholder="Search employee, ID, request ID or device…" value={filters.q} onChange={(v) => set('q', v)} />
        <FilterSelect label="Device type" allLabel="All types" value={filters.category} onChange={(v) => set('category', v)} options={ASSET_CATEGORIES} />
        <FilterSelect
          label="Status"
          allLabel="All statuses"
          value={filters.status}
          onChange={(v) => set('status', v)}
          options={[RequestStatus.PENDING, RequestStatus.APPROVED, RequestStatus.ASSIGNED, RequestStatus.REJECTED, RequestStatus.CANCELLED].map((s) => ({ value: s, label: s[0] + s.slice(1).toLowerCase() }))}
        />
        <FilterSelect label="Type" allLabel="All types" value={filters.type} onChange={(v) => set('type', v)} options={[RequestType.PERMANENT, RequestType.TEMPORARY, RequestType.REPLACEMENT].map((t) => ({ value: t, label: typeLabel(t) }))} />
        <label className="flex items-center gap-2 px-4 py-3 text-sm text-ink-2 cursor-pointer select-none">
          <input type="checkbox" checked={filters.includeRejected} onChange={(e) => set('includeRejected', e.target.checked)} className="w-4 h-4 accent-accent" />
          Show rejected and cancelled
        </label>
      </FilterBar>
      <BulkBar count={sel.ids.length} onClear={sel.clear}>
        <button type="button" className={bulkButton} onClick={() => void approveSelected()}>
          Approve selected
        </button>
      </BulkBar>

      <LoadingBar show={loading} />
      {error && <ListError message={error} onRetry={reload} />}

      <PhoneSelectAll label="Select all pending on this page" checked={sel.allOn} disabled={pendingIds.length === 0} onChange={sel.toggleAll} />
      <div className={tableWrap}>
        <table className="w-full text-left mobile-stack-table">
          <thead className={theadClass}>
            <tr>
              <th className="pl-4 py-3 w-8">
                <SelectBox label="Select all pending on this page" checked={sel.allOn} disabled={pendingIds.length === 0} onChange={sel.toggleAll} />
              </th>
              <th className="px-4 py-3">Employee</th>
              <th className="px-4 py-3">Type</th>
              <th className="px-4 py-3">Device</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data && data.items.length === 0 ? (
              <EmptyRow colSpan={6} text="No requests match" />
            ) : (
              data?.items.map((r) => (
                <tr key={r.id} className="hover:bg-subtle transition-colors" data-testid="queue-row">
                  <td data-label="Select" className="pl-4 py-3">
                    {r.status === RequestStatus.PENDING && <SelectBox label={`Select ${r.id}`} checked={sel.picked.has(r.id)} onChange={() => sel.toggle(r.id)} />}
                  </td>
                  <td data-label="Employee" className="px-4 py-3">
                    <p className="font-medium text-xs text-ink">
                      {r.employee_name}
                      {r.verified && (
                        <span className="ml-2 align-middle inline-block px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-xs font-medium text-emerald-700" title="Sent by the employee after signing in with their work email">
                          Verified
                        </span>
                      )}
                    </p>
                    <p className="text-xs text-ink-3 font-mono mt-0.5">
                      {r.id} · {r.employee_id}
                    </p>
                  </td>
                  <td data-label="Type" className="px-4 py-3">
                    <div className="flex flex-col items-start gap-2">
                      <span className="text-xs font-medium px-2 py-1 bg-slate-100 rounded text-ink-3">
                        {typeLabel(r.type)}
                        {r.category ? ` · ${r.category}` : ''}
                      </span>
                      {r.type === RequestType.REPLACEMENT && r.replacement_service_id && (
                        <span className="inline-flex items-center gap-1.5 bg-rose-50 border border-rose-100 px-2 py-1 rounded-md text-xs font-medium text-rose-600 whitespace-nowrap">
                          <Icons.Laptop className="w-3 h-3" /> Return: {r.replacement_service_id}
                        </span>
                      )}
                    </div>
                  </td>
                  <td data-label="Device" className="px-4 py-3">
                    {r.asset ? (
                      <AssetLabel asset={r.asset} />
                    ) : (
                      <span className="text-xs text-ink-3 font-medium">{r.status === RequestStatus.REJECTED ? 'Rejected' : 'Not assigned yet'}</span>
                    )}
                  </td>
                  <td data-label="Status" className="px-4 py-3">
                    <StatusBadge status={r.status} />
                  </td>
                  <td data-label="Actions" className="px-4 py-3 text-left md:text-right">
                    <div className="flex justify-start md:justify-end items-center gap-2">
                      <button type="button" onClick={() => setViewing(r)} className={`${iconBtn} text-ink-3 hover:text-indigo-600 hover:bg-indigo-50`} aria-label={`Details of ${r.id}`} title="Details">
                        <Icons.Clipboard className="w-4 h-4" />
                      </button>
                      {r.status === RequestStatus.PENDING && (
                        <>
                          <button type="button" disabled={busy === r.id} onClick={() => void act(r.id, () => actions.approve(r))} className={`${iconBtn} text-emerald-600 hover:bg-emerald-50`} aria-label={`Approve ${r.id}`} title="Approve">
                            <Icons.Check className="w-4 h-4" />
                          </button>
                          <button type="button" disabled={busy === r.id} onClick={() => void act(r.id, () => actions.reject(r))} className={`${iconBtn} text-rose-600 hover:bg-rose-50`} aria-label={`Reject ${r.id}`} title="Reject">
                            <Icons.X className="w-4 h-4" />
                          </button>
                        </>
                      )}
                      {r.status === RequestStatus.APPROVED && (
                        <button type="button" onClick={() => onAssign(r)} className="px-3 py-1.5 bg-accent-fill text-white rounded-lg text-xs font-medium hover:bg-accent-fill-hover">
                          Assign
                        </button>
                      )}
                      {r.status === RequestStatus.ASSIGNED && (
                        <button type="button" disabled={busy === r.id} onClick={() => void act(r.id, () => actions.acceptReturn(r))} className="px-3 py-1.5 bg-surface border border-line text-ink-2 rounded-lg text-xs font-medium hover:bg-subtle disabled:opacity-40">
                          Accept return
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {data && <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} capped={data.capped} onPage={setPage} />}
      {viewing && <RequestDetails request={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}
