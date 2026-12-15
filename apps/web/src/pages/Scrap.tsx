import { useMemo, useState } from 'react';
import { ASSET_CATEGORIES, type AssetDto } from '@nexus/shared/browser';
import { assets } from '../api/endpoints';
import { formatDateTime } from '../lib/format';
import { useLiveVersion } from '../state/live';
import { useDebounced, useFilters, usePaged } from '../state/usePaged';
import { DateRange, EmptyRow, FilterBar, FilterSelect, ListError, LoadingBar, PageHeader, Pagination, SearchBox } from '../ui/bits';
import { Icons } from '../ui/icons';
import { Modal } from '../ui/Modal';
import { secondaryButton, theadClass } from '../ui/styles';

const PAGE_SIZE = 50;

function ScrapRecord({ asset: a, onClose }: { asset: AssetDto; onClose: () => void }) {
  return (
    <Modal
      title="Scrap record"
      tone="danger"
      onClose={onClose}
      footer={
        <button type="button" className={secondaryButton} onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="space-y-6">
        <div className="border border-slate-200 rounded-2xl p-5 bg-slate-50">
          <p className="text-xs font-semibold text-slate-400 mb-1">Device</p>
          <p className="font-black text-lg text-slate-900">
            <span className="text-xs bg-slate-200 px-2 py-0.5 rounded text-slate-600 mr-2">{a.category}</span>
            {a.brand} {a.model}
          </p>
          <div className="flex flex-wrap gap-6 mt-3 pt-3 border-t border-slate-200">
            <div>
              <p className="text-xs font-semibold text-slate-400 mb-1">Serial number</p>
              <p className="font-mono text-xs font-bold text-slate-700">{a.serial_number}</p>
            </div>
            <div>
              <p className="text-xs font-semibold text-slate-400 mb-1">Asset tag</p>
              <p className="font-mono text-xs font-bold text-slate-700">{a.service_id}</p>
            </div>
          </div>
        </div>
        <div className="border border-rose-100 rounded-2xl p-5 bg-white grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <p className="text-xs font-semibold text-slate-400 mb-1">Scrapped by</p>
            <p className="font-bold text-slate-900">{a.scrapped_by_name ?? 'Not recorded (older record)'}</p>
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-400 mb-1">When</p>
            <p className="text-xs font-bold text-slate-500">{a.scrapped_at ? formatDateTime(a.scrapped_at) : 'Not recorded'}</p>
          </div>
          {a.last_assigned_to && (
            <div className="sm:col-span-2">
              <p className="text-xs font-semibold text-slate-400 mb-1">Last assigned to</p>
              <p className="text-xs font-bold text-slate-700">{a.last_assigned_to}</p>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

export default function Scrap() {
  const version = useLiveVersion('assets');
  const { filters, set, page, setPage } = useFilters({ q: '', category: 'ALL', from: '', to: '' });
  const q = useDebounced(filters.q);
  const badRange = Boolean(filters.from && filters.to && filters.from > filters.to);
  const query = useMemo(
    () => ({ status: 'SCRAP', sort: 'scrapped_desc', q, category: filters.category, scrappedFrom: badRange ? '' : filters.from, scrappedTo: badRange ? '' : filters.to, page, pageSize: PAGE_SIZE }),
    [q, filters.category, filters.from, filters.to, badRange, page],
  );
  const { data, loading, error, reload } = usePaged(assets.list, query, version);
  const [viewing, setViewing] = useState<AssetDto | null>(null);

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader title="Scrapped" />
      <FilterBar>
        <SearchBox label="Search scrapped devices" placeholder="Search model, serial or tag…" value={filters.q} onChange={(v) => set('q', v)} />
        <FilterSelect label="Category" allLabel="All Categories" value={filters.category} onChange={(v) => set('category', v)} options={ASSET_CATEGORIES} />
        <DateRange label="Scrapped" from={filters.from} to={filters.to} onFrom={(v) => set('from', v)} onTo={(v) => set('to', v)} />
      </FilterBar>
      {badRange && <p className="text-xs font-bold text-rose-600 px-2">The start date is after the end date, so the date filter is off.</p>}
      <LoadingBar show={loading} />
      {error && <ListError message={error} onRetry={reload} />}
      <div className="bg-white rounded-2xl border border-rose-100 overflow-hidden shadow-sm mobile-stack-table-wrapper">
        <table className="w-full text-left mobile-stack-table">
          <thead className={theadClass}>
            <tr>
              <th className="px-6 py-4">Device</th>
              <th className="px-6 py-4">Serial and asset tag</th>
              <th className="px-6 py-4">Outcome</th>
              <th className="px-6 py-4 text-right">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rose-50">
            {data && data.items.length === 0 ? (
              <EmptyRow colSpan={4} text="No scrapped devices" />
            ) : (
              data?.items.map((a) => (
                <tr key={a.id} className="hover:bg-rose-50/40 transition-colors" data-testid="scrap-row">
                  <td data-label="Device" className="px-6 py-4">
                    <span className="bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded text-xs font-semibold mr-1">{a.category}</span>
                    <span className="text-xs font-bold text-slate-800">
                      {a.brand} {a.model}
                    </span>
                  </td>
                  <td data-label="Serial and asset tag" className="px-6 py-4 font-mono text-xs text-slate-500">
                    {a.serial_number}
                    <br />
                    {a.service_id}
                  </td>
                  <td data-label="Outcome" className="px-6 py-4 text-xs font-bold text-rose-600">
                    {a.scrapped_at ? formatDateTime(a.scrapped_at) : 'Date not recorded'}
                    {a.scrapped_by_name && <span className="block text-slate-400">by {a.scrapped_by_name}</span>}
                  </td>
                  <td data-label="Details" className="px-6 py-4 text-left md:text-right">
                    <button type="button" onClick={() => setViewing(a)} className="p-1.5 text-rose-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg" aria-label={`Scrap record of ${a.service_id}`} title="Scrap record">
                      <Icons.Clipboard className="w-4 h-4" />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {data && <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} capped={data.capped} onPage={setPage} />}
      {viewing && <ScrapRecord asset={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}
