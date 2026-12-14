import { useEffect, useMemo, useState } from 'react';
import { ASSET_CATEGORIES, RequestStatus, type AssetFacet, type RequestRow } from '@nexus/shared/browser';
import { ApiError } from '../api/client';
import { assets, requests } from '../api/endpoints';
import { downloadText, toCsv } from '../lib/csv';
import { formatDateTime } from '../lib/format';
import { brandsFor } from '../lib/analytics';
import { useLiveVersion } from '../state/live';
import { useDebounced, useFilters, usePaged } from '../state/usePaged';
import { AssetLabel, DateRange, EmptyRow, FilterBar, FilterSelect, ListError, LoadingBar, PageHeader, Pagination, SearchBox, StatusBadge } from '../ui/bits';
import { Icons } from '../ui/icons';
import { secondaryButton, tableWrap, theadClass } from '../ui/styles';
import { useToast } from '../ui/Toast';
import { RequestDetails } from './RequestDetails';

const PAGE_SIZE = 50;

export default function History() {
  const version = useLiveVersion('asset_requests', 'assets');
  const { filters, set, page, setPage } = useFilters({ q: '', category: 'ALL', brand: 'ALL', status: 'ALL', from: '', to: '' });
  const q = useDebounced(filters.q);
  const badRange = Boolean(filters.from && filters.to && filters.from > filters.to);
  const base = useMemo(
    () => ({ view: 'history', q, category: filters.category, brand: filters.brand, status: filters.status, from: badRange ? '' : filters.from, to: badRange ? '' : filters.to }),
    [q, filters.category, filters.brand, filters.status, filters.from, filters.to, badRange],
  );
  const query = useMemo(() => ({ ...base, page, pageSize: PAGE_SIZE }), [base, page]);
  const { data, loading, error, reload } = usePaged(requests.list, query, version);
  const [viewing, setViewing] = useState<RequestRow | null>(null);
  const [exporting, setExporting] = useState(false);
  const [facets, setFacets] = useState<AssetFacet[]>([]);
  const toast = useToast();

  useEffect(() => {
    assets.facets().then((f) => setFacets(f.facets), () => setFacets([]));
  }, [version]);
  const brands = useMemo(() => brandsFor(facets, filters.category), [facets, filters.category]);

  // Exports every matching record, not only the page on screen (issue H4).
  async function exportCsv() {
    setExporting(true);
    try {
      const { items, truncated } = await requests.export(base);
      const csv = toCsv(items, [
        { header: 'Request ID', value: (r) => r.id },
        { header: 'Custodian Name', value: (r) => r.employee_name },
        { header: 'Employee ID', value: (r) => r.employee_id },
        { header: 'Request Type', value: (r) => r.type },
        { header: 'Asset Category', value: (r) => r.asset?.category ?? r.category ?? '' },
        { header: 'Brand & Model', value: (r) => (r.asset ? `${r.asset.brand} ${r.asset.model}` : '') },
        { header: 'Service Tag', value: (r) => r.asset?.service_id ?? '' },
        { header: 'Serial Number', value: (r) => r.asset?.serial_number ?? '' },
        { header: 'Status', value: (r) => r.status },
        { header: 'Assigned At', value: (r) => formatDateTime(r.assigned_at) },
        { header: 'Assigned By', value: (r) => r.assigned_by_name ?? '' },
        { header: 'Approved By', value: (r) => r.approved_by_name ?? '' },
        { header: 'Returned At', value: (r) => (r.actual_return_date ? formatDateTime(r.actual_return_date) : 'Active deployment') },
        { header: 'Return Accepted By', value: (r) => r.return_approved_by_name ?? '' },
        { header: 'Return Note', value: (r) => r.return_note ?? '' },
        { header: 'Justification', value: (r) => r.reason },
      ]);
      downloadText(`Deployment_History_${new Date().toISOString().slice(0, 10)}.csv`, csv);
      if (truncated) toast.info('The file holds the first 50,000 records. Narrow the filters to export the rest.');
      else toast.success(`Exported ${items.length} records.`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Could not export.');
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader
        title="Deployment History"
        subtitle="Every assignment and return"
        actions={
          <button type="button" className={secondaryButton} disabled={exporting || !data?.total} onClick={() => void exportCsv()}>
            <Icons.Download className="w-4 h-4" /> {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
        }
      />
      <FilterBar>
        <SearchBox label="Search history" placeholder="Search employee, serial, model or request ID…" value={filters.q} onChange={(v) => set('q', v)} />
        <FilterSelect
          label="Category"
          allLabel="All Categories"
          value={filters.category}
          onChange={(v) => {
            set('category', v);
            set('brand', 'ALL');
          }}
          options={ASSET_CATEGORIES}
        />
        <FilterSelect label="Brand" allLabel="All Brands" value={filters.brand} onChange={(v) => set('brand', v)} options={brands} />
        <FilterSelect label="Status" allLabel="Active & Returned" value={filters.status} onChange={(v) => set('status', v)} options={[{ value: RequestStatus.ASSIGNED, label: 'Active' }, { value: RequestStatus.RETURNED, label: 'Returned' }]} />
        <DateRange label="Assigned or returned" from={filters.from} to={filters.to} onFrom={(v) => set('from', v)} onTo={(v) => set('to', v)} />
      </FilterBar>
      {badRange && <p className="text-xs font-bold text-rose-600 px-2">The start date is after the end date, so the date filter is off.</p>}
      <LoadingBar show={loading} />
      {error && <ListError message={error} onRetry={reload} />}
      <div className={tableWrap}>
        <table className="w-full text-left mobile-stack-table">
          <thead className={theadClass}>
            <tr>
              <th className="px-6 py-4">Custodian</th>
              <th className="px-6 py-4">Unit</th>
              <th className="px-6 py-4">Assigned</th>
              <th className="px-6 py-4">Returned</th>
              <th className="px-6 py-4">Status</th>
              <th className="px-6 py-4 text-right">Audit</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EAE3D5]">
            {data && data.items.length === 0 ? (
              <EmptyRow colSpan={6} text="No Records" />
            ) : (
              data?.items.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50 transition-colors" data-testid="history-row">
                  <td data-label="Custodian" className="px-6 py-4">
                    <p className="font-bold text-xs text-slate-900">{r.employee_name}</p>
                    <p className="text-[9px] text-slate-400 font-mono mt-0.5">
                      {r.employee_id} · {r.id}
                    </p>
                  </td>
                  <td data-label="Unit" className="px-6 py-4">
                    <AssetLabel asset={r.asset} />
                  </td>
                  <td data-label="Assigned" className="px-6 py-4 text-[10px] font-bold text-slate-500">{formatDateTime(r.assigned_at)}</td>
                  <td data-label="Returned" className="px-6 py-4 text-[10px] font-bold text-slate-500">{r.actual_return_date ? formatDateTime(r.actual_return_date) : '—'}</td>
                  <td data-label="Status" className="px-6 py-4">
                    <StatusBadge status={r.status} />
                  </td>
                  <td data-label="Audit" className="px-6 py-4 text-left md:text-right">
                    <button type="button" onClick={() => setViewing(r)} className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg" aria-label={`Audit record of ${r.id}`} title="Audit record">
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
      {viewing && <RequestDetails request={viewing} title="Audit Record" onClose={() => setViewing(null)} />}
    </div>
  );
}
