import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ASSET_CATEGORIES, localToday, RequestStatus, RequestType, type AssetCategory, type EmployeeMe, type EmployeeRequestView } from '@nexus/shared/browser';
import { ApiError } from '../api/client';
import { employeePortal } from '../api/endpoints';
import { formatDay, typeLabel } from '../lib/format';
import { goHash } from '../state/useHash';
import { StatusBadge } from '../ui/bits';
import { useConfirm } from '../ui/Confirm';
import { ChangePassword } from './ChangePassword';
import { Icons } from '../ui/icons';
import { inputClass, labelClass, primaryButton, secondaryButton, selectClass } from '../ui/styles';
import { useToast } from '../ui/Toast';

interface Draft {
  type: RequestType;
  category: AssetCategory;
  reason: string;
  returnDate: string;
  replacementServiceId: string;
}
const EMPTY: Draft = { type: RequestType.PERMANENT, category: 'Laptop', reason: '', returnDate: '', replacementServiceId: '' };

// A sign-in link is used once; React's double effect in development must not spend it twice.
const spentTokens = new Set<string>();

function RequestForm({ initial, editingId, onDone, onCancel }: { initial: Draft; editingId?: string; onDone: () => void; onCancel?: () => void }) {
  const toast = useToast();
  const [d, setD] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErrors({});
    setFormError(null);
    const body = {
      type: d.type,
      category: d.category,
      reason: d.reason,
      returnDate: d.type === RequestType.TEMPORARY ? d.returnDate : null,
      replacementServiceId: d.type === RequestType.REPLACEMENT ? d.replacementServiceId : null,
    };
    try {
      if (editingId) {
        await employeePortal.edit(editingId, body);
        toast.success(`${editingId} was updated.`);
      } else {
        const r = await employeePortal.submit(body);
        toast.success(`Request sent: ${r.id}.`);
        setD(EMPTY);
      }
      onDone();
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fieldErrors());
        setFormError(err.message);
      } else setFormError('Could not send the request. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const fe = (k: string) => errors[k] && <p className="mt-1.5 text-sm text-rose-600">{errors[k]}</p>;
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-5" noValidate data-testid={editingId ? 'edit-request-form' : 'new-request-form'}>
      <div className="grid grid-cols-1 gap-5">
        <div>
          <label className={labelClass} htmlFor={`ep-cat-${editingId ?? 'new'}`}>Device type</label>
          <select id={`ep-cat-${editingId ?? 'new'}`} className={`${selectClass} w-full`} value={d.category} onChange={(e) => set('category', e.target.value as AssetCategory)}>
            {ASSET_CATEGORIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          {fe('category')}
        </div>
        <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-subtle border border-line" role="radiogroup" aria-label="Request type">
          {[RequestType.PERMANENT, RequestType.TEMPORARY, RequestType.REPLACEMENT].map((t) => (
            <button
              key={t}
              type="button"
              role="radio"
              aria-checked={d.type === t}
              onClick={() => set('type', t)}
              className={`min-h-10 sm:min-h-9 px-1 rounded-md text-[13px] sm:text-sm font-medium truncate transition-colors duration-150 ${d.type === t ? 'bg-surface text-ink shadow-sm ring-1 ring-line' : 'text-ink-3 hover:text-ink'}`}
            >
              {typeLabel(t)}
            </button>
          ))}
        </div>
      </div>
      {d.type === RequestType.TEMPORARY && (
        <div>
          <label className={labelClass} htmlFor={`ep-ret-${editingId ?? 'new'}`}>Return date</label>
          <input id={`ep-ret-${editingId ?? 'new'}`} type="date" className={inputClass} min={localToday()} value={d.returnDate} onChange={(e) => set('returnDate', e.target.value)} />
          {fe('returnDate')}
        </div>
      )}
      {d.type === RequestType.REPLACEMENT && (
        <div>
          <label className={labelClass} htmlFor={`ep-repl-${editingId ?? 'new'}`}>Asset tag or serial number of the device to replace</label>
          <input id={`ep-repl-${editingId ?? 'new'}`} maxLength={80} className={inputClass} value={d.replacementServiceId} onChange={(e) => set('replacementServiceId', e.target.value)} />
          {fe('replacementServiceId')}
        </div>
      )}
      <div>
        <label className={labelClass} htmlFor={`ep-reason-${editingId ?? 'new'}`}>Reason</label>
        <textarea id={`ep-reason-${editingId ?? 'new'}`} rows={3} maxLength={2000} className={inputClass} value={d.reason} onChange={(e) => set('reason', e.target.value)} />
        {fe('reason')}
      </div>
      {formError && (
        <p className="text-sm font-medium text-rose-600" role="alert">
          {formError}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={busy} className={primaryButton}>
          {busy ? 'Sending…' : editingId ? 'Save changes' : 'Send request'}
        </button>
        {onCancel && (
          <button type="button" className={secondaryButton} onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

/** Where a request is on its way to the desk. A stopped request (declined, cancelled) shows where it stopped. */
function Track({ r }: { r: EmployeeRequestView }) {
  const stopped = r.status === RequestStatus.REJECTED || r.status === RequestStatus.CANCELLED;
  const steps = stopped
    ? ['Sent', r.status === RequestStatus.REJECTED ? 'Declined' : 'Cancelled']
    : ['Sent', 'Approved', 'On your desk', ...(r.type === RequestType.TEMPORARY ? ['Returned'] : [])];
  const reached = { PENDING: 0, APPROVED: 1, ASSIGNED: 2, RETURNED: 3, REJECTED: 1, CANCELLED: 1 }[r.status];
  return (
    <ol className="mt-4 grid gap-2" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }} aria-label="Progress">
      {steps.map((label, i) => {
        const done = i <= reached;
        const bar = !done ? 'bg-line' : stopped && i === 1 ? (r.status === RequestStatus.REJECTED ? 'bg-rose-400' : 'bg-line-strong') : 'bg-accent';
        return (
          <li key={label} className="min-w-0">
            <span className={`block h-1.5 rounded-full ${bar}`} />
            <span className={`mt-2 block text-xs leading-4 ${done ? 'text-ink font-medium' : 'text-ink-3'}`} aria-current={i === reached ? 'step' : undefined}>
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function RequestCard({ r, onChanged }: { r: EmployeeRequestView; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const toast = useToast();
  const canCancel = r.status === RequestStatus.PENDING || r.status === RequestStatus.APPROVED;

  const cancel = async () => {
    const ok = await confirm({ title: 'Cancel request', danger: true, confirmLabel: 'Cancel request', message: `Cancel ${r.id}? You can send a new one later.` });
    if (!ok) return;
    setBusy(true);
    try {
      await employeePortal.cancel(r.id);
      toast.success(`${r.id} was cancelled.`);
      onChanged();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not cancel. Please try again.');
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="p-5 sm:p-6 rounded-2xl border border-line bg-surface shadow-sm" data-testid="my-request">
      <div className="flex flex-wrap justify-between items-start gap-3">
        <div className="min-w-0">
          <p className="text-[15px] font-semibold text-ink">
            {r.unit ? `${r.unit.brand} ${r.unit.model}` : (r.category ?? 'Device')}
          </p>
          <p className="text-sm text-ink-3 mt-0.5">
            {typeLabel(r.type)}, sent {formatDay(r.requested_at.slice(0, 10))}
          </p>
          <p className="mt-2 flex flex-wrap gap-1.5">
            <span className="tag">{r.id}</span>
            {r.unit && <span className="tag">{r.unit.service_id}</span>}
          </p>
        </div>
        <StatusBadge status={r.status} />
      </div>
      <Track r={r} />
      <p className="text-sm text-ink-2 mt-4 whitespace-pre-wrap break-words">{r.reason}</p>
      {r.return_date && <p className="text-sm text-ink-3 mt-1">Return by {formatDay(r.return_date)}</p>}
      {r.rejection_reason && <p className="text-sm text-rose-600 mt-1">{r.rejection_reason}</p>}
      {editing ? (
        <div className="mt-5">
          <RequestForm
            editingId={r.id}
            initial={{ type: r.type, category: (r.category ?? 'Laptop') as AssetCategory, reason: r.reason, returnDate: r.return_date ?? '', replacementServiceId: r.replacement_service_id ?? '' }}
            onDone={() => {
              setEditing(false);
              onChanged();
            }}
            onCancel={() => setEditing(false)}
          />
        </div>
      ) : (
        (r.status === RequestStatus.PENDING || canCancel) && (
          <div className="flex gap-2 mt-4">
            {r.status === RequestStatus.PENDING && (
              <button type="button" onClick={() => setEditing(true)} className={`${secondaryButton} !min-h-9`}>
                Edit
              </button>
            )}
            {canCancel && (
              <button type="button" disabled={busy} onClick={() => void cancel()} className={`${secondaryButton} !min-h-9 !text-rose-600 hover:!bg-rose-50 hover:!border-rose-200`}>
                Cancel request
              </button>
            )}
          </div>
        )
      )}
    </li>
  );
}

/** Where employees (Admins and Roots too) send requests and follow them. Sign-in is on the sign-in page. */
export function EmployeePortal({ token }: { token: string | null }) {
  const [me, setMe] = useState<EmployeeMe | null>(null);
  const [state, setState] = useState<'loading' | 'signed-out' | 'ready'>('loading');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const toast = useToast();
  const loadedOnce = useRef(false);
  // A spent or wrong link keeps its message here instead of jumping to the sign-in page.
  const linkFailed = useRef(false);
  const [changing, setChanging] = useState(false);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (token && !spentTokens.has(token)) {
        spentTokens.add(token);
        try {
          await employeePortal.useLink(token);
        } catch (err) {
          linkFailed.current = true;
          if (!cancelled) setLinkError(err instanceof ApiError ? err.message : 'That link did not work. Please sign in.');
        }
        // The token leaves the address bar and the history once it is used.
        goHash('/employee', true);
        return;
      }
      try {
        const data = await employeePortal.me();
        if (cancelled) return;
        setMe(data);
        setState('ready');
        loadedOnce.current = true;
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          if (loadedOnce.current) toast.info('Your sign-in has ended. Please sign in again.');
          setMe(null);
          setState('signed-out');
          if (!linkFailed.current) goHash('/sign-in', true);
        } else {
          setLinkError(err instanceof ApiError ? err.message : 'Could not load your requests.');
          setState('signed-out');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, attempt, toast]);

  const signOut = async () => {
    await employeePortal.signOut().catch(() => undefined);
    goHash('', true);
  };

  const count = (...st: RequestStatus[]) => me?.requests.filter((r) => st.includes(r.status)).length ?? 0;
  const open = count(RequestStatus.PENDING, RequestStatus.APPROVED);
  const figures = [
    { label: 'Open', value: open, note: `of ${me?.limits.maxOpen ?? 0} allowed` },
    { label: 'On your desk', value: count(RequestStatus.ASSIGNED), note: 'handed over' },
    { label: 'All time', value: me?.requests.length ?? 0, note: 'requests sent' },
  ];

  return (
    <div className="min-h-dvh bg-canvas">
      <section className="bg-brand-deep text-white">
        <header className="mx-auto max-w-6xl h-16 px-4 sm:px-6 flex items-center justify-between gap-2">
          <button type="button" onClick={() => goHash('', true)} className="flex items-center gap-3 min-w-0 rounded-lg" aria-label="Nexus Inventory home">
            <span className="w-9 h-9 rounded-lg bg-white/10 ring-1 ring-white/20 inline-flex items-center justify-center shrink-0">
              <Icons.Laptop className="w-[18px] h-[18px] text-brand-glow" />
            </span>
            <span className="text-sm sm:text-[15px] font-semibold whitespace-nowrap">Nexus Inventory</span>
          </button>
          {me && (
            <div className="flex items-center gap-1 sm:gap-2 shrink-0">
              <button type="button" onClick={() => setChanging(true)} className="min-h-10 px-2 sm:px-3 rounded-lg text-sm font-medium text-white/85 hover:text-white hover:bg-white/10 transition-colors duration-150">
                <span className="sm:hidden">Password</span>
                <span className="hidden sm:inline">Change password</span>
              </button>
              <button type="button" onClick={() => void signOut()} className="min-h-10 px-3 rounded-lg text-sm font-medium text-white ring-1 ring-white/30 hover:bg-white/10 transition-colors duration-150">
                Sign out
              </button>
            </div>
          )}
        </header>
        <div className="mx-auto max-w-6xl px-4 sm:px-6 pt-6 pb-8 sm:pt-8 sm:pb-10">
          <h1 className="text-[28px] leading-9 sm:text-[32px] sm:leading-10 font-semibold text-white">My requests</h1>
          <p className="mt-1 text-[15px] text-white/75">{me ? `${me.employee.name}, ${me.employee.employeeId}` : 'Loading your requests'}</p>
          {me && (
            <dl className="mt-6 grid grid-cols-3 gap-2 sm:gap-4 max-w-2xl">
              {figures.map((f) => (
                <div key={f.label} className="rounded-xl bg-white/[0.07] ring-1 ring-white/10 px-3 py-3 sm:px-5 sm:py-4 min-w-0">
                  <dt className="text-xs sm:text-sm text-white/70 truncate">{f.label}</dt>
                  <dd className="mt-1 text-2xl sm:text-[28px] leading-8 font-semibold tabular-nums text-white">{f.value}</dd>
                  <dd className="hidden sm:block text-xs text-white/60 mt-0.5">{f.note}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </section>

      <main className="mx-auto max-w-6xl px-4 sm:px-6 py-8 sm:py-10">
        {linkError && (
          <div className="mb-6 px-4 py-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg text-sm flex flex-wrap items-center justify-between gap-3" role="alert">
            <span>{linkError}</span>
            <button type="button" className={`${secondaryButton} !min-h-9`} onClick={() => goHash('/sign-in', true)}>
              Sign in
            </button>
          </div>
        )}
        {state === 'loading' && <p className="text-sm text-ink-3">Loading…</p>}
        {state === 'ready' && me && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
            <section className="lg:col-span-5 lg:order-2 lg:sticky lg:top-6 bg-surface rounded-2xl p-5 sm:p-6 border border-line shadow-sm" aria-labelledby="new-req">
              <h2 id="new-req" className="text-lg font-semibold text-ink">New request</h2>
              <p className="text-sm text-ink-3 mt-1 mb-5">
                {open >= me.limits.maxOpen ? `You have ${open} open, the most allowed. Cancel one or wait for it to close.` : `You have ${open} open of ${me.limits.maxOpen} allowed.`}
              </p>
              <RequestForm initial={EMPTY} onDone={reload} />
            </section>
            <section className="lg:col-span-7 lg:order-1 min-w-0" aria-labelledby="your-req">
              <h2 id="your-req" className="text-lg font-semibold text-ink mb-4">Your requests</h2>
              {me.requests.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-line-strong px-6 py-12 text-center">
                  <Icons.Clipboard className="w-6 h-6 mx-auto text-ink-3" />
                  <p className="mt-3 text-[15px] font-medium text-ink">Nothing sent yet</p>
                  <p className="mt-1 text-sm text-ink-3">Your requests show here with their progress.</p>
                </div>
              ) : (
                <ul className="space-y-4">
                  {me.requests.map((r) => (
                    <RequestCard key={r.id} r={r} onChanged={reload} />
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </main>
      {changing && <ChangePassword onClose={() => setChanging(false)} save={employeePortal.changePassword} />}
    </div>
  );
}
