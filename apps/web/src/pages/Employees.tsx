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
  password?: string;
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
      const body = { ...v, department: v.department.trim() || null, password: editing ? undefined : v.password || undefined };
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
      {errors[k] && <p className="mt-2 px-1 text-xs font-medium text-rose-600">{errors[k]}</p>}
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
        {!editing && (
          <div className="sm:col-span-2">
            <label className={labelClass} htmlFor="emp-password">First password (optional)</label>
            <input id="emp-password" type="text" minLength={12} autoComplete="off" spellCheck={false} className={`${inputClass} font-mono`} value={v.password ?? ''} onChange={(e) => set('password', e.target.value)} />
            <p className="mt-1.5 text-sm text-ink-3">At least 12 characters. Share it with them privately; they can change it after signing in. Leave empty to set it later.</p>
            {errors.password && <p className="mt-2 px-1 text-xs font-medium text-rose-600">{errors.password}</p>}
          </div>
        )}
      </form>
    </Modal>
  );
}

function ImportReportView({ report, onClose }: { report: EmployeeImportReport; onClose: () => void }) {
  return (
    <Modal title="Import finished" subtitle="Employee directory" onClose={onClose} footer={<button type="button" className={secondaryButton} onClick={onClose}>Close</button>}>
      <p className="text-sm font-medium text-ink-2" data-testid="employee-import-summary">
        {report.added} added, {report.updated} updated, {report.skipped.length} skipped.
      </p>
      {report.skipped.length > 0 && (
        <ul className="mt-4 space-y-1 max-h-64 overflow-auto">
          {report.skipped.map((s) => (
            <li key={s.line} className="text-xs font-medium text-rose-700">
              Line {s.line}: {s.reason}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

/** Who works here: used to check sign-ins, fill in names, and close accounts when someone leaves. */
type Access = 'EMPLOYEE' | 'ADMIN' | 'ROOT';
const ACCESS_LABEL: Record<Access, string> = { EMPLOYEE: 'Employee', ADMIN: 'Admin', ROOT: 'Root' };
const rowButton = 'px-3 py-1.5 bg-surface border border-line text-ink-2 rounded-lg text-xs font-medium';
const iconButton = 'inline-flex items-center justify-center w-8 h-8 rounded-lg border border-line bg-surface text-ink-3 transition-colors duration-150 disabled:opacity-40';

const ROLE_CHIP: Record<string, string> = {
  ROOT: 'bg-accent-soft text-accent-text border-accent/30',
  ADMIN: 'bg-blue-50 text-blue-700 border-blue-200',
  EMPLOYEE: 'bg-subtle text-ink-2 border-line',
};

/** A Root sets someone's password for their first sign-in, or when they forget it. */
function SetPassword({ person, onClose }: { person: EmployeeDto; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await employees.setPassword(person.id, password);
      toast.success(`${person.name} can sign in with the new password. Share it with them privately.`);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? (Object.values(err.fieldErrors())[0] ?? err.message) : 'Could not set the password.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Set password" subtitle={`${person.name}, ${person.email}`} onClose={onClose}>
      <form onSubmit={(e) => void save(e)} className="space-y-5">
        <div>
          <label className={labelClass} htmlFor="sp-pass">New password</label>
          <input id="sp-pass" type="text" required minLength={12} autoComplete="off" spellCheck={false} className={`${inputClass} font-mono`} value={password} onChange={(e) => setPassword(e.target.value)} />
          <p className="mt-1.5 text-sm text-ink-3">At least 12 characters. They can change it after signing in. Signs them out everywhere.</p>
        </div>
        {error && <p className="text-sm text-rose-600" role="alert">{error}</p>}
        <div className="flex gap-3 justify-end">
          <button type="button" className={secondaryButton} onClick={onClose}>Cancel</button>
          <button type="submit" className={primaryButton} disabled={busy}>{busy ? 'Saving…' : 'Set password'}</button>
        </div>
      </form>
    </Modal>
  );
}

export default function Employees() {
  const { isRoot, user } = useSession();
  const version = useLiveVersion('employees', 'users');
  const { filters, set, page, setPage } = useFilters({ q: '', status: 'ACTIVE' });
  const q = useDebounced(filters.q);
  const query = useMemo(() => ({ q, status: filters.status, page, pageSize: PAGE_SIZE }), [q, filters.status, page]);
  const { data, loading, error, reload } = usePaged(employees.list, query, version);
  const [form, setForm] = useState<{ editing: EmployeeDto | null } | null>(null);
  const [report, setReport] = useState<EmployeeImportReport | null>(null);
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [settingPassword, setSettingPassword] = useState<EmployeeDto | null>(null);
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

  const me = user?.email.toLowerCase();
  /** The moves this viewer may make: Admins make Admins of employees; Roots move anyone but themselves. */
  const accessChoices = (p: EmployeeDto): Access[] => {
    const now = p.role ?? 'EMPLOYEE';
    if (p.email.toLowerCase() === me) return [];
    // Someone who has left can only lose staff access, never gain it.
    if (p.status !== 'ACTIVE') return isRoot && now !== 'EMPLOYEE' ? ['EMPLOYEE'] : [];
    if (isRoot) return (['EMPLOYEE', 'ADMIN', 'ROOT'] as Access[]).filter((a) => a !== now);
    return now === 'EMPLOYEE' ? ['ADMIN'] : [];
  };

  const changeAccess = async (p: EmployeeDto, access: Access) => {
    const ok = await confirm({
      title: `Make ${ACCESS_LABEL[access]}`,
      confirmLabel: `Make ${ACCESS_LABEL[access]}`,
      danger: access === 'EMPLOYEE',
      message:
        access === 'EMPLOYEE'
          ? `${p.name} loses staff access and is signed out of the admin console. They keep signing in as an employee with the same password.`
          : `${p.name} becomes ${access === 'ROOT' ? 'a Root' : 'an Admin'} and signs in under Staff with the password they use now.`,
    });
    if (!ok) return;
    setBusy(p.id);
    try {
      if (await run(() => employees.setAccess(p.id, access), `${p.name} is now ${access === 'EMPLOYEE' ? 'an Employee' : access === 'ROOT' ? 'a Root' : 'an Admin'}.`)) reload();
    } finally {
      setBusy(null);
    }
  };

  const remove = async (p: EmployeeDto) => {
    const ok = await confirm({ title: 'Delete employee', danger: true, confirmLabel: 'Delete', message: `Delete ${p.name} (${p.employee_id}) from the directory? They can no longer sign in. Their past requests stay in the records.` });
    if (!ok) return;
    setBusy(p.id);
    try {
      if (await run(() => employees.remove(p.id), `${p.name} was deleted.`)) reload();
    } finally {
      setBusy(null);
    }
  };

  const setStatus = async (p: EmployeeDto, status: 'ACTIVE' | 'LEFT') => {
    const ok = await confirm(
      status === 'LEFT'
        ? { title: 'Mark as left', danger: true, confirmLabel: 'Mark as left', message: `Mark ${p.name} as left? They are signed out and can't sign in to send requests. Use Offboarding to get their devices back.` }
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
          <>
            {isRoot && (
            <>
              <input ref={fileInput} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void onFile(e)} data-testid="employee-csv-input" />
              <button type="button" className={secondaryButton} disabled={importing} onClick={() => fileInput.current?.click()} title="Columns: Employee ID, Name, Email, Department">
                <Icons.Upload className="w-4 h-4" /> {importing ? 'Importing…' : 'Import CSV'}
              </button>
            </>
            )}
            <button type="button" className={primaryButton} onClick={() => setForm({ editing: null })}>
              <Icons.Plus className="w-4 h-4" /> Add employee
            </button>
          </>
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
              <th className="px-4 sm:px-6 py-3">Person</th>
              <th className="px-4 sm:px-6 py-3">Email</th>
              <th className="px-4 sm:px-6 py-3">Department</th>
              <th className="px-4 sm:px-6 py-3">Role</th>
              <th className="px-4 sm:px-6 py-3">Status</th>
              <th className="px-4 sm:px-6 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data && data.items.length === 0 ? (
              <EmptyRow colSpan={6} text="No employees match" />
            ) : (
              data?.items.map((p) => (
                <tr key={p.id} className="hover:bg-subtle" data-testid="employee-row">
                  <td data-label="Person" className="px-4 sm:px-6 py-3">
                    <p className="font-medium text-xs text-ink">{p.name}</p>
                    <p className="text-xs font-mono text-ink-3">{p.employee_id}</p>
                  </td>
                  <td data-label="Email" className="px-4 sm:px-6 py-3 text-xs text-ink-3 break-all">{p.email}</td>
                  <td data-label="Department" className="px-4 sm:px-6 py-3 text-sm text-ink-2">{p.department ?? '—'}</td>
                  <td data-label="Role" className="px-4 sm:px-6 py-3">
                    <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-medium border ${ROLE_CHIP[p.role ?? 'EMPLOYEE']}`}>
                      {p.role === 'ROOT' ? 'Root' : p.role === 'ADMIN' ? 'Admin' : 'Employee'}
                    </span>
                    {!p.has_password && <p className="text-xs text-ink-3 mt-1">No password yet</p>}
                  </td>
                  <td data-label="Status" className="px-4 sm:px-6 py-3">
                    <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-medium border ${p.status === 'ACTIVE' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-ink-3 border-line'}`}>
                      {p.status === 'ACTIVE' ? 'Working here' : 'Left'}
                    </span>
                    {p.left_at && <p className="text-xs text-ink-3 mt-1">{formatDateTime(p.left_at)}</p>}
                  </td>
                  <td data-label="Actions" className="px-4 sm:px-6 py-3 text-left md:text-right">
                    <div className="flex md:justify-end items-center gap-2 flex-wrap">
                      {accessChoices(p).length > 0 && (
                        <select
                          aria-label={`Change access for ${p.name}`}
                          className="h-8 pl-2 pr-7 bg-surface border border-line text-ink-2 rounded-lg text-xs font-medium"
                          value=""
                          disabled={busy === p.id}
                          onChange={(e) => void changeAccess(p, e.target.value as Access)}
                        >
                          <option value="" disabled>
                            Change access
                          </option>
                          {accessChoices(p).map((a) => (
                            <option key={a} value={a}>
                              Make {ACCESS_LABEL[a]}
                            </option>
                          ))}
                        </select>
                      )}
                      {p.role === 'EMPLOYEE' && (
                        <button
                          type="button"
                          onClick={() => setSettingPassword(p)}
                          className={`${iconButton} hover:text-accent-text hover:border-accent/40 hover:bg-accent-soft`}
                          aria-label={`${p.has_password ? 'Reset password' : 'Set password'} for ${p.name}`}
                          title={p.has_password ? 'Reset password' : 'Set password'}
                        >
                          <Icons.Key className="w-4 h-4" />
                        </button>
                      )}
                      {isRoot && (
                        <button type="button" onClick={() => setForm({ editing: p })} className={rowButton}>
                          Edit
                        </button>
                      )}
                      {/* Staff keep their console access until a Root makes them an Employee, so they can't be marked as left first. */}
                      {isRoot && (p.status !== 'ACTIVE' || (p.role ?? 'EMPLOYEE') === 'EMPLOYEE') && (
                        <button
                          type="button"
                          disabled={busy === p.id}
                          onClick={() => void setStatus(p, p.status === 'ACTIVE' ? 'LEFT' : 'ACTIVE')}
                          className="px-3 py-1.5 bg-surface border border-amber-200 text-amber-700 rounded-lg text-xs font-medium disabled:opacity-40"
                        >
                          {p.status === 'ACTIVE' ? 'Mark as left' : 'Mark as active'}
                        </button>
                      )}
                      {p.role === 'EMPLOYEE' && (
                        <button
                          type="button"
                          disabled={busy === p.id}
                          onClick={() => void remove(p)}
                          className={`${iconButton} hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50`}
                          aria-label={`Delete ${p.name}`}
                          title="Delete"
                        >
                          <Icons.Trash className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {data && <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} capped={data.capped} onPage={setPage} />}
      {settingPassword && (
        <SetPassword
          person={settingPassword}
          onClose={() => {
            setSettingPassword(null);
            reload();
          }}
        />
      )}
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
