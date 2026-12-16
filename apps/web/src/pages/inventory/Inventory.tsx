import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { AssetCategory, AssetStatus, ASSET_CATEGORIES, type AssetDto, type AssetFacet, type ImportReport, type RequestRow } from '@nexus/shared/browser';
import { ApiError } from '../../api/client';
import { assets, bulk, requests } from '../../api/endpoints';
import { BulkBar, SelectBox } from '../../ui/bulk';
import { useBulkRunner, useSelection } from '../../state/useSelection';
import { brandsFor } from '../../lib/analytics';
import { downloadText, toCsv } from '../../lib/csv';
import { ageTone, formatDay, typeLabel } from '../../lib/format';
import { useLiveVersion } from '../../state/live';
import { useSession } from '../../state/session';
import { useDebounced, useFilters, usePaged } from '../../state/usePaged';
import { DateRange, EmptyRow, FilterBar, FilterSelect, ListError, LoadingBar, PageHeader, Pagination, SearchBox, StatusBadge } from '../../ui/bits';
import { useConfirm } from '../../ui/Confirm';
import { Icons } from '../../ui/icons';
import { primaryButton, secondaryButton, selectClass, theadClass, bulkButton } from '../../ui/styles';
import { useToast } from '../../ui/Toast';
import { useAssetActions, useRunner } from '../useActions';
import { AddAssetModal, EditAssetModal } from './AssetForms';
import { AssetProfileModal } from './AssetProfileModal';
import { ImportReportModal } from './ImportReportModal';

const PAGE_SIZE = 50;
const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
const RAM = ['4GB', '8GB', '12GB', '16GB', '18GB', '24GB', '32GB', '36GB', '48GB', '64GB', '96GB', '128GB'];
const DISK = ['32GB', '64GB', '128GB', '256GB', '500GB', '512GB', '1TB', '2TB', '4TB', '8TB'];
const CPU = [
  { value: 'i3', label: 'Intel Core i3' },
  { value: 'i5', label: 'Intel Core i5' },
  { value: 'i7', label: 'Intel Core i7' },
  { value: 'i9', label: 'Intel Core i9' },
  { value: 'Xeon', label: 'Intel Xeon' },
  ...['M1', 'M1 Pro', 'M1 Max', 'M2', 'M2 Pro', 'M2 Max', 'M3', 'M3 Pro', 'M3 Max', 'M4'].map((m) => ({ value: m, label: `Apple ${m}` })),
  ...['Ryzen 3', 'Ryzen 5', 'Ryzen 7', 'Ryzen 9', 'Threadripper'].map((m) => ({ value: m, label: `AMD ${m}` })),
  { value: 'Snapdragon', label: 'Snapdragon' },
];
const SCREEN = ['13', '14', '15', '16', '18', '19', '21', '22', '24', '27', '32', '34', '38', '40', '49'].map((s) => ({ value: s, label: `${s}-inch` }));
const COMPUTE: string[] = ['ALL', AssetCategory.LAPTOP, AssetCategory.PC, AssetCategory.IMAC];
const LEGEND = [
  ['bg-age-1', 'Under 90 days'],
  ['bg-age-2', 'Under 1 year'],
  ['bg-age-3', 'Under 2 years'],
  ['bg-age-4', 'Under 3 years'],
  ['bg-age-5', 'Under 4 years'],
  ['bg-age-6', '4 years or more'],
] as const;

const INITIAL = { q: '', category: 'ALL', brand: 'ALL', status: 'IN_SERVICE', ram: 'ALL', storage: 'ALL', cpu: 'ALL', screen: 'ALL', from: '', to: '', sort: 'newest' };

