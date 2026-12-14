import { useEffect, useState } from 'react';
import { ACCESSORY_CATEGORIES, AssetStatus, describeAuditEvent, MAIN_UNIT_CATEGORIES, type AssetDto, type AssetProfile, type AuditEventDto } from '@nexus/shared/browser';
import { ApiError } from '../../api/client';
import { assets } from '../../api/endpoints';
import { formatDateTime, formatDay } from '../../lib/format';
import { useLiveVersion } from '../../state/live';
import { LoadingBar, StatusBadge } from '../../ui/bits';
import { useRunner } from '../useActions';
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

const isMain = (c: string) => (MAIN_UNIT_CATEGORIES as readonly string[]).includes(c);
const isAccessory = (c: string) => (ACCESSORY_CATEGORIES as readonly string[]).includes(c);

/** Accessories that go out and come back with a main unit, and the search to link one. */
function Accessories({ unit, linked, onChanged }: { unit: AssetDto; linked: AssetDto[]; onChanged: () => void }) {
  const run = useRunner();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<AssetDto[] | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = unit.status === AssetStatus.ASSIGNED || unit.status === AssetStatus.SCRAP;

  const search = async () => {
    const res = await assets.list({ q: q.trim(), status: AssetStatus.AVAILABLE, pageSize: 20, page: 1 });
    setFound(res.items.filter((a) => isAccessory(a.category) && !a.parent_asset_id && a.id !== unit.id));
  };
  const act = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      if (await run(work, done)) {
        setFound(null);
        setQ('');
        onChanged();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="accessories">
      <h4 className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3">Accessories that go with it</h4>
      {linked.length === 0 && <p className="text-xs font-bold text-slate-300 mb-3">No accessories linked.</p>}
      <ul className="space-y-2 mb-3">
        {linked.map((a) => (
          <li key={a.id} className="p-3 rounded-xl border border-[#EAE3D5] flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-700">
              <span className="bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded text-[8px] font-black uppercase mr-1">{a.category}</span>
              {a.brand} {a.model} <span className="font-mono text-[10px] text-slate-400">{a.service_id}</span>
            </span>
            <span className="flex items-center gap-2">
              <StatusBadge status={a.status} />
              {!locked && (
                <button type="button" disabled={busy} onClick={() => void act(() => assets.unlinkAccessory(unit.id, a.id), `${a.service_id} unlinked.`)} className="px-3 py-1 bg-white border border-[#EAE3D5] rounded-lg text-[9px] font-black uppercase tracking-widest text-slate-600 disabled:opacity-40">
                  Unlink
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {locked ? (
        <p className="text-[10px] font-bold text-slate-400">{unit.status === AssetStatus.ASSIGNED ? 'Out with its accessories. Link or unlink once it is back.' : 'Scrapped units keep no accessories.'}</p>
      ) : (
        <div className="space-y-2">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void search();
            }}
          >
            <input aria-label="Find an accessory to link" placeholder="Find a charger, dock, mouse… by tag or serial" className="flex-1 px-4 py-2 rounded-xl border border-[#EAE3D5] text-xs font-bold" value={q} onChange={(e) => setQ(e.target.value)} maxLength={120} />
            <button type="submit" className="px-4 py-2 bg-[#2C2C2C] text-white rounded-xl text-[9px] font-black uppercase tracking-widest">
              Find
            </button>
          </form>
          {found && found.length === 0 && <p className="text-[10px] font-bold text-slate-400">No free accessories match.</p>}
          {found?.map((a) => (
            <div key={a.id} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-slate-50">
              <span className="text-[11px] font-bold text-slate-700">
                {a.category} · {a.brand} {a.model} <span className="font-mono text-slate-400">{a.service_id}</span>
              </span>
              <button type="button" disabled={busy} onClick={() => void act(() => assets.linkAccessory(unit.id, a.id), `${a.service_id} linked.`)} className="px-3 py-1 bg-emerald-600 text-white rounded-lg text-[9px] font-black uppercase tracking-widest disabled:opacity-40">
                Link
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Every recorded change to the unit, newest first, from the audit log. */
function Timeline({ events }: { events: AuditEventDto[] | null }) {
  return (
    <div data-testid="timeline">
      <h4 className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3">Timeline</h4>
      {!events && <LoadingBar show />}
      {events && events.length === 0 && <p className="text-xs font-bold text-slate-300">Nothing recorded yet.</p>}
      {events && events.length > 0 && (
        <ol className="space-y-2 max-h-72 overflow-auto border-l-2 border-[#EAE3D5] pl-4">
          {events.map((e) => (
            <li key={e.id}>
              <p className="text-xs font-bold text-slate-800">{describeAuditEvent(e)}</p>
              <p className="text-[10px] font-bold text-slate-400">
                {formatDateTime(e.at)} · {e.actor_name ?? (e.actor_type === 'system' ? 'System' : e.actor_type === 'public' ? 'Request form' : 'Someone')}
              </p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** One unit with every loan it has had, its accessories and its timeline. */
export function AssetProfileModal({ asset, onClose }: { asset: AssetDto; onClose: () => void }) {
  const version = useLiveVersion('assets', 'asset_requests');
  const [profile, setProfile] = useState<AssetProfile | null>(null);
  const [events, setEvents] = useState<AuditEventDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nudge, setNudge] = useState(0);

  useEffect(() => {
    let cancelled = false;
    assets
      .profile(asset.id)
      .then((p) => !cancelled && setProfile(p))
      .catch((e: unknown) => !cancelled && setError(e instanceof ApiError ? e.message : 'Could not load this unit.'));
    assets
      .timeline(asset.id)
      .then((t) => !cancelled && setEvents(t.events))
      .catch(() => !cancelled && setEvents([]));
    return () => {
      cancelled = true;
    };
  }, [asset.id, version, nudge]);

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
        {profile?.parent && (
          <p className="text-xs font-bold text-slate-600 p-3 rounded-xl bg-slate-50 border border-slate-100">
            Goes with {profile.parent.brand} {profile.parent.model} <span className="font-mono text-slate-400">{profile.parent.service_id}</span>
          </p>
        )}
        {profile && isMain(a.category) && <Accessories unit={a} linked={profile.accessories} onChanged={() => setNudge((n) => n + 1)} />}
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
        <Timeline events={events} />
      </div>
    </Modal>
  );
}
