import { useState, type FormEvent } from 'react';
import { ASSET_CATEGORIES, RequestType, localToday, type AssetCategory, type TrackResult } from '@nexus/shared/browser';
import { ApiError } from '../api/client';
import { publicApi } from '../api/endpoints';
import { formatDay } from '../lib/format';
import { goHash } from '../state/useHash';
import { StatusBadge } from '../ui/bits';
import { Icons } from '../ui/icons';
import { inputClass, labelClass } from '../ui/styles';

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

  const fieldError = (k: string) => errors[k] && <p className="mt-2 px-1 text-xs font-bold text-rose-600">{errors[k]}</p>;

  return (
    <main className="min-h-screen bg-[#FDFBF7] p-6 md:p-8 lg:p-20 flex flex-col">
      <div className="max-w-7xl mx-auto w-full">
        <header className="flex justify-between items-center gap-4 mb-12 md:mb-24">
          <div className="flex items-center gap-4 md:gap-6">
            <div className="w-12 h-12 md:w-16 md:h-16 bg-[#2C2C2C] rounded-[24px] flex items-center justify-center text-white shadow-2xl rotate-3">
              <Icons.Laptop className="w-7 h-7 md:w-9 md:h-9" />
            </div>
            <div>
              <h1 className="text-2xl md:text-3xl font-black text-slate-900 tracking-tight">Nexus IT</h1>
              <p className="text-slate-400 text-xs font-bold uppercase tracking-[0.3em] mt-1">Resource Planning</p>
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-3">
            <button type="button" onClick={() => goHash('/employee')} className="px-6 md:px-8 py-4 bg-[#2C2C2C] text-white rounded-full text-sm font-black hover:shadow-xl transition-all">
              My Requests
            </button>
            <button type="button" onClick={onAdmin} className="px-6 md:px-10 py-4 bg-white border border-[#EAE3D5] rounded-full text-slate-600 text-sm font-black hover:shadow-xl transition-all">
              Admin Gateway
            </button>
          </div>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-20 items-start">
          <div className="lg:col-span-7 bg-white rounded-[48px] p-8 md:p-12 border border-[#EAE3D5] shadow-sm">
            <h2 className="text-3xl md:text-4xl font-black mb-10 text-slate-900">Asset Application</h2>

            {submitted && (
              <div className="mb-8 p-6 rounded-3xl bg-emerald-50 border border-emerald-200" role="status" data-testid="request-submitted">
                <p className="text-sm font-black text-emerald-800">
                  Request sent. Your request ID is <span className="font-mono">{submitted}</span>.
                </p>
                <p className="text-xs font-bold text-emerald-700 mt-1">Keep it: you need it with your employee ID to track the request.</p>
              </div>
            )}

            <form onSubmit={submit} className="space-y-8" noValidate>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                <div>
                  <label className={labelClass} htmlFor="pr-emp">Corporate ID</label>
                  <input id="pr-emp" required maxLength={40} placeholder="EMP-XXXX" className={inputClass} value={form.employeeId} onChange={(e) => set('employeeId', e.target.value)} />
                  {fieldError('employeeId')}
                </div>
                <div>
                  <label className={labelClass} htmlFor="pr-name">Authorized Name</label>
                  <input id="pr-name" required maxLength={120} placeholder="James Sterling" className={inputClass} value={form.name} onChange={(e) => set('name', e.target.value)} />
                  {fieldError('name')}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                <div>
                  <label className={labelClass} htmlFor="pr-email">Corporate Email</label>
                  <input id="pr-email" required type="email" maxLength={254} placeholder="james@nexus.com" className={inputClass} value={form.email} onChange={(e) => set('email', e.target.value)} />
                  {fieldError('email')}
                </div>
                <div>
                  <label className={labelClass} htmlFor="pr-cat">Asset Category</label>
                  <select id="pr-cat" className={inputClass} value={form.category} onChange={(e) => set('category', e.target.value as AssetCategory)}>
                    {ASSET_CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                  {fieldError('category')}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3 md:gap-4" role="radiogroup" aria-label="Request type">
                {[RequestType.PERMANENT, RequestType.TEMPORARY, RequestType.REPLACEMENT].map((t) => (
                  <button
                    key={t}
                    type="button"
                    role="radio"
                    aria-checked={form.type === t}
                    onClick={() => set('type', t)}
                    className={`py-4 rounded-3xl text-[10px] font-black tracking-widest border transition-all ${form.type === t ? 'bg-[#2C2C2C] text-white border-[#2C2C2C] shadow-lg' : 'bg-white text-slate-400 border-[#EAE3D5] hover:border-slate-300'}`}
                  >
                    {t}
                  </button>
                ))}
              </div>

              {form.type === RequestType.REPLACEMENT && (
                <div>
                  <label className={labelClass} htmlFor="pr-repl">Current Service Tag / Serial Number to Replace</label>
                  <input id="pr-repl" required maxLength={80} placeholder="e.g., SV-9942" className={inputClass} value={form.replacementServiceId} onChange={(e) => set('replacementServiceId', e.target.value)} />
                  {fieldError('replacementServiceId')}
                </div>
              )}

              {form.type === RequestType.TEMPORARY && (
                <div>
                  <label className={labelClass} htmlFor="pr-ret">Return Date</label>
                  <input id="pr-ret" type="date" required className={inputClass} value={form.returnDate} min={localToday()} max={oneYearFromToday()} onChange={(e) => set('returnDate', e.target.value)} />
                  {fieldError('returnDate')}
                </div>
              )}

              <div>
                <label className={labelClass} htmlFor="pr-reason">Justification</label>
                <textarea id="pr-reason" required rows={4} maxLength={2000} placeholder="Business rationale..." className={inputClass} value={form.reason} onChange={(e) => set('reason', e.target.value)} />
                {fieldError('reason')}
              </div>

              {formError && (
                <p className="text-sm font-bold text-rose-600" role="alert">
                  {formError}
                </p>
              )}

              <button type="submit" disabled={submitting} className="w-full py-6 bg-[#2C2C2C] text-white font-black rounded-[32px] shadow-2xl hover:bg-black transition-all uppercase text-sm tracking-widest disabled:opacity-60">
                {submitting ? 'Sending…' : 'Transmit Request'}
              </button>
            </form>
          </div>

          <div className="lg:col-span-5 bg-[#2C2C2C] rounded-[48px] p-8 md:p-12 text-white shadow-2xl">
            <h3 className="text-2xl font-black mb-2 tracking-tight">Ledger Tracking</h3>
            <p className="text-xs font-bold text-white/40 mb-8">Enter the request ID you were given and your employee ID.</p>
            <form onSubmit={doTrack} className="space-y-4 mb-8">
              <input
                aria-label="Request ID"
                placeholder="Request ID (REQ-…)"
                maxLength={40}
                className="w-full px-8 py-5 rounded-[24px] bg-white/10 border border-white/20 text-white placeholder:text-white/30 text-sm outline-none"
                value={track.requestId}
                onChange={(e) => setTrack((t) => ({ ...t, requestId: e.target.value }))}
              />
              <input
                aria-label="Employee ID"
                placeholder="Employee ID"
                maxLength={40}
                className="w-full px-8 py-5 rounded-[24px] bg-white/10 border border-white/20 text-white placeholder:text-white/30 text-sm outline-none"
                value={track.employeeId}
                onChange={(e) => setTrack((t) => ({ ...t, employeeId: e.target.value }))}
              />
              <button type="submit" disabled={tracking || !track.requestId.trim() || !track.employeeId.trim()} className="w-full py-4 bg-white text-black rounded-[24px] text-xs font-black uppercase tracking-widest hover:scale-[1.01] transition-all disabled:opacity-40">
                {tracking ? 'Checking…' : 'Track Request'}
              </button>
            </form>

            {tracked ? (
              <div className="bg-white/5 p-8 rounded-[32px] border border-white/10 animate-fadeIn" data-testid="tracked-request">
                <div className="flex justify-between items-start gap-3 mb-4">
                  <h4 className="font-black text-xl font-mono">{tracked.id}</h4>
                  <StatusBadge status={tracked.status} />
                </div>
                <dl className="space-y-1 text-xs font-bold text-white/60">
                  <div>Requested by: {tracked.first_name}</div>
                  <div>Type: {tracked.type}{tracked.category ? ` · ${tracked.category}` : ''}</div>
                  <div>Sent: {formatDay(tracked.requested_at.slice(0, 10))}</div>
                  {tracked.return_date && <div>Return by: {formatDay(tracked.return_date)}</div>}
                </dl>
              </div>
            ) : trackError ? (
              <div className="py-12 px-6 text-center border-2 border-dashed border-rose-500/30 bg-rose-500/10 rounded-[32px]" role="alert">
                <Icons.Alert className="w-8 h-8 text-rose-400 mx-auto mb-3" />
                <p className="text-rose-300 font-black uppercase text-[10px] tracking-widest">Not Found</p>
                <p className="text-rose-200/80 text-xs font-bold mt-2">{trackError}</p>
              </div>
            ) : (
              <div className="py-12 text-center text-white/20 font-black text-[10px] uppercase tracking-widest border-2 border-dashed border-white/10 rounded-[32px]">No Active Query</div>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
