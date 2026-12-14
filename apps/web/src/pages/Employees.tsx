import { useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import type { EmployeeDto, EmployeeImportReport } from '@nexus/shared/browser';
import { ApiError } from '../api/client';
import { employees } from '../api/endpoints';
import { formatDateTime } from '../lib/format';
import { useLiveVersion } from '../state/live';
import { useSession } from '../state/session';
import { useDebounced, useFilters, usePaged } from '../state/usePaged';
import { EmptyRow, FilterBar, FilterSelect, ListError, LoadingBar, PageHeader, Pagination, SearchBox } from '../ui/bits';
import { useConfirm } from '../ui/Confirm';
import { Icons } from '../ui/icons';
import { Modal } from '../ui/Modal';
import { inputClass, labelClass, primaryButton, secondaryButton, tableWrap, theadClass } from '../ui/styles';
import { useToast } from '../ui/Toast';
import { useRunner } from './useActions';

const PAGE_SIZE = 50;

interface Values {
  employeeId: string;
  name: string;
  email: string;
  department: string;
}

function EmployeeForm({ editing, onClose, onSaved }: { editing: EmployeeDto | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [v, setV] = useState<Values>(
    editing ? { employeeId: editing.employee_id, name: editing.name, email: editing.email, department: editing.department ?? '' } : { employeeId: '', name: '', email: '', department: '' },
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const set = (k: keyof Values, value: string) => setV((x) => ({ ...x, [k]: value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrors({});
    try {
      const body = { ...v, department: v.department.trim() || null };
      if (editing) await employees.update(editing.id, body);
      else await employees.create(body);
      toast.success(editing ? `${v.name} was updated.` : `${v.name} was added.`);
      onSaved();
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fieldErrors());
        toast.error(err.message);
      } else toast.error('Something went wrong. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const field = (k: keyof Values, label: string, type = 'text', required = true) => (
    <div>
      <label className={labelClass} htmlFor={`emp-${k}`}>
        {label}
      </label>
      <input id={`emp-${k}`} type={type} required={required} maxLength={k === 'email' ? 254 : 120} className={inputClass} value={v[k]} onChange={(e) => set(k, e.target.value)} />
      {errors[k] && <p className="mt-2 px-1 text-xs font-bold text-rose-600">{errors[k]}</p>}
    </div>
  );

  return (
    <Modal
      title={editing ? 'Edit employee' : 'Add employee'}
      subtitle="Employee directory"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={secondaryButton} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="employee-form" className={primaryButton} disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <form id="employee-form" onSubmit={(e) => void submit(e)} className="grid grid-cols-1 sm:grid-cols-2 gap-5">
        {field('employeeId', 'Employee ID')}
        {field('name', 'Full name')}
        {field('email', 'Work email', 'email')}
        {field('department', 'Department (optional)', 'text', false)}
      </form>
    </Modal>
  );
}

function ImportReportView({ report, onClose }: { report: EmployeeImportReport; onClose: () => void }) {
  return (
    <Modal title="Import finished" subtitle="Employee directory" onClose={onClose} footer={<button type="button" className={secondaryButton} onClick={onClose}>Close</button>}>
      <p className="text-sm font-bold text-slate-700" data-testid="employee-import-summary">
        {report.added} added, {report.updated} updated, {report.skipped.length} skipped.
      </p>
      {report.skipped.length > 0 && (
        <ul className="mt-4 space-y-1 max-h-64 overflow-auto">
          {report.skipped.map((s) => (
            <li key={s.line} className="text-xs font-bold text-rose-700">
              Line {s.line}: {s.reason}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

/** Who works here: used to check sign-ins, fill in names, and close accounts when someone leaves. */
export default function Employees() {
  const { isRoot } = useSession();
  const version = useLiveVersion('employees');
  const { filters, set, page, setPage } = useFilters({ q: '', status: 'ACTIVE' });
  const q = useDebounced(filters.q);
  const query = useMemo(() => ({ q, status: filters.status, page, pageSize: PAGE_SIZE }), [q, filters.status, page]);
  const { data, loading, error, reload } = usePaged(employees.list, query, version);
  const [form, setForm] = useState<{ editing: EmployeeDto | null } | null>(null);
  const [report, setReport] = useState<EmployeeImportReport | null>(null);
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const confirm = useConfirm();
  const run = useRunner();
  const toast = useToast();

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImporting(true);
    try {
      const r = await employees.import(await file.text());
      setReport(r.report);
      reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not import that file.');
    } finally {
      setImporting(false);
    }
  };

  const setStatus = async (p: EmployeeDto, status: 'ACTIVE' | 'LEFT') => {
    const ok = await confirm(
      status === 'LEFT'
        ? { title: 'Mark as left', danger: true, confirmLabel: 'Mark as left', message: `Mark ${p.name} as left? They are signed out and can't sign in to send requests. Use Offboarding to get their units back.` }
        : { title: 'Mark as active', confirmLabel: 'Mark as active', message: `Mark ${p.name} as working here again?` },
    );
    if (!ok) return;
    setBusy(p.id);
    try {
      if (await run(() => employees.setStatus(p.id, status), status === 'LEFT' ? `${p.name} is marked as left.` : `${p.name} is active again.`)) reload();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader
        title="Employees"
        subtitle="The directory used for sign-in and offboarding"
        actions={
          isRoot && (
            <>
              <input ref={fileInput} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void onFile(e)} data-testid="employee-csv-input" />
              <button type="button" className={secondaryButton} disabled={importing} onClick={() => fileInput.current?.click()} title="Columns: Employee ID, Name, Email, Department">
                <Icons.Upload className="w-4 h-4" /> {importing ? 'Importing…' : 'Import CSV'}
              </button>
              <button type="button" className={primaryButton} onClick={() => setForm({ editing: null })}>
                <Icons.Plus className="w-4 h-4" /> Add employee
              </button>
            </>
          )
        }
      />
      <FilterBar>
        <SearchBox label="Search employees" placeholder="Search name, employee ID, email or department…" value={filters.q} onChange={(v) => set('q', v)} />
        <FilterSelect label="Status" allLabel="Everyone" value={filters.status} onChange={(v) => set('status', v)} options={[{ value: 'ACTIVE', label: 'Working here' }, { value: 'LEFT', label: 'Left' }]} />
      </FilterBar>
      <LoadingBar show={loading} />
      {error && <ListError message={error} onRetry={reload} />}
      <div className={tableWrap}>
        <table className="w-full text-left mobile-stack-table">
          <thead className={theadClass}>
            <tr>
              <th className="px-6 py-4">Person</th>
              <th className="px-6 py-4">Email</th>
              <th className="px-6 py-4">Department</th>
              <th className="px-6 py-4">Status</th>
              {isRoot && <th className="px-6 py-4 text-right">Control</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EAE3D5]">
            {data && data.items.length === 0 ? (
              <EmptyRow colSpan={isRoot ? 5 : 4} text="No employees match" />
            ) : (
              data?.items.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50" data-testid="employee-row">
                  <td data-label="Person" className="px-6 py-4">
                    <p className="font-bold text-xs text-slate-900">{p.name}</p>
                    <p className="text-[9px] font-mono text-slate-400">{p.employee_id}</p>
                  </td>
                  <td data-label="Email" className="px-6 py-4 text-[10px] font-bold text-slate-500 break-all">{p.email}</td>
                  <td data-label="Department" className="px-6 py-4 text-xs font-bold text-slate-600">{p.department ?? '—'}</td>
                  <td data-label="Status" className="px-6 py-4">
                    <span className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${p.status === 'ACTIVE' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'}`}>
                      {p.status === 'ACTIVE' ? 'Working here' : 'Left'}
                    </span>
                    {p.left_at && <p className="text-[9px] font-bold text-slate-400 mt-1">{formatDateTime(p.left_at)}</p>}
                  </td>
                  {isRoot && (
                    <td data-label="Control" className="px-6 py-4 text-left md:text-right">
                      <div className="flex md:justify-end gap-2 flex-wrap">
                        <button type="button" onClick={() => setForm({ editing: p })} className="px-3 py-1.5 bg-white border border-[#EAE3D5] text-slate-700 rounded-lg text-[9px] font-black uppercase tracking-widest">
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={busy === p.id}
                          onClick={() => void setStatus(p, p.status === 'ACTIVE' ? 'LEFT' : 'ACTIVE')}
                          className="px-3 py-1.5 bg-white border border-amber-200 text-amber-700 rounded-lg text-[9px] font-black uppercase tracking-widest disabled:opacity-40"
                        >
                          {p.status === 'ACTIVE' ? 'Mark as left' : 'Mark as active'}
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {data && <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} capped={data.capped} onPage={setPage} />}
      {form && (
        <EmployeeForm
          editing={form.editing}
          onClose={() => setForm(null)}
          onSaved={() => {
            setForm(null);
            reload();
          }}
        />
      )}
      {report && <ImportReportView report={report} onClose={() => setReport(null)} />}
    </div>
  );
}
