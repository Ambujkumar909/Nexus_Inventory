import { useEffect, useMemo, useState } from 'react';
import { ASSET_CATEGORIES, RequestStatus, type AssetFacet, type RequestRow } from '@nexus/shared/browser';
import { ApiError } from '../api/client';
import { assets, requests } from '../api/endpoints';
import { downloadText, toCsv } from '../lib/csv';
import { formatDateTime, typeLabel } from '../lib/format';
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
        { header: 'Assigned to', value: (r) => r.employee_name },
        { header: 'Employee ID', value: (r) => r.employee_id },
        { header: 'Request type', value: (r) => typeLabel(r.type) },
        { header: 'Type', value: (r) => r.asset?.category ?? r.category ?? '' },
        { header: 'Brand and model', value: (r) => (r.asset ? `${r.asset.brand} ${r.asset.model}` : '') },
        { header: 'Asset tag', value: (r) => r.asset?.service_id ?? '' },
        { header: 'Serial number', value: (r) => r.asset?.serial_number ?? '' },
        { header: 'Status', value: (r) => r.status },
        { header: 'Assigned on', value: (r) => formatDateTime(r.assigned_at) },
        { header: 'Assigned by', value: (r) => r.assigned_by_name ?? '' },
        { header: 'Approved by', value: (r) => r.approved_by_name ?? '' },
        { header: 'Returned on', value: (r) => (r.actual_return_date ? formatDateTime(r.actual_return_date) : 'Not returned') },
        { header: 'Return accepted by', value: (r) => r.return_approved_by_name ?? '' },
        { header: 'Return note', value: (r) => r.return_note ?? '' },
        { header: 'Reason', value: (r) => r.reason },
      ]);
      downloadText(`Nexus_History_${new Date().toISOString().slice(0, 10)}.csv`, csv);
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
        title="History"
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
          label="Device type"
          allLabel="All types"
          value={filters.category}
          onChange={(v) => {
            set('category', v);
            set('brand', 'ALL');
          }}
          options={ASSET_CATEGORIES}
        />
        <FilterSelect label="Brand" allLabel="All brands" value={filters.brand} onChange={(v) => set('brand', v)} options={brands} />
        <FilterSelect label="Status" allLabel="Active & Returned" value={filters.status} onChange={(v) => set('status', v)} options={[{ value: RequestStatus.ASSIGNED, label: 'Active' }, { value: RequestStatus.RETURNED, label: 'Returned' }]} />
        <DateRange label="Assigned or returned" from={filters.from} to={filters.to} onFrom={(v) => set('from', v)} onTo={(v) => set('to', v)} />
      </FilterBar>
      {badRange && <p className="text-xs font-medium text-rose-600 px-2">The start date is after the end date, so the date filter is off.</p>}
      <LoadingBar show={loading} />
      {error && <ListError message={error} onRetry={reload} />}
      <div className={tableWrap}>
        <table className="w-full text-left mobile-stack-table">
          <thead className={theadClass}>
            <tr>
              <th className="px-4 sm:px-6 py-3">Assigned to</th>
              <th className="px-4 sm:px-6 py-3">Device</th>
              <th className="px-4 sm:px-6 py-3">Assigned</th>
              <th className="px-4 sm:px-6 py-3">Returned</th>
              <th className="px-4 sm:px-6 py-3">Status</th>
              <th className="px-4 sm:px-6 py-3 text-right">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data && data.items.length === 0 ? (
              <EmptyRow colSpan={6} text="No records" />
            ) : (
              data?.items.map((r) => (
                <tr key={r.id} className="hover:bg-subtle transition-colors" data-testid="history-row">
                  <td data-label="Assigned to" className="px-4 sm:px-6 py-3">
                    <p className="font-medium text-xs text-ink">{r.employee_name}</p>
                    <p className="text-xs text-ink-3 font-mono mt-0.5">
                      {r.employee_id} · {r.id}
                    </p>
                  </td>
                  <td data-label="Device" className="px-4 sm:px-6 py-3">
                    <AssetLabel asset={r.asset} />
                  </td>
                  <td data-label="Assigned" className="px-4 sm:px-6 py-3 text-xs text-ink-3">{formatDateTime(r.assigned_at)}</td>
                  <td data-label="Returned" className="px-4 sm:px-6 py-3 text-xs text-ink-3">{r.actual_return_date ? formatDateTime(r.actual_return_date) : '—'}</td>
                  <td data-label="Status" className="px-4 sm:px-6 py-3">
                    <StatusBadge status={r.status} />
                  </td>
                  <td data-label="Details" className="px-4 sm:px-6 py-3 text-left md:text-right">
                    <button type="button" onClick={() => setViewing(r)} className="p-1.5 text-ink-3 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg" aria-label={`Details of ${r.id}`} title="Details">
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
      {viewing && <RequestDetails request={viewing} title="Request details" onClose={() => setViewing(null)} />}
    </div>
  );
}
