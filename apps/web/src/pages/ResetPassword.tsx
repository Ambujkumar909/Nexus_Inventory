import { useState, type FormEvent } from 'react';
import { ApiError } from '../api/client';
import { auth } from '../api/endpoints';
import { goHash } from '../state/useHash';
import { BrandMark } from '../layout/Layout';
import { inputClass, labelClass, primaryButton } from '../ui/styles';

/** Opened from the emailed reset link. The token is read from the link and sent once. */
export function ResetPassword({ token }: { token: string }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (password !== confirm) {
      setError('The two passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await auth.confirmPasswordReset(token, password);
      setDone(true);
      setPassword('');
      setConfirm('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not set the password. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-dvh flex items-start sm:items-center justify-center bg-canvas px-4 py-10 sm:py-12">
      <div className="w-full max-w-[400px] bg-surface p-6 sm:p-8 rounded-2xl border border-line shadow-lg">
        <div className="mb-6">
          <BrandMark />
          <h1 className="mt-5 text-[22px] leading-7 font-semibold text-ink">Set a new password</h1>
          <p className="mt-1 text-sm text-ink-3">Every other session signs out when you save.</p>
        </div>
        {done ? (
          <div className="space-y-4">
            <p className="px-4 py-3 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-lg text-sm" role="status">
              Your password is set. Every other session was signed out.
            </p>
            <button type="button" onClick={() => goHash('/sign-in?as=staff', true)} className={`${primaryButton} w-full`}>
              Go to sign in
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            {error && (
              <p className="px-4 py-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg text-sm" role="alert">
                {error}
              </p>
            )}
            <div>
              <label className={labelClass} htmlFor="rp-pass">New password</label>
              <input id="rp-pass" type="password" required autoComplete="new-password" maxLength={200} className={inputClass} value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            <div>
              <label className={labelClass} htmlFor="rp-pass2">Confirm new password</label>
              <input id="rp-pass2" type="password" required autoComplete="new-password" maxLength={200} className={inputClass} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </div>
            <p className="text-sm text-ink-3">At least 12 characters, and not a common password. The link works once, for 30 minutes.</p>
            <button type="submit" disabled={busy} className={`${primaryButton} w-full`}>
              {busy ? 'Saving…' : 'Set password'}
            </button>
            <p className="text-center">
              <button type="button" onClick={() => goHash('/sign-in?as=staff', true)} className="min-h-10 px-2 text-sm font-medium text-accent-text underline-offset-4 hover:underline">
                Back
              </button>
            </p>
          </form>
        )}
      </div>
    </main>
  );
}
