import { RequestType, type RequestRow } from '@nexus/shared/browser';
import { formatDateTime, formatDay } from '../lib/format';
import { AssetLabel, StatusBadge } from '../ui/bits';
import { Icons } from '../ui/icons';
import { Modal } from '../ui/Modal';
import { secondaryButton } from '../ui/styles';

function Box({ tone, icon: I, label, who, when, empty }: { tone: string; icon: typeof Icons.Check; label: string; who: string | null; when: string | null; empty: string }) {
  return (
    <div className="border border-[#EAE3D5] rounded-2xl p-5">
      <div className={`flex items-center gap-2 mb-3 ${tone}`}>
        <I className="w-4 h-4" />
        <span className="text-[9px] font-black uppercase tracking-widest">{label}</span>
      </div>
      <p className="font-bold text-slate-900">{who ?? '—'}</p>
      <p className={`text-[10px] font-bold uppercase tracking-widest ${when ? 'text-slate-400' : 'text-slate-300'}`}>{when ? formatDateTime(when) : empty}</p>
    </div>
  );
}

/** Everything recorded about one request: the queue's details and the history's audit record. */
export function RequestDetails({ request: r, title, onClose }: { request: RequestRow; title?: string; onClose: () => void }) {
  return (
    <Modal
      title={title ?? r.employee_name}
      subtitle={`${r.id} · ${r.employee_id}`}
      onClose={onClose}
      footer={
        <button type="button" className={secondaryButton} onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="space-y-6" data-testid="request-details">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={r.status} />
          <span className="text-[9px] font-black uppercase px-2 py-1 bg-slate-100 rounded text-slate-500">{r.type}</span>
          {r.category && <span className="text-[9px] font-black uppercase px-2 py-1 bg-slate-100 rounded text-slate-500">{r.category}</span>}
          <span className="text-[10px] font-bold text-slate-400">Sent {formatDateTime(r.requested_at)}</span>
        </div>

        <div className="bg-slate-50 p-6 rounded-2xl border border-slate-100 space-y-4">
          {r.type === RequestType.REPLACEMENT && r.replacement_service_id && (
            <div className="pb-4 border-b border-slate-200">
              <h4 className="text-[9px] font-black uppercase tracking-widest text-rose-500 mb-1">Unit to be replaced</h4>
              <p className="font-mono text-sm font-bold text-slate-800">{r.replacement_service_id}</p>
            </div>
          )}
          <div>
            <h4 className="text-[9px] font-black uppercase text-slate-400 tracking-widest mb-2">Justification</h4>
            <p className="text-sm font-medium text-slate-700 whitespace-pre-wrap break-words">{r.reason}</p>
          </div>
          {r.employee_email && <p className="text-xs font-bold text-slate-500 break-all">{r.employee_email}</p>}
          {r.return_date && <p className="text-xs font-bold text-slate-500">Return by {formatDay(r.return_date)}</p>}
        </div>

        <div>
          <h4 className="text-[9px] font-black uppercase text-slate-400 tracking-widest mb-2">Unit</h4>
          <AssetLabel asset={r.asset} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {r.rejected_at ? (
            <Box tone="text-rose-600" icon={Icons.X} label="Rejected By" who={r.rejected_by_name} when={r.rejected_at} empty="" />
          ) : (
            <Box tone="text-emerald-600" icon={Icons.Check} label="Approved By" who={r.approved_by_name} when={r.approved_at} empty="Not yet approved" />
          )}
          <Box tone="text-slate-700" icon={Icons.Laptop} label="Assigned By" who={r.assigned_by_name} when={r.assigned_at} empty="Not yet assigned" />
          <Box tone="text-amber-600" icon={Icons.History} label="Return Accepted By" who={r.return_approved_by_name} when={r.actual_return_date} empty="Not returned" />
        </div>

        {r.rejection_reason && (
          <div className="bg-rose-50 p-4 rounded-2xl border border-rose-100">
            <h4 className="text-[9px] font-black uppercase text-rose-500 tracking-widest mb-1">Reason for rejection</h4>
            <p className="text-sm text-rose-800 whitespace-pre-wrap break-words">{r.rejection_reason}</p>
          </div>
        )}
        {r.return_note && (
          <div className="bg-amber-50 p-4 rounded-2xl border border-amber-100">
            <h4 className="text-[9px] font-black uppercase text-amber-600 tracking-widest mb-1">Return note</h4>
            <p className="text-sm text-amber-900 whitespace-pre-wrap break-words">{r.return_note}</p>
          </div>
        )}
      </div>
    </Modal>
  );
}
