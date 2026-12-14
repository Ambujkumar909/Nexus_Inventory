import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { OffboardingDto, OffboardingItem } from '@nexus/shared/browser';
import { ApiError } from '../api/client';
import { offboardings } from '../api/endpoints';
import { formatDateTime, formatDay } from '../lib/format';
import { useLiveVersion } from '../state/live';
import { useSession } from '../state/session';
import { useFilters, usePaged } from '../state/usePaged';
import { AssetLabel, EmptyRow, FilterBar, FilterSelect, ListError, LoadingBar, PageHeader, Pagination, StatusBadge } from '../ui/bits';
import { useConfirm } from '../ui/Confirm';
import { Icons } from '../ui/icons';
import { Modal } from '../ui/Modal';
import { dangerButton, inputClass, labelClass, primaryButton, secondaryButton, tableWrap, theadClass } from '../ui/styles';
import { useToast } from '../ui/Toast';
import { useRequestActions, useRunner } from './useActions';

const PAGE_SIZE = 50;
const STATE_TONE: Record<OffboardingItem['state'], string> = {
  OUT: 'bg-amber-50 text-amber-700 border-amber-200',
  RETURNED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  LOST: 'bg-rose-50 text-rose-700 border-rose-200',
};
const STATE_LABEL: Record<OffboardingItem['state'], string> = { OUT: 'Still out', RETURNED: 'Returned', LOST: 'Lost' };

