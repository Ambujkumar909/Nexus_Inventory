import { useMemo, useState } from 'react';
import { ASSET_CATEGORIES } from '@nexus/shared/browser';
import { bulk, requests } from '../api/endpoints';
import { BulkBar, SelectBox } from '../ui/bulk';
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
      <PageHeader title="Active Temporary Loans" subtitle="Units out on loan, soonest due first" />
      <FilterBar>
        <SearchBox label="Search loans" placeholder="Search employee, ID, request ID or unit…" value={filters.q} onChange={(v) => set('q', v)} />
        <FilterSelect label="Category" allLabel="All Categories" value={filters.category} onChange={(v) => set('category', v)} options={ASSET_CATEGORIES} />
      </FilterBar>
      <BulkBar count={sel.ids.length} onClear={sel.clear}>
        <button type="button" className={bulkButton} onClick={() => void returnSelected()}>
          Accept returns
        </button>
      </BulkBar>
      <LoadingBar show={loading} />
      {error && <ListError message={error} onRetry={reload} />}
      <div className={tableWrap}>
        <table className="w-full text-left mobile-stack-table">
          <thead className={theadClass}>
            <tr>
              <th className="pl-6 py-4 w-8">
                <SelectBox label="Select all loans on this page" checked={sel.allOn} disabled={ids.length === 0} onChange={sel.toggleAll} />
              </th>
              <th className="px-6 py-4">Custodian</th>
              <th className="px-6 py-4">Loan Details</th>
              <th className="px-6 py-4">Assigned Unit</th>
              <th className="px-6 py-4">Return Date</th>
              <th className="px-6 py-4 text-right">Control</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EAE3D5]">
            {data && data.items.length === 0 ? (
              <EmptyRow colSpan={6} text="No Active Loans" />
            ) : (
              data?.items.map((r) => {
                const due = r.return_date ? dueState(r.return_date) : null;
                return (
                  <tr key={r.id} className="hover:bg-slate-50 transition-colors" data-testid="loan-row">
                    <td data-label="Select" className="pl-6 py-4">
                      <SelectBox label={`Select ${r.id}`} checked={sel.picked.has(r.id)} onChange={() => sel.toggle(r.id)} />
                    </td>
                    <td data-label="Custodian" className="px-6 py-4">
                      <p className="font-bold text-xs text-slate-900">{r.employee_name}</p>
                      <p className="text-[9px] text-slate-400 font-mono mt-0.5">{r.employee_id}</p>
                    </td>
                    <td data-label="Loan Details" className="px-6 py-4">
                      <p className="text-[10px] font-mono text-slate-500">{r.id}</p>
                      <p className="text-[10px] font-bold text-slate-400">Since {formatDay(r.assigned_at?.slice(0, 10))}</p>
                    </td>
                    <td data-label="Assigned Unit" className="px-6 py-4">
                      <AssetLabel asset={r.asset} />
                    </td>
                    <td data-label="Return Date" className="px-6 py-4">
                      <p className="text-xs font-bold text-slate-700">{formatDay(r.return_date)}</p>
                      {due && (
                        <span className={`inline-block mt-1 px-2 py-0.5 rounded text-[8px] font-black uppercase tracking-widest ${due.overdue ? 'bg-rose-600 text-white' : due.hoursLeft < 48 ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-500'}`}>
                          {due.label}
                        </span>
                      )}
                    </td>
                    <td data-label="Control" className="px-6 py-4 text-left md:text-right">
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
                        className="px-4 py-2 bg-[#2C2C2C] text-white rounded-xl text-[9px] font-black uppercase tracking-widest hover:bg-black disabled:opacity-40"
                      >
                        Process Return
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
