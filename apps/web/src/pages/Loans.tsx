import { useMemo, useState } from 'react';
import { ASSET_CATEGORIES } from '@nexus/shared/browser';
import { bulk, requests } from '../api/endpoints';
import { BulkBar, PhoneSelectAll, SelectBox } from '../ui/bulk';
import { useBulkRunner, useSelection } from '../state/useSelection';
import { useConfirm } from '../ui/Confirm';
import { dueState, formatDay } from '../lib/format';
import { useLiveVersion } from '../state/live';
import { useDebounced, useFilters, usePaged } from '../state/usePaged';
import { AssetLabel, EmptyRow, FilterBar, FilterSelect, ListError, LoadingBar, PageHeader, Pagination, SearchBox } from '../ui/bits';
import { tableWrap, theadClass, bulkButton } from '../ui/styles';
import { useRequestActions } from './useActions';

const PAGE_SIZE = 50;

export default function Loans() {
  const version = useLiveVersion('asset_requests', 'assets');
  const { filters, set, page, setPage } = useFilters({ q: '', category: 'ALL' });
  const q = useDebounced(filters.q);
  const query = useMemo(() => ({ view: 'loans', q, category: filters.category, page, pageSize: PAGE_SIZE }), [q, filters.category, page]);
  const { data, loading, error, reload } = usePaged(requests.list, query, version);
  const { acceptReturn } = useRequestActions();
  const [busy, setBusy] = useState<string | null>(null);
  const confirm = useConfirm();
  const runBulk = useBulkRunner();
  const ids = useMemo(() => (data?.items ?? []).map((r) => r.id), [data]);
  const sel = useSelection(ids);
  const returnSelected = async () => {
    const ok = await confirm({
      title: 'Accept returns',
      message: `Mark ${sel.ids.length} unit${sel.ids.length === 1 ? '' : 's'} as returned?`,
      confirmLabel: 'Accept returns',
      input: { label: 'Condition note for all (optional)' },
      checkbox: { label: 'Send them all to repair instead of back to stock' },
    });
    if (!ok) return;
    if (await runBulk(() => bulk.returns(sel.ids, { toRepair: ok.checked, note: ok.text || undefined }), 'Returns recorded')) {
      sel.clear();
      reload();
    }
  };

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader title="On loan" />
      <FilterBar>
        <SearchBox label="Search loans" placeholder="Search employee, ID, request ID or device…" value={filters.q} onChange={(v) => set('q', v)} />
        <FilterSelect label="Device type" allLabel="All types" value={filters.category} onChange={(v) => set('category', v)} options={ASSET_CATEGORIES} />
      </FilterBar>
      <BulkBar count={sel.ids.length} onClear={sel.clear}>
        <button type="button" className={bulkButton} onClick={() => void returnSelected()}>
          Accept returns
        </button>
      </BulkBar>
      <LoadingBar show={loading} />
      {error && <ListError message={error} onRetry={reload} />}
      <PhoneSelectAll label="Select all loans on this page" checked={sel.allOn} disabled={ids.length === 0} onChange={sel.toggleAll} />
      <div className={tableWrap}>
        <table className="w-full text-left mobile-stack-table">
          <thead className={theadClass}>
            <tr>
              <th className="pl-6 py-4 w-8">
                <SelectBox label="Select all loans on this page" checked={sel.allOn} disabled={ids.length === 0} onChange={sel.toggleAll} />
              </th>
              <th className="px-4 sm:px-6 py-3">Assigned to</th>
              <th className="px-4 sm:px-6 py-3">Loan</th>
              <th className="px-4 sm:px-6 py-3">Device</th>
              <th className="px-4 sm:px-6 py-3">Due back</th>
              <th className="px-4 sm:px-6 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data && data.items.length === 0 ? (
              <EmptyRow colSpan={6} text="No devices on loan" />
            ) : (
              data?.items.map((r) => {
                const due = r.return_date ? dueState(r.return_date) : null;
                return (
                  <tr key={r.id} className="hover:bg-subtle transition-colors" data-testid="loan-row">
                    <td data-label="Select" className="pl-6 py-4">
                      <SelectBox label={`Select ${r.id}`} checked={sel.picked.has(r.id)} onChange={() => sel.toggle(r.id)} />
                    </td>
                    <td data-label="Assigned to" className="px-4 sm:px-6 py-3">
                      <p className="font-medium text-xs text-ink">{r.employee_name}</p>
                      <p className="text-xs text-ink-3 font-mono mt-0.5">{r.employee_id}</p>
                    </td>
                    <td data-label="Loan Details" className="px-4 sm:px-6 py-3">
                      <p className="text-xs font-mono text-ink-3">{r.id}</p>
                      <p className="text-xs text-ink-3">Since {formatDay(r.assigned_at?.slice(0, 10))}</p>
                    </td>
                    <td data-label="Device" className="px-4 sm:px-6 py-3">
                      <AssetLabel asset={r.asset} />
                    </td>
                    <td data-label="Return Date" className="px-4 sm:px-6 py-3">
                      <p className="text-sm text-ink-2">{formatDay(r.return_date)}</p>
                      {due && (
                        <span className={`inline-block mt-1 px-2 py-0.5 rounded text-xs font-medium ${due.overdue ? 'bg-rose-solid text-white' : due.hoursLeft < 48 ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-ink-3'}`}>
                          {due.label}
                        </span>
                      )}
                    </td>
                    <td data-label="Actions" className="px-4 sm:px-6 py-3 text-left md:text-right">
                      <button
                        type="button"
                        disabled={busy === r.id}
                        onClick={async () => {
                          setBusy(r.id);
                          try {
                            if (await acceptReturn(r)) reload();
                          } finally {
                            setBusy(null);
                          }
                        }}
                        className="px-4 py-2 bg-accent-fill text-white rounded-xl text-xs font-medium hover:bg-accent-fill-hover disabled:opacity-40"
                      >
                        Accept return
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      {data && <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} capped={data.capped} onPage={setPage} />}
    </div>
  );
}
