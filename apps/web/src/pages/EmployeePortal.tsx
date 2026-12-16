import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ASSET_CATEGORIES, localToday, RequestStatus, RequestType, type AssetCategory, type EmployeeMe, type EmployeeRequestView } from '@nexus/shared/browser';
import { ApiError } from '../api/client';
import { employeePortal } from '../api/endpoints';
import { formatDay, typeLabel } from '../lib/format';
import { goHash } from '../state/useHash';
import { StatusBadge } from '../ui/bits';
import { useConfirm } from '../ui/Confirm';
import { BrandMark } from '../layout/Layout';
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
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
        <div>
          <label className={labelClass} htmlFor={`ep-cat-${editingId ?? 'new'}`}>Device type</label>
          <select id={`ep-cat-${editingId ?? 'new'}`} className={`${selectClass} w-full`} value={d.category} onChange={(e) => set('category', e.target.value as AssetCategory)}>
            {ASSET_CATEGORIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          {fe('category')}
        </div>
        <div className="grid grid-cols-3 gap-1 p-1 self-end rounded-lg bg-subtle border border-line" role="radiogroup" aria-label="Request type">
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
    <li className="p-4 sm:p-5 rounded-xl border border-line bg-surface shadow-sm" data-testid="my-request">
      <div className="flex flex-wrap justify-between items-start gap-3">
        <div>
          <p className="font-mono text-sm font-medium text-ink">{r.id}</p>
          <p className="text-xs text-ink-3 mt-1">
            {typeLabel(r.type)}
            {r.category ? ` · ${r.category}` : ''} · sent {formatDay(r.requested_at.slice(0, 10))}
          </p>
        </div>
        <StatusBadge status={r.status} />
      </div>
      <p className="text-sm text-ink-2 mt-3 whitespace-pre-wrap break-words">{r.reason}</p>
      {r.unit && (
        <p className="text-sm text-ink-2 mt-3">
          Your unit: {r.unit.brand} {r.unit.model} <span className="tag">{r.unit.service_id}</span>
        </p>
      )}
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

function AskForLink() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setMessage((await employeePortal.askForLink(email)).message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send the link. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-5 max-w-md" data-testid="ask-for-link">
      <p className="text-sm text-ink-2">Sign in with your work email to send requests and see the ones you have sent. We email you a link; there is no password.</p>
      <div>
        <label className={labelClass} htmlFor="ep-email">Work email</label>
        <input id="ep-email" type="email" required autoComplete="email" maxLength={254} className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      {message && (
        <p className="px-4 py-3 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-lg text-sm" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="px-4 py-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg text-sm" role="alert">
          {error}
        </p>
      )}
      <button type="submit" disabled={busy} className={primaryButton}>
        {busy ? 'Sending…' : 'Email me a sign-in link'}
      </button>
    </form>
  );
}

/** Where employees sign in with an emailed link and manage their own requests. */
export function EmployeePortal({ token }: { token: string | null }) {
  const [me, setMe] = useState<EmployeeMe | null>(null);
  const [state, setState] = useState<'loading' | 'signed-out' | 'ready'>('loading');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const toast = useToast();
  const loadedOnce = useRef(false);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (token && !spentTokens.has(token)) {
        spentTokens.add(token);
        try {
          await employeePortal.useLink(token);
        } catch (err) {
          if (!cancelled) setLinkError(err instanceof ApiError ? err.message : 'That link did not work. Ask for a new one.');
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
          if (loadedOnce.current) toast.info('Your sign-in has ended. Ask for a new link.');
          setMe(null);
          setState('signed-out');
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
    setMe(null);
    setState('signed-out');
  };

  const open = me?.requests.filter((r) => r.status === RequestStatus.PENDING || r.status === RequestStatus.APPROVED).length ?? 0;

  return (
    <div className="min-h-dvh bg-canvas">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto max-w-4xl h-16 px-3 sm:px-6 flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <BrandMark />
            <div className="min-w-0">
              <p className="text-sm sm:text-[15px] font-semibold text-ink leading-5 whitespace-nowrap">Nexus Inventory</p>
              <p className="hidden sm:block text-xs text-ink-3 leading-4">Employee portal</p>
            </div>
          </div>
          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            {me && (
              <button type="button" onClick={() => void signOut()} className="min-h-10 px-2 sm:px-3 rounded-lg text-sm font-medium text-ink-2 hover:bg-subtle hover:text-ink transition-colors duration-150">
                Sign out
              </button>
            )}
            <button type="button" onClick={() => goHash('', true)} className={`${secondaryButton} !min-h-10 !px-3`}>
              Back
            </button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-4xl px-4 sm:px-6 py-8 sm:py-10 space-y-6">
        <div>
          <h1 className="text-[28px] leading-9 font-semibold text-ink">My requests</h1>
          <p className="mt-1 text-[15px] text-ink-2">{me ? `${me.employee.name}, ${me.employee.employeeId}` : 'Employee sign-in'}</p>
        </div>

        {linkError && (
          <p className="px-4 py-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg text-sm" role="alert">
            {linkError}
          </p>
        )}
        {state === 'loading' && <p className="text-sm text-ink-3">Loading…</p>}
        {state === 'signed-out' && (
          <div className="bg-surface rounded-2xl p-5 sm:p-8 border border-line shadow-sm">
            <AskForLink />
          </div>
        )}
        {state === 'ready' && me && (
          <>
            <section className="bg-surface rounded-2xl p-5 sm:p-8 border border-line shadow-sm">
              <h2 className="text-lg font-semibold text-ink">New request</h2>
              <p className="text-sm text-ink-3 mt-1 mb-5">
                You have {open} open of {me.limits.maxOpen} allowed.
              </p>
              <RequestForm initial={EMPTY} onDone={reload} />
            </section>
            <section>
              <h2 className="text-lg font-semibold text-ink mb-3">Your requests</h2>
              {me.requests.length === 0 ? (
                <p className="text-sm text-ink-3">Nothing sent yet</p>
              ) : (
                <ul className="space-y-3">
                  {me.requests.map((r) => (
                    <RequestCard key={r.id} r={r} onChanged={reload} />
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
