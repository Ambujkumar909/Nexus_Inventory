import { useState, type FormEvent } from 'react';
import { ApiError } from '../api/client';
import { auth } from '../api/endpoints';
import { useSession } from '../state/session';
import { Icons } from '../ui/icons';
import { inputClass, labelClass } from '../ui/styles';

type Mode = 'signin' | 'signup' | 'forgot';

function PasswordInput({ id, value, onChange, autoComplete }: { id: string; value: string; onChange: (v: string) => void; autoComplete: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input id={id} type={show ? 'text' : 'password'} required autoComplete={autoComplete} maxLength={200} className={`${inputClass} pr-16`} value={value} onChange={(e) => onChange(e.target.value)} />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        aria-label={show ? 'Hide password' : 'Show password'}
        className="absolute right-4 top-1/2 -translate-y-1/2 p-2 text-slate-400 hover:text-slate-700 transition-colors"
      >
        <Icons.Eye className="w-5 h-5" />
      </button>
    </div>
  );
}

export function AuthScreen({ onClose }: { onClose: () => void }) {
  const { signIn, notice, setNotice } = useSession();
  const [mode, setMode] = useState<Mode>('signin');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [login, setLogin] = useState({ email: '', password: '' });
  const [form, setForm] = useState({ name: '', employeeId: '', email: '', mobileNumber: '', password: '', confirmPassword: '' });

  const switchMode = (m: Mode) => {
    setMode(m);
    setError(null);
    setSuccess(null);
    setFieldErrors({});
  };

  async function doSignIn(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    setNotice(null);
    try {
      await signIn(login.email, login.password);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not sign in. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function doForgot(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const r = await auth.requestPasswordReset(login.email);
      setSuccess(r.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send the email. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function doSignUp(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setSuccess(null);
    setFieldErrors({});
    if (form.password !== form.confirmPassword) {
      setFieldErrors({ confirmPassword: 'The two passwords do not match.' });
      return;
    }
    setBusy(true);
    try {
      const r = await auth.signUp({ name: form.name, employeeId: form.employeeId, email: form.email, mobileNumber: form.mobileNumber, password: form.password });
      setSuccess(r.message);
      setForm({ name: '', employeeId: '', email: '', mobileNumber: '', password: '', confirmPassword: '' });
      setMode('signin');
    } catch (err) {
      if (err instanceof ApiError) {
        setFieldErrors(err.fieldErrors());
        setError(err.message);
      } else setError('Could not send the application. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const fe = (k: string) => fieldErrors[k] && <p className="mt-2 px-1 text-xs font-bold text-rose-600">{fieldErrors[k]}</p>;
  const setF = (k: keyof typeof form, v: string) => {
    setForm((f) => ({ ...f, [k]: v }));
    setFieldErrors((x) => ({ ...x, [k]: '' }));
  };

  return (
    <main className="min-h-screen flex items-center justify-center bg-[#FDFBF7] px-4 py-10">
      <div className="relative w-full max-w-[480px] bg-white p-8 sm:p-10 rounded-[32px] border border-[#EAE3D5] shadow-2xl">
        <button type="button" onClick={onClose} aria-label="Back to the request portal" className="absolute top-8 right-8 text-slate-300 hover:text-slate-900">
          <Icons.X className="w-8 h-8" />
        </button>
        <div className="text-center mb-10">
          <div className="w-20 h-20 bg-[#2C2C2C] rounded-[28px] flex items-center justify-center mx-auto mb-6 text-white shadow-2xl rotate-3">
            <Icons.Users className="w-10 h-10" />
          </div>
          <h2 className="text-3xl sm:text-4xl font-black text-slate-900 tracking-tight">{mode === 'signin' ? 'System Auth' : mode === 'forgot' ? 'Reset Password' : 'Admin Application'}</h2>
        </div>

        {notice && mode === 'signin' && (
          <div className="mb-6 p-4 bg-amber-50 border border-amber-100 text-amber-800 rounded-2xl text-xs font-bold" role="status">
            {notice}
          </div>
        )}
        {error && (
          <div className="mb-6 p-4 bg-rose-50 border border-rose-100 text-rose-700 rounded-2xl text-xs font-bold" role="alert">
            {error}
          </div>
        )}
        {success && (
          <div className="mb-6 p-4 bg-emerald-50 border border-emerald-100 text-emerald-700 rounded-2xl text-xs font-bold" role="status">
            {success}
          </div>
        )}

        {mode === 'signin' ? (
          <form onSubmit={doSignIn} className="space-y-6">
            <div>
              <label className={labelClass} htmlFor="si-email">User Email</label>
              <input id="si-email" type="email" required autoComplete="username" maxLength={254} className={inputClass} value={login.email} onChange={(e) => setLogin({ ...login, email: e.target.value })} />
            </div>
            <div>
              <label className={labelClass} htmlFor="si-pass">Password</label>
              <PasswordInput id="si-pass" autoComplete="current-password" value={login.password} onChange={(v) => setLogin({ ...login, password: v })} />
            </div>
            <button type="submit" disabled={busy} className="w-full py-5 bg-[#2C2C2C] text-white font-black rounded-[28px] shadow-2xl hover:bg-black transition-all uppercase text-sm tracking-widest disabled:opacity-60">
              {busy ? 'Signing in…' : 'Authorize Access'}
            </button>
            <p className="text-center text-[11px] text-slate-400 font-bold">
              <button type="button" onClick={() => switchMode('forgot')} className="text-slate-900 underline">
                Forgot password?
              </button>
            </p>
            <p className="text-center text-[11px] text-slate-400 font-bold">
              Missing access?{' '}
              <button type="button" onClick={() => switchMode('signup')} className="text-slate-900 underline">
                Apply for Admin Role
              </button>
            </p>
          </form>
        ) : mode === 'forgot' ? (
          <form onSubmit={doForgot} className="space-y-6">
            <p className="text-xs font-bold text-slate-500">Enter the email you sign in with. If it has an approved account, we send a link to set a new password. It works once, for 30 minutes.</p>
            <div>
              <label className={labelClass} htmlFor="fp-email">User Email</label>
              <input id="fp-email" type="email" required autoComplete="username" maxLength={254} className={inputClass} value={login.email} onChange={(e) => setLogin({ ...login, email: e.target.value })} />
            </div>
            <button type="submit" disabled={busy} className="w-full py-5 bg-[#2C2C2C] text-white font-black rounded-[28px] shadow-2xl hover:bg-black transition-all uppercase text-sm tracking-widest disabled:opacity-60">
              {busy ? 'Sending…' : 'Email me a link'}
            </button>
            <p className="text-center text-[11px] text-slate-400 font-bold">
              <button type="button" onClick={() => switchMode('signin')} className="text-slate-900 underline">
                Back to sign in
              </button>
            </p>
          </form>
        ) : (
          <form onSubmit={doSignUp} className="space-y-5" noValidate>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div>
                <label className={labelClass} htmlFor="su-name">Full Name</label>
                <input id="su-name" required autoComplete="name" maxLength={120} className={inputClass} value={form.name} onChange={(e) => setF('name', e.target.value)} />
                {fe('name')}
              </div>
              <div>
                <label className={labelClass} htmlFor="su-emp">Employee ID</label>
                <input id="su-emp" required maxLength={40} className={inputClass} value={form.employeeId} onChange={(e) => setF('employeeId', e.target.value)} />
                {fe('employeeId')}
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div>
                <label className={labelClass} htmlFor="su-email">Email</label>
                <input id="su-email" type="email" required autoComplete="email" maxLength={254} className={inputClass} value={form.email} onChange={(e) => setF('email', e.target.value)} />
                {fe('email')}
              </div>
              <div>
                <label className={labelClass} htmlFor="su-mobile">Mobile Number</label>
                {/* International numbers: optional +, 8 to 15 digits (issue L5). */}
                <input
                  id="su-mobile"
                  type="tel"
                  inputMode="tel"
                  required
                  autoComplete="tel"
                  maxLength={20}
                  placeholder="+91 98765 43210"
                  className={inputClass}
                  value={form.mobileNumber}
                  onChange={(e) => setF('mobileNumber', e.target.value.replace(/[^\d+\s-]/g, ''))}
                />
                {fe('mobileNumber')}
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div>
                <label className={labelClass} htmlFor="su-pass">Password</label>
                <PasswordInput id="su-pass" autoComplete="new-password" value={form.password} onChange={(v) => setF('password', v)} />
                {fe('password')}
              </div>
              <div>
                <label className={labelClass} htmlFor="su-pass2">Confirm Password</label>
                <PasswordInput id="su-pass2" autoComplete="new-password" value={form.confirmPassword} onChange={(v) => setF('confirmPassword', v)} />
                {fe('confirmPassword')}
              </div>
            </div>
            <p className="text-[11px] font-bold text-slate-400">At least 12 characters, and not a common password.</p>
            <div className="p-4 bg-amber-50 rounded-xl border border-amber-100 text-center">
              <p className="text-[10px] font-black uppercase text-amber-700 tracking-widest">New accounts are Admins and need a Root admin's approval.</p>
            </div>
            <button type="submit" disabled={busy} className="w-full py-4 bg-[#2C2C2C] text-white font-black rounded-2xl shadow-xl hover:bg-black transition-all uppercase text-[11px] tracking-widest disabled:opacity-50">
              {busy ? 'Sending…' : 'Send Application'}
            </button>
            <p className="text-center text-[11px] text-slate-400 font-bold">
              Already have access?{' '}
              <button type="button" onClick={() => switchMode('signin')} className="text-slate-900 underline">
                Sign In
              </button>
            </p>
          </form>
        )}
      </div>
    </main>
  );
}
