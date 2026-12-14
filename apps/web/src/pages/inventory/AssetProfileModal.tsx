import { useEffect, useState } from 'react';
import type { AssetDto, AssetProfile } from '@nexus/shared/browser';
import { ApiError } from '../../api/client';
import { assets } from '../../api/endpoints';
import { formatDateTime, formatDay } from '../../lib/format';
import { useLiveVersion } from '../../state/live';
import { LoadingBar, StatusBadge } from '../../ui/bits';
import { Modal } from '../../ui/Modal';
import { secondaryButton } from '../../ui/styles';

function Fact({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div>
      <p className="text-[9px] font-black uppercase text-slate-400 tracking-widest mb-1">{label}</p>
      <p className="text-xs font-bold text-slate-700 break-words">{value || '—'}</p>
    </div>
  );
}

/** One unit with every loan it has had, newest first. */
export function AssetProfileModal({ asset, onClose }: { asset: AssetDto; onClose: () => void }) {
  const version = useLiveVersion('assets', 'asset_requests');
  const [profile, setProfile] = useState<AssetProfile | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    assets
      .profile(asset.id)
      .then((p) => !cancelled && setProfile(p))
      .catch((e: unknown) => !cancelled && setError(e instanceof ApiError ? e.message : 'Could not load this unit.'));
    return () => {
      cancelled = true;
    };
  }, [asset.id, version]);

  const a = profile?.asset ?? asset;
  return (
    <Modal
      title={`${a.brand} ${a.model}`}
      subtitle={`Asset Profile · ${a.service_id}`}
      wide
      onClose={onClose}
      footer={
        <button type="button" className={secondaryButton} onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="space-y-6" data-testid="asset-profile">
        <div className="flex items-center gap-3">
          <StatusBadge status={a.status} />
          <span className="text-[10px] bg-slate-100 px-2 py-0.5 rounded uppercase font-black text-slate-500">{a.category}</span>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-5 p-5 bg-slate-50 rounded-2xl border border-slate-100">
          <Fact label="Serial Number" value={a.serial_number} />
          <Fact label="Service Tag" value={a.service_id} />
          <Fact label="Purchased" value={a.purchase_date ? formatDay(a.purchase_date) : null} />
          <Fact label="Specs" value={a.specs} />
          <Fact label="Registered By" value={a.registered_by_name} />
          <Fact label="Last Assigned To" value={a.last_assigned_to} />
        </div>
        {a.maintenance_note && (
          <div className="p-4 bg-amber-50 rounded-2xl border border-amber-100">
            <p className="text-[9px] font-black uppercase text-amber-600 tracking-widest mb-1">Repair note</p>
            <p className="text-sm text-amber-900 whitespace-pre-wrap break-words">{a.maintenance_note}</p>
            <p className="text-[10px] font-bold text-amber-700 mt-1">
              {a.maintenance_by_name ?? ''} {a.maintenance_at ? formatDateTime(a.maintenance_at) : ''}
            </p>
          </div>
        )}
        <div>
          <h4 className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3">Custody history</h4>
          {error && <p className="text-xs font-bold text-rose-600">{error}</p>}
          {!profile && !error && <LoadingBar show />}
          {profile && profile.loans.length === 0 && <p className="text-xs font-bold text-slate-300">This unit has never been assigned.</p>}
          {profile && profile.loans.length > 0 && (
            <ol className="space-y-2 max-h-72 overflow-auto">
              {profile.loans.map((l) => (
                <li key={l.id} className="p-3 rounded-xl border border-[#EAE3D5] flex flex-wrap justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-slate-800">
                      {l.employee_name} <span className="font-mono text-[10px] text-slate-400">{l.employee_id}</span>
                    </p>
                    <p className="text-[10px] font-bold text-slate-400">
                      {l.type} · {l.id}
                    </p>
                  </div>
                  <div className="text-right text-[10px] font-bold text-slate-500">
                    <p>Out {formatDateTime(l.assigned_at)}</p>
                    <p>{l.actual_return_date ? `Back ${formatDateTime(l.actual_return_date)}` : 'Still out'}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </Modal>
  );
}