export default function Inventory({ assigning, onAssigned, onCancelAssign }: { assigning: RequestRow | null; onAssigned: () => void; onCancelAssign: () => void }) {
  const { isRoot } = useSession();
  const version = useLiveVersion('assets');
  const { filters, set, page, setPage } = useFilters(INITIAL);
  const q = useDebounced(filters.q);
  const toast = useToast();
  const confirm = useConfirm();
  const run = useRunner();
  const actions = useAssetActions();
  const fileInput = useRef<HTMLInputElement>(null);
  const [facets, setFacets] = useState<AssetFacet[]>([]);
  const [viewing, setViewing] = useState<AssetDto | null>(null);
  const [editing, setEditing] = useState<AssetDto | null>(null);
  const [adding, setAdding] = useState(false);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  // While assigning, only available units of the requested category are shown (issue M2).
  const lockedCategory = assigning?.category ?? null;
  const category = lockedCategory ?? filters.category;
  const showCompute = COMPUTE.includes(category);
  const showMemory = showCompute || category === AssetCategory.MOBILE_PHONE;
  const showScreen = category === 'ALL' || category === AssetCategory.MONITOR;
  const badRange = Boolean(filters.from && filters.to && filters.from > filters.to);

  const base = useMemo(
    () => ({
      q,
      category,
      brand: filters.brand,
      status: assigning ? AssetStatus.AVAILABLE : filters.status,
      ram: showMemory ? filters.ram : '',
      storage: showMemory ? filters.storage : '',
      cpu: showCompute ? filters.cpu : '',
      screen: showScreen ? filters.screen : '',
      purchasedFrom: badRange ? '' : filters.from,
      purchasedTo: badRange ? '' : filters.to,
      sort: filters.sort,
    }),
    [q, category, assigning, filters.brand, filters.status, filters.ram, filters.storage, filters.cpu, filters.screen, filters.from, filters.to, filters.sort, showMemory, showCompute, showScreen, badRange],
  );
  const query = useMemo(() => ({ ...base, page, pageSize: PAGE_SIZE }), [base, page]);
  const { data, loading, error, reload } = usePaged(assets.list, query, version);
  // Root can scrap many units on the shelf or in repair at once. Units out on loan are left out.
  const scrappable = useMemo(
    () => (isRoot && !assigning ? (data?.items ?? []).filter((a) => a.status === AssetStatus.AVAILABLE || a.status === AssetStatus.MAINTENANCE).map((a) => a.id) : []),
    [data, isRoot, assigning],
  );
  const sel = useSelection(scrappable);
  const runBulk = useBulkRunner();
  const scrapSelected = async () => {
    const ok = await confirm({
      title: 'Scrap devices',
      danger: true,
      confirmLabel: 'Scrap all',
      message: `Scrap ${sel.ids.length} unit${sel.ids.length === 1 ? '' : 's'}? This can't be undone.`,
      input: { label: 'Reason (optional)', multiline: true },
    });
    if (!ok) return;
    if (await runBulk(() => bulk.scrap(sel.ids, ok.text || undefined), 'Scrapped')) {
      sel.clear();
      reload();
    }
  };

  useEffect(() => {
    assets.facets().then((f) => setFacets(f.facets), () => setFacets([]));
  }, [version]);
  const brands = useMemo(() => brandsFor(facets, category), [facets, category]);

  useEffect(() => {
    // A new assignment starts on page 1 of its own list.
    setPage(1);
  }, [assigning?.id, setPage]);

  async function act(a: AssetDto, fn: () => Promise<boolean>) {
    setBusy(a.id);
    try {
      if (await fn()) reload();
    } finally {
      setBusy(null);
    }
  }

  async function assign(a: AssetDto) {
    if (!assigning) return;
    const ok = await confirm({
      title: 'Assign device',
      message: `Give ${a.brand} ${a.model} (${a.service_id}) to ${assigning.employee_name} for ${assigning.id}?`,
      confirmLabel: 'Assign',
    });
    if (!ok) return;
    setBusy(a.id);
    try {
      const done = await run(() => requests.assign(assigning.id, a.id), `${a.service_id} is assigned to ${assigning.employee_name}.`, (r) => (r as { notes?: string[] }).notes);
      if (done) onAssigned();
      else reload();
    } finally {
      setBusy(null);
    }
  }

  async function exportCsv() {
    setExporting(true);
    try {
      const { items, truncated } = await assets.export(base);
      const csv = toCsv(items, [
        { header: 'Type', value: (a) => a.category },
        { header: 'Brand', value: (a) => a.brand },
        { header: 'Model', value: (a) => a.model },
        { header: 'Serial number', value: (a) => a.serial_number },
        { header: 'Asset tag', value: (a) => a.service_id },
        { header: 'Specs', value: (a) => a.specs },
        { header: 'Status', value: (a) => a.status },
        { header: 'Last assigned to', value: (a) => a.last_assigned_to ?? '' },
        { header: 'Purchase date', value: (a) => a.purchase_date ?? '' },
      ]);
      downloadText(`Inventory_Report_${new Date().toISOString().slice(0, 10)}.csv`, csv);
      if (truncated) toast.info('The file holds the first 50,000 devices. Narrow the filters to export the rest.');
      else toast.success(`Exported ${items.length} devices.`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Could not export.');
    } finally {
      setExporting(false);
    }
  }

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      toast.error('The file is larger than 10 MB. Split it and import each part.');
      return;
    }
    setImporting(true);
    try {
      const text = await file.text();
      const r = await assets.import(text);
      setReport(r.report);
      reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not import the file.');
    } finally {
      setImporting(false);
    }
  }

  const iconBtn = 'inline-flex items-center justify-center w-9 h-9 rounded-lg border border-line bg-surface text-ink-3 transition-colors duration-150 disabled:opacity-40';

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader
        title="Devices"
        subtitle={data ? `${data.total.toLocaleString('en-IN')}${data.capped ? '+' : ''} matching devices` : 'Loading'}
        actions={
          <>
            {isRoot && (
              <>
                <input ref={fileInput} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void onFile(e)} data-testid="csv-input" />
                <button type="button" className={secondaryButton} disabled={importing} onClick={() => fileInput.current?.click()}>
                  <Icons.Upload className="w-4 h-4" /> {importing ? 'Importing…' : 'Import CSV'}
                </button>
              </>
            )}
            <button type="button" className={secondaryButton} disabled={exporting || !data?.total} onClick={() => void exportCsv()}>
              <Icons.Download className="w-4 h-4" /> {exporting ? 'Exporting…' : 'Export CSV'}
            </button>
            {isRoot && (
              <button type="button" className={primaryButton} onClick={() => setAdding(true)}>
                <Icons.Plus className="w-4 h-4" /> Add device
              </button>
            )}
          </>
        }
      />

      {assigning && (
        <div className="p-4 rounded-xl bg-accent-soft border border-accent/30 flex flex-col md:flex-row md:items-center justify-between gap-3" role="status" data-testid="assign-banner">
          <div className="min-w-0">
            <p className="text-sm font-medium text-accent-text">Assigning a device</p>
            <p className="text-sm text-ink">
              {assigning.employee_name} ({assigning.employee_id}) · {assigning.id} · {typeLabel(assigning.type)}
              {assigning.category ? ` · ${assigning.category}` : ''}
            </p>
            {assigning.replacement_service_id && <p className="text-sm text-ink-2">Replaces {assigning.replacement_service_id}</p>}
          </div>
          <button type="button" className={secondaryButton} onClick={onCancelAssign}>
            Cancel
          </button>
        </div>
      )}

      <FilterBar>
        <SearchBox label="Search devices" placeholder="Search brand, model, serial, tag or person…" value={filters.q} onChange={(v) => set('q', v)} />
        {lockedCategory ? (
          <span className={`${selectClass} cursor-default`}>{lockedCategory}</span>
        ) : (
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
        )}
        <FilterSelect label="Brand" allLabel="All brands" value={filters.brand} onChange={(v) => set('brand', v)} options={brands} />
        {!assigning && (
          <select aria-label="Status" className={selectClass} value={filters.status} onChange={(e) => set('status', e.target.value)}>
            <option value="IN_SERVICE">All in service</option>
            <option value={AssetStatus.AVAILABLE}>Available</option>
            <option value={AssetStatus.ASSIGNED}>Assigned</option>
            <option value={AssetStatus.MAINTENANCE}>In repair</option>
          </select>
        )}
        {showMemory && (
          <>
            <FilterSelect label="RAM" allLabel="RAM" value={filters.ram} onChange={(v) => set('ram', v)} options={RAM} />
            <FilterSelect label="Disk" allLabel="Disk" value={filters.storage} onChange={(v) => set('storage', v)} options={DISK} />
          </>
        )}
        {showCompute && <FilterSelect label="CPU" allLabel="CPU" value={filters.cpu} onChange={(v) => set('cpu', v)} options={CPU} />}
        {showScreen && <FilterSelect label="Screen size" allLabel="All sizes" value={filters.screen} onChange={(v) => set('screen', v)} options={SCREEN} />}
        <DateRange label="Purchased" from={filters.from} to={filters.to} onFrom={(v) => set('from', v)} onTo={(v) => set('to', v)} />
        <select aria-label="Sort" className={selectClass} value={filters.sort} onChange={(e) => set('sort', e.target.value)}>
          <option value="newest">Newest added</option>
          <option value="oldest">Oldest added</option>
          <option value="purchase_desc">Newest purchase</option>
          <option value="purchase_asc">Oldest purchase</option>
        </select>
      </FilterBar>
      {badRange && <p className="text-sm text-rose-600 px-1">The start date is after the end date, so the date filter is off.</p>}
      <BulkBar count={sel.ids.length} onClear={sel.clear}>
        <button type="button" className={bulkButton} onClick={() => void scrapSelected()}>
          Scrap selected
        </button>
      </BulkBar>
      <LoadingBar show={loading} />
      {error && <ListError message={error} onRetry={reload} />}

      <div className="bg-surface rounded-2xl border border-line overflow-hidden shadow-sm">
        <div className="border-b border-line px-4 sm:px-6 py-3 flex flex-col md:flex-row gap-2 md:items-center md:justify-between">
          <span className="text-sm text-ink-2">Age, shown on the left edge</span>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-ink-3">
            {LEGEND.map(([c, l]) => (
              <span key={l} className="inline-flex items-center gap-1.5">
                <span className={`w-2.5 h-2.5 rounded-sm ${c}`} aria-hidden="true" /> {l}
              </span>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto mobile-stack-table-wrapper asset-mobile-table-wrapper">
          <table className="w-full text-left border-collapse mobile-stack-table asset-mobile-table">
            <thead className={theadClass}>
              <tr>
                <th className="px-4 sm:px-6 py-3">Device</th>
                <th className="px-4 sm:px-6 py-3">Serial and tag</th>
                <th className="px-4 sm:px-6 py-3">Specs</th>
                <th className="px-4 sm:px-6 py-3">Status</th>
                <th className="px-4 sm:px-6 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data && data.items.length === 0 ? (
                <EmptyRow colSpan={5} text={assigning ? 'No available devices of this type' : 'No devices match'} />
              ) : (
                data?.items.map((a) => (
                  <tr key={a.id} className="transition-colors hover:bg-subtle/60" data-testid="asset-row">
                    <td data-label="Device" className={`px-4 sm:px-6 py-3 border-l-[3px] ${ageTone(a.purchase_date)}`} title={a.purchase_date ? `Purchased ${formatDay(a.purchase_date)}` : 'Purchase date not recorded'}>
                      {scrappable.includes(a.id) && (
                        <span className="mr-2 align-middle">
                          <SelectBox label={`Select ${a.service_id}`} checked={sel.picked.has(a.id)} onChange={() => sel.toggle(a.id)} />
                        </span>
                      )}
                      <span className="text-xs text-ink-3">{a.category}</span>
                      <p className="text-sm font-medium text-ink">
                        {a.brand} {a.model}
                      </p>
                    </td>
                    <td data-label="Serial & Tag" className="px-4 sm:px-6 py-3">
                      <span className="block font-mono text-xs text-ink-2">{a.serial_number}</span>
                      <span className="tag mt-1">{a.service_id}</span>
                    </td>
                    <td data-label="Specifications" className="px-4 sm:px-6 py-3">
                      <p className="text-sm text-ink-2 max-w-[260px] truncate" title={a.specs}>
                        {a.specs || '—'}
                      </p>
                    </td>
                    <td data-label="Status" className="px-4 sm:px-6 py-3">
                      <StatusBadge status={a.status} />
                      {a.status === AssetStatus.ASSIGNED && a.last_assigned_to && <p className="text-xs text-ink-3 mt-1">{a.last_assigned_to}</p>}
                    </td>
                    <td data-label="Actions" className="px-4 sm:px-6 py-3 text-left md:text-right">
                      {assigning ? (
                        <button type="button" disabled={busy === a.id} onClick={() => void assign(a)} className={`${primaryButton} !min-h-9`}>
                          Assign
                        </button>
                      ) : (
                        <div className="flex justify-start md:justify-end gap-2 flex-wrap">
                          <button type="button" onClick={() => setViewing(a)} className={`${iconBtn} hover:text-ink hover:bg-subtle`} aria-label={`Details of ${a.service_id}`} title="Device details">
                            <Icons.Eye className="w-4 h-4" />
                          </button>
                          <button type="button" onClick={() => setEditing(a)} className={`${iconBtn} hover:text-ink hover:bg-subtle`} aria-label={`Edit ${a.service_id}`} title="Propose an edit">
                            <Icons.Edit className="w-4 h-4" />
                          </button>
                          {a.status === AssetStatus.AVAILABLE && (
                            <button type="button" disabled={busy === a.id} onClick={() => void act(a, () => actions.sendToRepair(a))} className={`${iconBtn} hover:text-amber-700 hover:border-amber-200 hover:bg-amber-50`} aria-label={`Send ${a.service_id} to repair`} title="Send to repair">
                              <Icons.Wrench className="w-4 h-4" />
                            </button>
                          )}
                          {a.status === AssetStatus.MAINTENANCE && (
                            <button type="button" disabled={busy === a.id} onClick={() => void act(a, () => actions.finishRepair(a))} className={`${iconBtn} text-emerald-600 hover:border-emerald-200 hover:bg-emerald-50`} aria-label={`Finish repair of ${a.service_id}`} title="Repair finished">
                              <Icons.Check className="w-4 h-4" />
                            </button>
                          )}
                          {isRoot && (
                            <button type="button" disabled={busy === a.id} onClick={() => void act(a, () => actions.scrap(a))} className={`${iconBtn} hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50`} aria-label={`Scrap ${a.service_id}`} title="Scrap">
                              <Icons.Trash className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      {data && <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} capped={data.capped} onPage={setPage} />}

      {viewing && <AssetProfileModal asset={viewing} onClose={() => setViewing(null)} />}
      {editing && <EditAssetModal asset={editing} onClose={() => setEditing(null)} />}
      {adding && <AddAssetModal onClose={() => setAdding(false)} onSaved={reload} />}
      {report && <ImportReportModal report={report} onClose={() => setReport(null)} />}
    </div>
  );
}
