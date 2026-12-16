import { useState, type FormEvent } from 'react';
import { ASSET_CATEGORIES, RequestType, localToday, type AssetCategory, type TrackResult } from '@nexus/shared/browser';
import { ApiError } from '../api/client';
import { publicApi } from '../api/endpoints';
import { formatDay, typeLabel } from '../lib/format';
import { goHash } from '../state/useHash';
import { StatusBadge } from '../ui/bits';
import { Icons } from '../ui/icons';
import { inputClass, labelClass, primaryButton, secondaryButton, selectClass } from '../ui/styles';

const EMPTY = { employeeId: '', name: '', email: '', type: RequestType.PERMANENT as RequestType, category: 'Laptop' as AssetCategory, reason: '', returnDate: '', replacementServiceId: '' };

function oneYearFromToday(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 1);
  return localToday(d);
}

export function PublicPortal({ onAdmin }: { onAdmin: () => void }) {
  const [form, setForm] = useState(EMPTY);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<string | null>(null);

  const [track, setTrack] = useState({ requestId: '', employeeId: '' });
  const [tracking, setTracking] = useState(false);
  const [tracked, setTracked] = useState<TrackResult | null>(null);
  const [trackError, setTrackError] = useState<string | null>(null);

  const set = <K extends keyof typeof EMPTY>(k: K, v: (typeof EMPTY)[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    setErrors((e) => ({ ...e, [k]: '' }));
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setFormError(null);
    setErrors({});
    try {
      const body = {
        employeeId: form.employeeId,
        name: form.name,
        email: form.email,
        type: form.type,
        category: form.category,
        reason: form.reason,
        returnDate: form.type === RequestType.TEMPORARY ? form.returnDate : null,
        replacementServiceId: form.type === RequestType.REPLACEMENT ? form.replacementServiceId : null,
      };
      const r = await publicApi.submitRequest(body);
      setSubmitted(r.id);
      // Pre-fill tracking with the new request, so the employee can check it straight away.
      setTrack({ requestId: r.id, employeeId: form.employeeId });
      setForm(EMPTY);
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fieldErrors());
        setFormError(err.message);
      } else setFormError('Could not send the request. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  // One tracking path: request ID plus employee ID, checked on the server (issue L3, decision 1).
  async function doTrack(e: FormEvent) {
    e.preventDefault();
    if (tracking) return;
    setTracking(true);
    setTrackError(null);
    setTracked(null);
    try {
      setTracked((await publicApi.track(track.requestId.trim(), track.employeeId.trim())).request);
    } catch (err) {
      setTrackError(err instanceof ApiError ? err.message : 'Could not check the request.');
    } finally {
      setTracking(false);
    }
  }

  const fieldError = (k: string) => errors[k] && <p className="mt-1.5 text-sm text-rose-600">{errors[k]}</p>;
  const trackInput = `${inputClass}`;

  return (
    <div className="min-h-dvh bg-canvas">
      <header className="bg-brand-deep text-white">
        <div className="mx-auto max-w-6xl h-16 px-3 sm:px-6 flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-lg bg-white/10 ring-1 ring-white/20 inline-flex items-center justify-center shrink-0">
              <Icons.Laptop className="w-[18px] h-[18px] text-brand-glow" />
            </span>
            <div className="min-w-0">
              <p className="text-sm sm:text-[15px] font-semibold leading-5 whitespace-nowrap">Nexus Inventory</p>
              <p className="hidden sm:block text-xs text-white/70 leading-4">IT asset management</p>
            </div>
          </div>
          <div className="flex items-center gap-0.5 sm:gap-2 shrink-0">
            <button type="button" onClick={onAdmin} className="min-h-10 px-2 sm:px-3 rounded-lg text-sm font-medium text-white/85 hover:bg-white/10 hover:text-white transition-colors duration-150">
              Staff sign in
            </button>
            <button type="button" onClick={() => goHash('/employee')} className="inline-flex items-center min-h-10 px-3 rounded-lg text-sm font-medium bg-white text-brand-deep hover:bg-brand-glow transition-colors duration-150">
              My requests
            </button>
          </div>
        </div>
        <div className="mx-auto max-w-6xl px-4 sm:px-6 pt-6 sm:pt-10 pb-20 sm:pb-24">
          <h1 className="text-[28px] leading-9 sm:text-[36px] sm:leading-[44px] font-semibold text-white">Request a device</h1>
          <p className="mt-2 max-w-xl text-[15px] leading-6 text-white/75">Ask IT for a laptop, phone, monitor or accessory. You get a request ID to follow it.</p>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 sm:px-6 -mt-14 sm:-mt-16 pb-12">

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
          <section className="lg:col-span-7 bg-surface rounded-2xl border border-line shadow-sm p-5 sm:p-8">
            {submitted && (
              <div className="mb-6 flex gap-3 p-4 rounded-xl bg-emerald-50 border border-emerald-200" role="status" data-testid="request-submitted">
                <Icons.Check className="w-5 h-5 mt-0.5 shrink-0 text-emerald-600" />
                <div>
                  <p className="text-sm font-medium text-emerald-800">
                    Request sent. Your request ID is <span className="font-mono">{submitted}</span>.
                  </p>
                  <p className="text-sm text-emerald-700 mt-0.5">Keep it: you need it with your employee ID to track the request.</p>
                </div>
              </div>
            )}

            <form onSubmit={submit} className="space-y-5" noValidate aria-label="Request a device">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                <div>
                  <label className={labelClass} htmlFor="pr-emp">Employee ID</label>
                  <input id="pr-emp" required maxLength={40} autoComplete="off" className={inputClass} value={form.employeeId} onChange={(e) => set('employeeId', e.target.value)} />
                  {fieldError('employeeId')}
                </div>
                <div>
                  <label className={labelClass} htmlFor="pr-name">Name</label>
                  <input id="pr-name" required maxLength={120} autoComplete="name" className={inputClass} value={form.name} onChange={(e) => set('name', e.target.value)} />
                  {fieldError('name')}
                </div>
                <div>
                  <label className={labelClass} htmlFor="pr-email">Work email</label>
                  <input id="pr-email" required type="email" maxLength={254} autoComplete="email" className={inputClass} value={form.email} onChange={(e) => set('email', e.target.value)} />
                  {fieldError('email')}
                </div>
                <div>
                  <label className={labelClass} htmlFor="pr-cat">Device type</label>
                  <select id="pr-cat" className={`${selectClass} w-full`} value={form.category} onChange={(e) => set('category', e.target.value as AssetCategory)}>
                    {ASSET_CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                  {fieldError('category')}
                </div>
              </div>

              <div>
                <p className={labelClass} id="pr-type-label">Request type</p>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-subtle border border-line" role="radiogroup" aria-labelledby="pr-type-label" aria-label="Request type">
                  {[RequestType.PERMANENT, RequestType.TEMPORARY, RequestType.REPLACEMENT].map((t) => (
                    <button
                      key={t}
                      type="button"
                      role="radio"
                      aria-checked={form.type === t}
                      onClick={() => set('type', t)}
                      className={`min-h-10 sm:min-h-9 px-1 rounded-md text-[13px] sm:text-sm font-medium truncate transition-colors duration-150 ${
                        form.type === t ? 'bg-surface text-ink shadow-sm ring-1 ring-line' : 'text-ink-3 hover:text-ink'
                      }`}
                    >
                      {typeLabel(t)}
                    </button>
                  ))}
                </div>
              </div>

              {form.type === RequestType.REPLACEMENT && (
                <div className="animate-fadeIn">
                  <label className={labelClass} htmlFor="pr-repl">Asset tag or serial number of the device to replace</label>
                  <input id="pr-repl" required maxLength={80} className={`${inputClass} font-mono`} value={form.replacementServiceId} onChange={(e) => set('replacementServiceId', e.target.value)} />
                  {fieldError('replacementServiceId')}
                </div>
              )}

              {form.type === RequestType.TEMPORARY && (
                <div className="animate-fadeIn">
                  <label className={labelClass} htmlFor="pr-ret">Return date</label>
                  <input id="pr-ret" type="date" required className={inputClass} value={form.returnDate} min={localToday()} max={oneYearFromToday()} onChange={(e) => set('returnDate', e.target.value)} />
                  {fieldError('returnDate')}
                </div>
              )}

              <div>
                <label className={labelClass} htmlFor="pr-reason">Reason</label>
                <textarea id="pr-reason" required rows={4} maxLength={2000} className={`${inputClass} resize-y`} value={form.reason} onChange={(e) => set('reason', e.target.value)} />
                {fieldError('reason')}
              </div>

              {formError && (
                <p className="text-sm text-rose-600" role="alert">
                  {formError}
                </p>
              )}

              <button type="submit" disabled={submitting} className={`${primaryButton} w-full sm:w-auto sm:min-w-40`}>
                {submitting ? 'Sending…' : 'Send request'}
              </button>
            </form>
          </section>

          <aside className="lg:col-span-5 lg:sticky lg:top-6 bg-surface rounded-2xl border border-line shadow-sm p-5 sm:p-6">
            <h2 className="text-lg font-semibold text-ink">Track a request</h2>
            <p className="mt-1 text-sm text-ink-3">Enter the request ID you were given and your employee ID.</p>
            <form onSubmit={doTrack} className="mt-5 space-y-3" aria-label="Track a request">
              <input
                aria-label="Request ID"
                placeholder="Request ID (REQ-…)"
                maxLength={40}
                className={`${trackInput} font-mono`}
                value={track.requestId}
                onChange={(e) => setTrack((t) => ({ ...t, requestId: e.target.value }))}
              />
              <input
                aria-label="Employee ID"
                placeholder="Employee ID"
                maxLength={40}
                className={trackInput}
                value={track.employeeId}
                onChange={(e) => setTrack((t) => ({ ...t, employeeId: e.target.value }))}
              />
              <button type="submit" disabled={tracking || !track.requestId.trim() || !track.employeeId.trim()} className={`${secondaryButton} w-full`}>
                {tracking ? 'Checking…' : 'Track'}
              </button>
            </form>

            <div className="mt-5">
              {tracked ? (
                <div className="p-4 rounded-xl border border-line bg-subtle animate-fadeIn" data-testid="tracked-request">
                  <div className="flex justify-between items-center gap-3 mb-3">
                    <h3 className="font-mono text-[15px] font-medium text-ink">{tracked.id}</h3>
                    <StatusBadge status={tracked.status} />
                  </div>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                    <dt className="text-ink-3">Requested by</dt>
                    <dd className="text-ink">{tracked.first_name}</dd>
                    <dt className="text-ink-3">Type</dt>
                    <dd className="text-ink">
                      {typeLabel(tracked.type)}
                      {tracked.category ? `, ${tracked.category}` : ''}
                    </dd>
                    <dt className="text-ink-3">Sent</dt>
                    <dd className="text-ink tabular-nums">{formatDay(tracked.requested_at.slice(0, 10))}</dd>
                    {tracked.return_date && (
                      <>
                        <dt className="text-ink-3">Return by</dt>
                        <dd className="text-ink tabular-nums">{formatDay(tracked.return_date)}</dd>
                      </>
                    )}
                  </dl>
                </div>
              ) : trackError ? (
                <div className="flex gap-3 p-4 rounded-xl border border-rose-200 bg-rose-50" role="alert">
                  <Icons.Alert className="w-5 h-5 mt-0.5 shrink-0 text-rose-600" />
                  <div>
                    <p className="text-sm font-medium text-rose-700">Not found</p>
                    <p className="text-sm text-rose-700 mt-0.5">{trackError}</p>
                  </div>
                </div>
              ) : (
                <div className="py-8 px-4 text-center text-sm text-ink-3 border border-dashed border-line-strong rounded-xl">No request shown</div>
              )}
            </div>
          </aside>
        </div>
      </main>
    </div>
  );
}
