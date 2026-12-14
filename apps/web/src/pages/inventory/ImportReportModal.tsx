import { useState } from 'react';
import type { ImportReport } from '@nexus/shared/browser';
import { useSession } from '../../state/session';
import { Icons } from '../../ui/icons';
import { Modal } from '../../ui/Modal';
import { primaryButton, secondaryButton } from '../../ui/styles';
import { useToast } from '../../ui/Toast';
import { downloadImportPdf } from './importPdf';

const SHOWN = 200;

export function ImportReportModal({ report, onClose }: { report: ImportReport; onClose: () => void }) {
  const { user } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function pdf() {
    setBusy(true);
    try {
      await downloadImportPdf(report, user?.name ?? 'Admin');
    } catch {
      toast.error('Could not build the PDF.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Bulk Import Report"
      subtitle={`${report.total} rows read`}
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className={secondaryButton} onClick={onClose}>
            Close
          </button>
          <button type="button" className={primaryButton} disabled={busy} onClick={() => void pdf()}>
            <Icons.Download className="w-4 h-4" /> {busy ? 'Building…' : 'Download PDF'}
          </button>
        </>
      }
    >
      <div className="space-y-6" data-testid="import-report">
        <div className="grid grid-cols-3 gap-4">
          <div className="p-4 rounded-2xl bg-slate-50 border border-slate-100">
            <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">Rows</p>
            <p className="text-2xl font-black text-slate-900">{report.total}</p>
          </div>
          <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-100">
            <p className="text-[9px] font-black uppercase tracking-widest text-emerald-600">Imported</p>
            <p className="text-2xl font-black text-emerald-800" data-testid="import-success-count">{report.successCount}</p>
          </div>
          <div className="p-4 rounded-2xl bg-rose-50 border border-rose-100">
            <p className="text-[9px] font-black uppercase tracking-widest text-rose-500">Rejected</p>
            <p className="text-2xl font-black text-rose-800" data-testid="import-rejected-count">{report.rejected.length}</p>
          </div>
        </div>
        {report.rejected.length > 0 && (
          <div>
            <h4 className="text-[10px] font-black uppercase tracking-widest text-rose-500 mb-2">Rejected rows</h4>
            <div className="max-h-72 overflow-auto rounded-2xl border border-rose-100">
              <table className="w-full text-left text-xs">
                <thead className="bg-rose-50 text-[9px] font-black uppercase tracking-widest text-rose-500 sticky top-0">
                  <tr>
                    <th className="px-3 py-2">Row</th>
                    <th className="px-3 py-2">Serial</th>
                    <th className="px-3 py-2">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rose-50">
                  {report.rejected.slice(0, SHOWN).map((r) => (
                    <tr key={`${r.row}-${r.serial}`}>
                      <td className="px-3 py-2 font-mono">{r.row}</td>
                      <td className="px-3 py-2 font-mono break-all">{r.serial || '—'}</td>
                      <td className="px-3 py-2 text-rose-700">{r.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {report.rejected.length > SHOWN && <p className="text-[10px] font-bold text-slate-400 mt-2">The PDF lists all {report.rejected.length} rejected rows.</p>}
          </div>
        )}
      </div>
    </Modal>
  );
}