function StartForm({ onClose, onStarted }: { onClose: () => void; onStarted: (o: OffboardingDto) => void }) {
  const toast = useToast();
  const [v, setV] = useState({ employeeId: '', name: '', lastDay: '', note: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof v, value: string) => setV((x) => ({ ...x, [k]: value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrors({});
    try {
      const r = await offboardings.start({ employeeId: v.employeeId, name: v.name || undefined, lastDay: v.lastDay || undefined, note: v.note || undefined });
      toast.success(`Offboarding started for ${r.offboarding.employee_name}.`);
      if (r.rejected.length) toast.info(`${r.rejected.length} open request${r.rejected.length === 1 ? ' was' : 's were'} closed.`);
      onStarted(r.offboarding);
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fieldErrors());
        toast.error(err.message);
      } else toast.error('Something went wrong. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Start offboarding"
      subtitle="Collect everything before someone leaves"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={secondaryButton} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="offboard-form" className={primaryButton} disabled={saving}>
            {saving ? 'Starting…' : 'Start'}
          </button>
        </>
      }
    >
      <form id="offboard-form" onSubmit={(e) => void submit(e)} className="grid grid-cols-1 sm:grid-cols-2 gap-5">
        <div>
          <label className={labelClass} htmlFor="off-id">Employee ID</label>
          <input id="off-id" required maxLength={40} className={inputClass} value={v.employeeId} onChange={(e) => set('employeeId', e.target.value)} />
          {errors.employeeId && <p className="mt-2 px-1 text-xs font-bold text-rose-600">{errors.employeeId}</p>}
        </div>
        <div>
          <label className={labelClass} htmlFor="off-name">Name (if not in the directory)</label>
          <input id="off-name" maxLength={120} className={inputClass} value={v.name} onChange={(e) => set('name', e.target.value)} />
        </div>
        <div>
          <label className={labelClass} htmlFor="off-day">Last day (optional)</label>
          <input id="off-day" type="date" className={inputClass} value={v.lastDay} onChange={(e) => set('lastDay', e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <label className={labelClass} htmlFor="off-note">Note (optional)</label>
          <textarea id="off-note" maxLength={500} rows={2} className={inputClass} value={v.note} onChange={(e) => set('note', e.target.value)} />
        </div>
        <p className="sm:col-span-2 text-[11px] font-bold text-slate-500">
          Their pending and approved requests are closed, and nothing new can be requested, approved or handed to them while this is open.
        </p>
      </form>
    </Modal>
  );
}

function Detail({ id, onClose }: { id: string; onClose: () => void }) {
  const { isRoot } = useSession();
  const version = useLiveVersion('offboardings', 'asset_requests', 'assets');
  const [data, setData] = useState<{ offboarding: OffboardingDto; items: OffboardingItem[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nudge, setNudge] = useState(0);
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const run = useRunner();
  const { acceptReturn } = useRequestActions();

  useEffect(() => {
    let cancelled = false;
    offboardings
      .get(id)
      .then((d) => !cancelled && setData(d))
      .catch((e: unknown) => !cancelled && setError(e instanceof ApiError ? e.message : 'Could not load this offboarding.'));
    return () => {
      cancelled = true;
    };
  }, [id, version, nudge]);

  const act = async (work: () => Promise<boolean>) => {
    setBusy(true);
    try {
      if (await work()) setNudge((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

  const o = data?.offboarding;
  const open = o?.status === 'OPEN';
  const outCount = data?.items.filter((i) => i.state === 'OUT').length ?? 0;

  const markLost = (item: OffboardingItem) =>
    act(async () => {
      const ok = await confirm({
        title: 'Mark as lost',
        danger: true,
        confirmLabel: 'Mark as lost',
        message: `Close the loan for ${item.unit?.service_id ?? 'this unit'} and scrap the unit as lost? This can't be undone.`,
        input: { label: 'What happened', required: true, multiline: true },
      });
      if (!ok || !o) return false;
      return run(() => offboardings.markLost(o.id, item.request_id, ok.text), 'Marked as lost.');
    });

  const takeReturn = (item: OffboardingItem) =>
    act(async () => {
      if (!o) return false;
      return acceptReturn({ id: item.request_id, employee_name: o.employee_name, asset: item.unit } as unknown as Parameters<typeof acceptReturn>[0]);
    });

  const complete = () =>
    act(async () => {
      if (!o) return false;
      const ok = await confirm({ title: 'Complete offboarding', confirmLabel: 'Complete', message: `Everything is back. Close this and mark ${o.employee_name} as left in the directory?` });
      if (!ok) return false;
      return run(() => offboardings.complete(o.id), `Offboarding for ${o.employee_name} is complete.`);
    });

  const cancel = () =>
    act(async () => {
      if (!o) return false;
      const ok = await confirm({ title: 'Cancel offboarding', danger: true, confirmLabel: 'Cancel offboarding', message: `Stop offboarding ${o.employee_name}? They can ask for units again. Requests already closed stay closed.` });
      if (!ok) return false;
      return run(() => offboardings.cancel(o.id), 'Offboarding cancelled.');
    });

  return (
    <Modal
      title={o ? `Offboarding ${o.employee_name}` : 'Offboarding'}
      subtitle={o ? `${o.employee_id} · ${o.status}` : ''}
      wide
      onClose={onClose}
      footer={
        <>
          {isRoot && open && (
            <>
              <button type="button" className={dangerButton} disabled={busy} onClick={() => void cancel()}>
                Cancel offboarding
              </button>
              <button type="button" className={primaryButton} disabled={busy || outCount > 0} onClick={() => void complete()} title={outCount ? 'Take every return or mark it lost first' : undefined}>
                Complete
              </button>
            </>
          )}
          <button type="button" className={secondaryButton} onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      {error && <p className="text-xs font-bold text-rose-600">{error}</p>}
      {!data && !error && <LoadingBar show />}
      {o && data && (
        <div className="space-y-5" data-testid="offboarding-detail">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 p-5 bg-slate-50 rounded-2xl border border-slate-100 text-xs font-bold text-slate-700">
            <div>
              <p className="text-[9px] font-black uppercase text-slate-400 tracking-widest mb-1">Last day</p>
              {formatDay(o.last_day)}
            </div>
            <div>
              <p className="text-[9px] font-black uppercase text-slate-400 tracking-widest mb-1">Started</p>
              {formatDateTime(o.started_at)}
              <span className="block text-slate-400">{o.started_by_name}</span>
            </div>
            <div>
              <p className="text-[9px] font-black uppercase text-slate-400 tracking-widest mb-1">Still out</p>
              {outCount}
            </div>
            <div>
              <p className="text-[9px] font-black uppercase text-slate-400 tracking-widest mb-1">Closed</p>
              {o.closed_at ? formatDateTime(o.closed_at) : '—'}
              {o.closed_by_name && <span className="block text-slate-400">{o.closed_by_name}</span>}
            </div>
          </div>
          {o.note && <p className="text-sm text-slate-600 whitespace-pre-wrap">{o.note}</p>}
          <h4 className="text-[10px] font-black uppercase tracking-widest text-slate-400">Checklist</h4>
          {data.items.length === 0 && <p className="text-xs font-bold text-slate-400">This person holds no units.</p>}
          <ul className="space-y-2">
            {data.items.map((item) => (
              <li key={item.request_id} className="p-4 rounded-xl border border-[#EAE3D5] flex flex-wrap items-center justify-between gap-3" data-testid="checklist-item">
                <div className="min-w-0">
                  <AssetLabel asset={item.unit} />
                  {item.accessories.length > 0 && <p className="text-[10px] font-bold text-slate-500 mt-1">With: {item.accessories.map((a) => `${a.category} ${a.service_id}`).join(', ')}</p>}
                  <p className="text-[9px] font-mono text-slate-400 mt-1">{item.request_id}</p>
                  {item.return_note && <p className="text-[10px] font-bold text-slate-500 mt-1">{item.return_note}</p>}
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${STATE_TONE[item.state]}`}>{STATE_LABEL[item.state]}</span>
                  {open && item.state === 'OUT' && (
                    <>
                      <button type="button" disabled={busy} onClick={() => void takeReturn(item)} className="px-3 py-1.5 bg-[#2C2C2C] text-white rounded-lg text-[9px] font-black uppercase tracking-widest disabled:opacity-40">
                        Take return
                      </button>
                      {isRoot && (
                        <button type="button" disabled={busy} onClick={() => void markLost(item)} className="px-3 py-1.5 bg-white border border-rose-200 text-rose-600 rounded-lg text-[9px] font-black uppercase tracking-widest disabled:opacity-40">
                          Mark lost
                        </button>
                      )}
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}

/** People who are leaving, and the units still to collect from them. */
export default function Offboarding() {
  const { isRoot } = useSession();
  const version = useLiveVersion('offboardings', 'asset_requests');
  const { filters, set, page, setPage } = useFilters({ status: 'OPEN' });
  const query = useMemo(() => ({ status: filters.status, page, pageSize: PAGE_SIZE }), [filters.status, page]);
  const { data, loading, error, reload } = usePaged(offboardings.list, query, version);
  const [starting, setStarting] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader
        title="Offboarding"
        subtitle="Get every unit back before someone leaves"
        actions={
          isRoot && (
            <button type="button" className={primaryButton} onClick={() => setStarting(true)}>
              <Icons.Plus className="w-4 h-4" /> Start offboarding
            </button>
          )
        }
      />
      <FilterBar>
        <FilterSelect
          label="Status"
          allLabel="All"
          value={filters.status}
          onChange={(v) => set('status', v)}
          options={[
            { value: 'OPEN', label: 'Open' },
            { value: 'COMPLETED', label: 'Completed' },
            { value: 'CANCELLED', label: 'Cancelled' },
          ]}
        />
      </FilterBar>
      <LoadingBar show={loading} />
      {error && <ListError message={error} onRetry={reload} />}
      <div className={tableWrap}>
        <table className="w-full text-left mobile-stack-table">
          <thead className={theadClass}>
            <tr>
              <th className="px-6 py-4">Person</th>
              <th className="px-6 py-4">Last day</th>
              <th className="px-6 py-4">Still out</th>
              <th className="px-6 py-4">Status</th>
              <th className="px-6 py-4 text-right">Control</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EAE3D5]">
            {data && data.items.length === 0 ? (
              <EmptyRow colSpan={5} text="No offboardings" />
            ) : (
              data?.items.map((o) => (
                <tr key={o.id} className="hover:bg-slate-50" data-testid="offboarding-row">
                  <td data-label="Person" className="px-6 py-4">
                    <p className="font-bold text-xs text-slate-900">{o.employee_name}</p>
                    <p className="text-[9px] font-mono text-slate-400">{o.employee_id}</p>
                  </td>
                  <td data-label="Last day" className="px-6 py-4 text-xs font-bold text-slate-600">{formatDay(o.last_day)}</td>
                  <td data-label="Still out" className="px-6 py-4 text-xs font-black text-slate-700">{o.status === 'OPEN' ? (o.open_items ?? 0) : '—'}</td>
                  <td data-label="Status" className="px-6 py-4">
                    <StatusBadge status={o.status} />
                  </td>
                  <td data-label="Control" className="px-6 py-4 text-left md:text-right">
                    <button type="button" onClick={() => setViewing(o.id)} className="px-3 py-1.5 bg-white border border-[#EAE3D5] text-slate-700 rounded-lg text-[9px] font-black uppercase tracking-widest">
                      Open checklist
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {data && <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} capped={data.capped} onPage={setPage} />}
      {starting && (
        <StartForm
          onClose={() => setStarting(false)}
          onStarted={(o) => {
            setStarting(false);
            setViewing(o.id);
            reload();
          }}
        />
      )}
      {viewing && <Detail id={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}
