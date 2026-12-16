import { useState, type FormEvent } from 'react';
import { ApiError } from '../api/client';
import { auth } from '../api/endpoints';
import { Modal } from '../ui/Modal';
import { inputClass, labelClass, primaryButton, secondaryButton } from '../ui/styles';
import { useToast } from '../ui/Toast';

/** Change your own password. Other sessions of this account are signed out. Staff by default; the employee portal passes its own save. */
export function ChangePassword({ onClose, save: change = auth.changePassword }: { onClose: () => void; save?: (current: string, next: string) => Promise<unknown> }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (next !== again) {
      setError('The two new passwords do not match.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await change(current, next);
      toast.success('Password changed. Other devices were signed out.');
      onClose();
    } catch (err) {
      if (err instanceof ApiError) setError(Object.values(err.fieldErrors())[0] ?? err.message);
      else setError('Could not change the password.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Change password" subtitle="Signs out your other devices" onClose={onClose}>
      <form onSubmit={save} className="space-y-5">
        <div>
          <label className={labelClass} htmlFor="cp-current">Current password</label>
          <input id="cp-current" type="password" required autoComplete="current-password" className={inputClass} value={current} onChange={(e) => setCurrent(e.target.value)} />
        </div>
        <div>
          <label className={labelClass} htmlFor="cp-new">New password</label>
          <input id="cp-new" type="password" required minLength={12} autoComplete="new-password" className={inputClass} value={next} onChange={(e) => setNext(e.target.value)} />
          <p className="mt-1.5 text-sm text-ink-3">At least 12 characters, and not a common password.</p>
        </div>
        <div>
          <label className={labelClass} htmlFor="cp-again">New password again</label>
          <input id="cp-again" type="password" required autoComplete="new-password" className={inputClass} value={again} onChange={(e) => setAgain(e.target.value)} />
        </div>
        {error && <p className="text-sm text-rose-600" role="alert">{error}</p>}
        <div className="flex gap-3 justify-end">
          <button type="button" className={secondaryButton} onClick={onClose}>Cancel</button>
          <button type="submit" className={primaryButton} disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button>
        </div>
      </form>
    </Modal>
  );
}
