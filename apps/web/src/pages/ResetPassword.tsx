import { useState, type FormEvent } from 'react';
import { ApiError } from '../api/client';
import { auth } from '../api/endpoints';
import { goHash } from '../state/useHash';
import { Icons } from '../ui/icons';
import { inputClass, labelClass } from '../ui/styles';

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
    <main className="min-h-screen flex items-center justify-center bg-[#FDFBF7] px-4 py-10">
      <div className="w-full max-w-[480px] bg-white p-8 sm:p-10 rounded-[32px] border border-[#EAE3D5] shadow-2xl">
        <div className="text-center mb-8">
          <div className="w-16 h-16 bg-[#2C2C2C] rounded-[24px] flex items-center justify-center mx-auto mb-5 text-white shadow-2xl rotate-3">
            <Icons.Key className="w-8 h-8" />
          </div>
          <h2 className="text-3xl font-black text-slate-900 tracking-tight">Set a new password</h2>
        </div>
        {done ? (
          <div className="space-y-6">
            <p className="p-4 bg-emerald-50 border border-emerald-100 text-emerald-700 rounded-2xl text-xs font-bold" role="status">
              Your password is set. Every other session was signed out.
            </p>
            <button type="button" onClick={() => goHash('', true)} className="w-full py-5 bg-[#2C2C2C] text-white font-black rounded-[28px] uppercase text-sm tracking-widest">
              Go to sign in
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-6">
            {error && (
              <p className="p-4 bg-rose-50 border border-rose-100 text-rose-700 rounded-2xl text-xs font-bold" role="alert">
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
            <p className="text-[11px] font-bold text-slate-400">At least 12 characters, and not a common password. The link works once, for 30 minutes.</p>
            <button type="submit" disabled={busy} className="w-full py-5 bg-[#2C2C2C] text-white font-black rounded-[28px] shadow-2xl hover:bg-black transition-all uppercase text-sm tracking-widest disabled:opacity-60">
              {busy ? 'Saving…' : 'Set password'}
            </button>
            <p className="text-center">
              <button type="button" onClick={() => goHash('', true)} className="text-[11px] font-bold text-slate-400 underline">
                Back
              </button>
            </p>
          </form>
        )}
      </div>
    </main>
  );
}
