import { useState, type FormEvent } from 'react';
import { ASSET_CATEGORIES, localToday, type AssetCategory, type AssetDto } from '@nexus/shared/browser';
import { ApiError } from '../../api/client';
import { assets } from '../../api/endpoints';
import { Modal } from '../../ui/Modal';
import { inputClass, labelClass, primaryButton, secondaryButton } from '../../ui/styles';
import { useToast } from '../../ui/Toast';

interface Values {
  brand: string;
  model: string;
  category: AssetCategory;
  serialNumber: string;
  serviceId: string;
  specs: string;
  purchaseDate: string;
}

const EMPTY: Values = { brand: '', model: '', category: 'Laptop', serialNumber: '', serviceId: '', specs: '', purchaseDate: '' };

/** The add form (Root) and the edit proposal form share these fields. */
function Fields({ v, set, errors, requireDate }: { v: Values; set: (k: keyof Values, value: string) => void; errors: Record<string, string>; requireDate: boolean }) {
  const fe = (...keys: string[]) => {
    const msg = keys.map((k) => errors[k]).find(Boolean);
    return msg ? <p className="mt-2 px-1 text-xs font-bold text-rose-600">{msg}</p> : null;
  };
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
      <div className="sm:col-span-2">
        <label className={labelClass} htmlFor="af-cat">Category</label>
        <select id="af-cat" className={inputClass} value={v.category} onChange={(e) => set('category', e.target.value)}>
          {ASSET_CATEGORIES.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        {fe('category')}
      </div>
      <div>
        <label className={labelClass} htmlFor="af-brand">Brand</label>
        <input id="af-brand" required maxLength={80} className={inputClass} value={v.brand} onChange={(e) => set('brand', e.target.value)} />
        {fe('brand')}
      </div>
      <div>
        <label className={labelClass} htmlFor="af-model">Model</label>
        <input id="af-model" required maxLength={120} className={inputClass} value={v.model} onChange={(e) => set('model', e.target.value)} />
        {fe('model')}
      </div>
      <div>
        <label className={labelClass} htmlFor="af-serial">Serial Number</label>
        <input id="af-serial" required maxLength={80} className={inputClass} value={v.serialNumber} onChange={(e) => set('serialNumber', e.target.value)} />
        {fe('serialNumber', 'serial_number')}
      </div>
      <div>
        <label className={labelClass} htmlFor="af-tag">Service Tag</label>
        <input id="af-tag" required maxLength={80} className={inputClass} value={v.serviceId} onChange={(e) => set('serviceId', e.target.value)} />
        {fe('serviceId', 'service_id')}
      </div>
      <div className="sm:col-span-2">
        <label className={labelClass} htmlFor="af-specs">Specification (comma separated)</label>
        <input id="af-specs" maxLength={500} placeholder="e.g. 16GB, i7, 512GB or 27-inch, 4K" className={inputClass} value={v.specs} onChange={(e) => set('specs', e.target.value)} />
        {fe('specs')}
      </div>
      <div className="sm:col-span-2">
        <label className={labelClass} htmlFor="af-date">Date of Purchase{requireDate ? '' : ' (optional)'}</label>
        <input id="af-date" type="date" required={requireDate} max={localToday()} className={inputClass} value={v.purchaseDate} onChange={(e) => set('purchaseDate', e.target.value)} />
        {fe('purchaseDate', 'purchase_date')}
      </div>
    </div>
  );
}

function useFormState(initial: Values) {
  const [v, setV] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof Values, value: string) => {
    setV((x) => ({ ...x, [k]: value }));
    setErrors({});
  };
  const submit = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setErrors({});
    try {
      await work();
    } catch (e) {
      if (e instanceof ApiError) {
        setErrors(e.fieldErrors());
        setError(e.message);
      } else setError('Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  return { v, set, errors, error, busy, submit };
}

export function AddAssetModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const f = useFormState(EMPTY);
  const toast = useToast();
  const save = (e: FormEvent) => {
    e.preventDefault();
    void f.submit(async () => {
      const r = await assets.create({ ...f.v });
      toast.success(`${r.asset.service_id} was added.`);
      onSaved();
      onClose();
    });
  };
  return (
    <Modal title="Asset Registration" subtitle="Add one unit to the registry" onClose={onClose}>
      <form onSubmit={save} className="space-y-6" noValidate>
        <Fields v={f.v} set={f.set} errors={f.errors} requireDate />
        {f.error && <p className="text-sm font-bold text-rose-600" role="alert">{f.error}</p>}
        <div className="flex gap-3 justify-end">
          <button type="button" className={secondaryButton} onClick={onClose}>Cancel</button>
          <button type="submit" className={primaryButton} disabled={f.busy}>{f.busy ? 'Saving…' : 'Confirm Entry'}</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Edits go to the Revision Queue as a proposal, including the purchase date
 * (issue M4). Only fields that changed are stored (issue H7).
 */
export function EditAssetModal({ asset: a, onClose }: { asset: AssetDto; onClose: () => void }) {
  const f = useFormState({
    brand: a.brand,
    model: a.model,
    category: a.category,
    serialNumber: a.serial_number,
    serviceId: a.service_id,
    specs: a.specs,
    purchaseDate: a.purchase_date ?? '',
  });
  const toast = useToast();
  const save = (e: FormEvent) => {
    e.preventDefault();
    void f.submit(async () => {
      await assets.proposeEdit(a.id, {
        brand: f.v.brand,
        model: f.v.model,
        category: f.v.category,
        serial_number: f.v.serialNumber,
        service_id: f.v.serviceId,
        specs: f.v.specs,
        purchase_date: f.v.purchaseDate || null,
      });
      toast.success('Edit sent to the Revision Queue for review.');
      onClose();
    });
  };
  return (
    <Modal title="Asset Revision" subtitle={`${a.service_id} · changes are applied after a Root admin reviews them`} onClose={onClose}>
      <form onSubmit={save} className="space-y-6" noValidate>
        <Fields v={f.v} set={f.set} errors={f.errors} requireDate={false} />
        {f.error && <p className="text-sm font-bold text-rose-600" role="alert">{f.error}</p>}
        <div className="flex gap-3 justify-end">
          <button type="button" className={secondaryButton} onClick={onClose}>Cancel</button>
          <button type="submit" className={primaryButton} disabled={f.busy}>{f.busy ? 'Sending…' : 'Send for Review'}</button>
        </div>
      </form>
    </Modal>
  );
}
