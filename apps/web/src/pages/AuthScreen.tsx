import { useState, type FormEvent } from 'react';
import { ApiError } from '../api/client';
import { auth, employeePortal } from '../api/endpoints';
import { goHash } from '../state/useHash';
import { useSession } from '../state/session';
import { Icons } from '../ui/icons';
import { inputClass, labelClass, primaryButton } from '../ui/styles';

type Mode = 'signin' | 'signup' | 'forgot';

function PasswordInput({ id, value, onChange, autoComplete }: { id: string; value: string; onChange: (v: string) => void; autoComplete: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input id={id} type={show ? 'text' : 'password'} required autoComplete={autoComplete} maxLength={200} className={`${inputClass} pr-11`} value={value} onChange={(e) => onChange(e.target.value)} />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        aria-label={show ? 'Hide password' : 'Show password'}
        className="absolute right-1 top-1/2 -translate-y-1/2 w-9 h-9 rounded-md inline-flex items-center justify-center text-ink-3 hover:text-ink hover:bg-subtle transition-colors duration-150"
      >
        <Icons.Eye className="w-4 h-4" />
      </button>
    </div>
  );
}

export type SignInTab = 'employee' | 'staff';

/** One sign-in page with two tabs: Employee (everyone in the directory, Admins and Roots too) and Staff (Admin and Root, to run the inventory). */
export function AuthScreen({ onClose, initialTab = 'employee' }: { onClose: () => void; initialTab?: SignInTab }) {
  const { signIn, notice, setNotice } = useSession();
  const [mode, setMode] = useState<Mode>('signin');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [login, setLogin] = useState({ email: '', password: '' });
  const [tab, setTab] = useState<SignInTab>(notice ? 'staff' : initialTab);
  const [emp, setEmp] = useState({ email: '', password: '' });
  const [empBusy, setEmpBusy] = useState(false);
  const [empError, setEmpError] = useState<string | null>(null);

  async function doEmployeeSignIn(e: FormEvent) {
    e.preventDefault();
    if (empBusy) return;
    setEmpBusy(true);
    setEmpError(null);
    try {
      await employeePortal.signIn(emp.email, emp.password);
      goHash('/employee', true);
    } catch (err) {
      setEmpError(err instanceof ApiError ? err.message : 'Could not sign in. Please try again.');
      setEmpBusy(false);
    }
  }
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
    // The notice stays until sign-in succeeds (signIn clears it): when this screen is open only
    // because a session ended, clearing it here would swap to the home page and lose any error.
    try {
      await signIn(login.email, login.password);
      goHash('', true);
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
      } else setError('Could not send the request. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const fe = (k: string) => fieldErrors[k] && <p className="mt-1.5 text-sm text-rose-600">{fieldErrors[k]}</p>;
  const setF = (k: keyof typeof form, v: string) => {
    setForm((f) => ({ ...f, [k]: v }));
    setFieldErrors((x) => ({ ...x, [k]: '' }));
  };
  const link = 'font-medium text-accent-text underline-offset-4 hover:underline';
  const banner = 'mb-5 px-4 py-3 rounded-lg border text-sm';

  return (
    <div className="min-h-dvh bg-canvas lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <aside className="relative overflow-hidden bg-brand-deep text-white px-4 sm:px-8 lg:px-12 pt-4 pb-8 lg:py-12 flex flex-col">
        <div className="pointer-events-none absolute -right-24 -bottom-24 w-80 h-80 rounded-full border border-white/10" aria-hidden="true" />
        <div className="pointer-events-none absolute -right-8 -bottom-8 w-48 h-48 rounded-full border border-white/10" aria-hidden="true" />
        <button
          type="button"
          onClick={() => {
            setNotice(null);
            onClose();
          }}
          aria-label="Back to the home page"
          className="self-start inline-flex items-center gap-2 min-h-10 -ml-2 px-2 rounded-lg text-sm text-white/80 hover:text-white hover:bg-white/10 transition-colors duration-150"
        >
          <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
          Home
        </button>
        <div className="mt-6 lg:mt-auto lg:mb-auto max-w-sm">
          <div className="flex items-center gap-3">
            <span className="w-10 h-10 rounded-xl bg-white/10 ring-1 ring-white/20 inline-flex items-center justify-center">
              <Icons.Laptop className="w-5 h-5 text-brand-glow" />
            </span>
            <span className="text-[15px] font-semibold">Nexus Inventory</span>
          </div>
          <p className="mt-6 lg:mt-10 text-2xl lg:text-[32px] lg:leading-10 font-semibold text-white">Every device, accounted for</p>
          <p className="hidden sm:block mt-3 text-[15px] leading-6 text-white/75">Requests, loans, repairs and returns for the IT team, in one place.</p>
          <div className="hidden lg:flex flex-wrap gap-2 mt-8" aria-hidden="true">
            {['NX-LAP-0001', 'NX-MON-0004', 'NX-MOB-0002'].map((t) => (
              <span key={t} className="font-mono text-xs px-2 py-1 rounded-md bg-white/10 ring-1 ring-white/15 text-brand-glow">{t}</span>
            ))}
          </div>
        </div>
      </aside>
      <main className="flex items-start lg:items-center justify-center px-4 py-8 sm:py-12">
      <div className={`w-full ${tab === 'staff' && mode === 'signup' ? 'max-w-[560px]' : 'max-w-[420px]'} bg-surface p-6 sm:p-8 rounded-2xl border border-line shadow-lg`}>
        {(tab === 'employee' || mode === 'signin') && (
          <div role="tablist" aria-label="Sign in as" className="grid grid-cols-2 gap-1 p-1 mb-6 rounded-xl bg-subtle border border-line">
            {(
              [
                ['employee', 'Employee'],
                ['staff', 'Staff'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`tab-${id}`}
                aria-selected={tab === id}
                aria-controls={`panel-${id}`}
                onClick={() => {
                  setTab(id);
                  switchMode('signin');
                  setEmpError(null);
                }}
                className={`min-h-10 rounded-lg text-sm font-medium transition-colors duration-150 ${
                  tab === id ? 'bg-surface text-ink shadow-sm ring-1 ring-line' : 'text-ink-3 hover:text-ink'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        <div className="mb-6">
          <h1 className="text-[22px] leading-7 font-semibold text-ink">
            {tab === 'employee' ? 'Sign in' : mode === 'signin' ? 'Staff sign in' : mode === 'forgot' ? 'Reset password' : 'Request staff access'}
          </h1>
          <p className="mt-1 text-sm text-ink-3">
            {tab === 'employee'
              ? 'Request devices and follow your requests. Admins and Roots use their staff password here too.'
              : mode === 'signin'
                ? 'Admins and Roots, to run the inventory.'
                : mode === 'forgot'
                  ? 'We email you a link to set a new password.'
                  : 'A Root admin approves new accounts.'}
          </p>
        </div>

        {tab === 'employee' ? (
          <form id="panel-employee" role="tabpanel" aria-labelledby="tab-employee" onSubmit={(e) => void doEmployeeSignIn(e)} className="space-y-4" data-testid="employee-sign-in">
            {empError && (
              <div className={`${banner} bg-rose-50 border-rose-200 text-rose-700`} role="alert">
                {empError}
              </div>
            )}
            <div>
              <label className={labelClass} htmlFor="es-email">Work email</label>
              <input id="es-email" type="email" required autoComplete="username" maxLength={254} className={inputClass} value={emp.email} onChange={(e) => setEmp({ ...emp, email: e.target.value })} />
            </div>
            <div>
              <label className={labelClass} htmlFor="es-pass">Password</label>
              <PasswordInput id="es-pass" autoComplete="current-password" value={emp.password} onChange={(v) => setEmp({ ...emp, password: v })} />
            </div>
            <button type="submit" disabled={empBusy} className={`${primaryButton} w-full`}>
              {empBusy ? 'Signing in…' : 'Sign in'}
            </button>
            <p className="text-center text-sm text-ink-3">Forgot your password? Your IT team can set a new one.</p>
          </form>
        ) : (
        <div id="panel-staff" role="tabpanel" aria-labelledby="tab-staff">

        {notice && mode === 'signin' && (
          <div className={`${banner} bg-amber-50 border-amber-200 text-amber-800`} role="status">
            {notice}
          </div>
        )}
        {error && (
          <div className={`${banner} bg-rose-50 border-rose-200 text-rose-700`} role="alert">
            {error}
          </div>
        )}
        {success && (
          <div className={`${banner} bg-emerald-50 border-emerald-200 text-emerald-700`} role="status">
            {success}
          </div>
        )}

        {mode === 'signin' ? (
          <form onSubmit={doSignIn} className="space-y-4">
            <div>
              <label className={labelClass} htmlFor="si-email">Email</label>
              <input id="si-email" type="email" required autoComplete="username" maxLength={254} className={inputClass} value={login.email} onChange={(e) => setLogin({ ...login, email: e.target.value })} />
            </div>
            <div>
              <label className={labelClass} htmlFor="si-pass">Password</label>
              <PasswordInput id="si-pass" autoComplete="current-password" value={login.password} onChange={(v) => setLogin({ ...login, password: v })} />
            </div>
            <button type="submit" disabled={busy} className={`${primaryButton} w-full`}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
            <p className="text-center text-sm text-ink-3">
              <button type="button" onClick={() => switchMode('forgot')} className={link}>
                Forgot password?
              </button>
            </p>
            <p className="text-center text-sm text-ink-3">
              Missing access?{' '}
              <button type="button" onClick={() => switchMode('signup')} className={link}>
                Request staff access
              </button>
            </p>
          </form>
        ) : mode === 'forgot' ? (
          <form onSubmit={doForgot} className="space-y-4">
            <p className="text-sm text-ink-2">Enter the email you sign in with. We will send a link to set a new password. The link works once, for 30 minutes.</p>
            <div>
              <label className={labelClass} htmlFor="fp-email">Email</label>
              <input id="fp-email" type="email" required autoComplete="username" maxLength={254} className={inputClass} value={login.email} onChange={(e) => setLogin({ ...login, email: e.target.value })} />
            </div>
            <button type="submit" disabled={busy} className={`${primaryButton} w-full`}>
              {busy ? 'Sending…' : 'Email me a link'}
            </button>
            <p className="text-center text-sm text-ink-3">
              <button type="button" onClick={() => switchMode('signin')} className={link}>
                Back to sign in
              </button>
            </p>
          </form>
        ) : (
          <form onSubmit={doSignUp} className="space-y-4" noValidate>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={labelClass} htmlFor="su-name">Full name</label>
                <input id="su-name" required autoComplete="name" maxLength={120} className={inputClass} value={form.name} onChange={(e) => setF('name', e.target.value)} />
                {fe('name')}
              </div>
              <div>
                <label className={labelClass} htmlFor="su-emp">Employee ID</label>
                <input id="su-emp" required maxLength={40} className={inputClass} value={form.employeeId} onChange={(e) => setF('employeeId', e.target.value)} />
                {fe('employeeId')}
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={labelClass} htmlFor="su-email">Email</label>
                <input id="su-email" type="email" required autoComplete="email" maxLength={254} className={inputClass} value={form.email} onChange={(e) => setF('email', e.target.value)} />
                {fe('email')}
              </div>
              <div>
                <label className={labelClass} htmlFor="su-mobile">Mobile number</label>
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
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={labelClass} htmlFor="su-pass">Password</label>
                <PasswordInput id="su-pass" autoComplete="new-password" value={form.password} onChange={(v) => setF('password', v)} />
                {fe('password')}
              </div>
              <div>
                <label className={labelClass} htmlFor="su-pass2">Confirm password</label>
                <PasswordInput id="su-pass2" autoComplete="new-password" value={form.confirmPassword} onChange={(v) => setF('confirmPassword', v)} />
                {fe('confirmPassword')}
              </div>
            </div>
            <p className="text-sm text-ink-3">At least 12 characters, and not a common password.</p>
            <button type="submit" disabled={busy} className={`${primaryButton} w-full`}>
              {busy ? 'Sending…' : 'Send request'}
            </button>
            <p className="text-center text-sm text-ink-3">
              Already have access?{' '}
              <button type="button" onClick={() => switchMode('signin')} className={link}>
                Sign in
              </button>
            </p>
          </form>
        )}
        </div>
        )}
      </div>
      </main>
    </div>
  );
}
