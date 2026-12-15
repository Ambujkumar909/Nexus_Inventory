import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ASSET_CATEGORIES, localToday, RequestStatus, RequestType, type AssetCategory, type EmployeeMe, type EmployeeRequestView } from '@nexus/shared/browser';
import { ApiError } from '../api/client';
import { employeePortal } from '../api/endpoints';
import { formatDay } from '../lib/format';
import { goHash } from '../state/useHash';
import { StatusBadge } from '../ui/bits';
import { useConfirm } from '../ui/Confirm';
import { Icons } from '../ui/icons';
import { inputClass, labelClass, primaryButton, secondaryButton } from '../ui/styles';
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

  const fe = (k: string) => errors[k] && <p className="mt-2 px-1 text-xs font-bold text-rose-600">{errors[k]}</p>;
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-5" noValidate data-testid={editingId ? 'edit-request-form' : 'new-request-form'}>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
        <div>
          <label className={labelClass} htmlFor={`ep-cat-${editingId ?? 'new'}`}>Asset Category</label>
          <select id={`ep-cat-${editingId ?? 'new'}`} className={inputClass} value={d.category} onChange={(e) => set('category', e.target.value as AssetCategory)}>
            {ASSET_CATEGORIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          {fe('category')}
        </div>
        <div className="grid grid-cols-3 gap-2 self-end" role="radiogroup" aria-label="Request type">
          {[RequestType.PERMANENT, RequestType.TEMPORARY, RequestType.REPLACEMENT].map((t) => (
            <button
              key={t}
              type="button"
              role="radio"
              aria-checked={d.type === t}
              onClick={() => set('type', t)}
              className={`py-4 rounded-2xl text-[9px] font-black tracking-widest border ${d.type === t ? 'bg-[#2C2C2C] text-white border-[#2C2C2C]' : 'bg-white text-slate-400 border-[#EAE3D5]'}`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>
      {d.type === RequestType.TEMPORARY && (
        <div>
          <label className={labelClass} htmlFor={`ep-ret-${editingId ?? 'new'}`}>Return Date</label>
          <input id={`ep-ret-${editingId ?? 'new'}`} type="date" className={inputClass} min={localToday()} value={d.returnDate} onChange={(e) => set('returnDate', e.target.value)} />
          {fe('returnDate')}
        </div>
      )}
      {d.type === RequestType.REPLACEMENT && (
        <div>
          <label className={labelClass} htmlFor={`ep-repl-${editingId ?? 'new'}`}>Service Tag or Serial to Replace</label>
          <input id={`ep-repl-${editingId ?? 'new'}`} maxLength={80} className={inputClass} value={d.replacementServiceId} onChange={(e) => set('replacementServiceId', e.target.value)} />
          {fe('replacementServiceId')}
        </div>
      )}
      <div>
        <label className={labelClass} htmlFor={`ep-reason-${editingId ?? 'new'}`}>Why you need it</label>
        <textarea id={`ep-reason-${editingId ?? 'new'}`} rows={3} maxLength={2000} className={inputClass} value={d.reason} onChange={(e) => set('reason', e.target.value)} />
        {fe('reason')}
      </div>
      {formError && (
        <p className="text-sm font-bold text-rose-600" role="alert">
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
    <li className="p-5 rounded-3xl border border-[#EAE3D5] bg-white" data-testid="my-request">
      <div className="flex flex-wrap justify-between items-start gap-3">
        <div>
          <p className="font-mono text-sm font-black text-slate-900">{r.id}</p>
          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">
            {r.type}
            {r.category ? ` · ${r.category}` : ''} · sent {formatDay(r.requested_at.slice(0, 10))}
          </p>
        </div>
        <StatusBadge status={r.status} />
      </div>
      <p className="text-sm text-slate-600 mt-3 whitespace-pre-wrap break-words">{r.reason}</p>
      {r.unit && (
        <p className="text-xs font-bold text-slate-700 mt-3">
          Your unit: {r.unit.brand} {r.unit.model} <span className="font-mono text-slate-400">{r.unit.service_id}</span>
        </p>
      )}
      {r.return_date && <p className="text-xs font-bold text-slate-500 mt-1">Return by {formatDay(r.return_date)}</p>}
      {r.rejection_reason && <p className="text-xs font-bold text-rose-600 mt-1">{r.rejection_reason}</p>}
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
              <button type="button" onClick={() => setEditing(true)} className="px-4 py-2 bg-white border border-[#EAE3D5] rounded-xl text-[10px] font-black uppercase tracking-widest text-slate-700">
                Edit
              </button>
            )}
            {canCancel && (
              <button type="button" disabled={busy} onClick={() => void cancel()} className="px-4 py-2 bg-white border border-rose-200 rounded-xl text-[10px] font-black uppercase tracking-widest text-rose-600 disabled:opacity-40">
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
      <p className="text-sm font-bold text-slate-500">Sign in with your work email to send requests and see the ones you have sent. We email you a link; there is no password.</p>
      <div>
        <label className={labelClass} htmlFor="ep-email">Work email</label>
        <input id="ep-email" type="email" required autoComplete="email" maxLength={254} className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      {message && (
        <p className="p-4 bg-emerald-50 border border-emerald-100 text-emerald-700 rounded-2xl text-xs font-bold" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="p-4 bg-rose-50 border border-rose-100 text-rose-700 rounded-2xl text-xs font-bold" role="alert">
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
    <main className="min-h-screen bg-[#FDFBF7] p-6 md:p-12 lg:p-20">
      <div className="max-w-5xl mx-auto w-full space-y-10">
        <header className="flex justify-between items-center gap-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-[#2C2C2C] rounded-[20px] flex items-center justify-center text-white shadow-xl rotate-3">
              <Icons.Laptop className="w-7 h-7" />
            </div>
            <div>
              <h1 className="text-2xl md:text-3xl font-black text-slate-900 tracking-tight">My Requests</h1>
              <p className="text-slate-400 text-xs font-bold uppercase tracking-[0.3em] mt-1">{me ? `${me.employee.name} · ${me.employee.employeeId}` : 'Employee sign-in'}</p>
            </div>
          </div>
          <div className="flex gap-2">
            {me && (
              <button type="button" onClick={() => void signOut()} className={secondaryButton}>
                Sign out
              </button>
            )}
            <button type="button" onClick={() => goHash('', true)} className={secondaryButton}>
              Back
            </button>
          </div>
        </header>

        {linkError && (
          <p className="p-4 bg-rose-50 border border-rose-100 text-rose-700 rounded-2xl text-xs font-bold" role="alert">
            {linkError}
          </p>
        )}
        {state === 'loading' && <p className="text-xs font-black uppercase tracking-widest text-slate-300">Loading…</p>}
        {state === 'signed-out' && (
          <div className="bg-white rounded-[40px] p-8 md:p-12 border border-[#EAE3D5]">
            <AskForLink />
          </div>
        )}
        {state === 'ready' && me && (
          <>
            <section className="bg-white rounded-[40px] p-8 md:p-12 border border-[#EAE3D5]">
              <h2 className="text-2xl font-black text-slate-900 mb-2">New request</h2>
              <p className="text-xs font-bold text-slate-400 mb-6">
                You have {open} open of {me.limits.maxOpen} allowed.
              </p>
              <RequestForm initial={EMPTY} onDone={reload} />
            </section>
            <section>
              <h2 className="text-2xl font-black text-slate-900 mb-4">Your requests</h2>
              {me.requests.length === 0 ? (
                <p className="text-xs font-black uppercase tracking-widest text-slate-300">Nothing sent yet</p>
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
      </div>
    </main>
  );
}
