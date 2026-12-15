import { useCallback, useEffect, useMemo, useState } from 'react';
import { UserRole, type UserDto } from '@nexus/shared/browser';
import { ApiError } from '../api/client';
import { users as usersApi } from '../api/endpoints';
import { formatDateTime } from '../lib/format';
import { useLiveVersion } from '../state/live';
import { useSession } from '../state/session';
import { useConfirm } from '../ui/Confirm';
import { EmptyRow, FilterBar, ListError, LoadingBar, PageHeader, SearchBox } from '../ui/bits';
import { smallSelectClass, tableWrap, theadClass } from '../ui/styles';
import { useRunner } from './useActions';

export default function Users() {
  const { user: me } = useSession();
  const version = useLiveVersion('users');
  const [list, setList] = useState<UserDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const requestKey = `${version}|${attempt}`;
  const [doneKey, setDoneKey] = useState<string | null>(null);
  const loading = doneKey !== requestKey;
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const confirm = useConfirm();
  const run = useRunner();

  useEffect(() => {
    let cancelled = false;
    usersApi
      .list()
      .then((r) => {
        if (cancelled) return;
        setList(r.users);
        setError(null);
        setDoneKey(requestKey);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof ApiError ? e.message : 'Could not load users.');
        setDoneKey(requestKey);
      });
    return () => {
      cancelled = true;
    };
  }, [requestKey]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const shown = useMemo(() => {
    const s = search.trim().toLowerCase();
    const rows = list ?? [];
    // Waiting accounts first, then by name.
    const sorted = [...rows].sort((a, b) => Number(a.is_approved) - Number(b.is_approved) || a.name.localeCompare(b.name));
    return s ? sorted.filter((u) => [u.name, u.email, u.employee_id, u.mobile_number ?? ''].some((v) => v.toLowerCase().includes(s))) : sorted;
  }, [list, search]);

  async function act(u: UserDto, work: () => Promise<boolean>) {
    setBusy(u.id);
    try {
      if (await work()) reload();
    } finally {
      setBusy(null);
    }
  }

  const setApproval = (u: UserDto, approved: boolean) =>
    act(u, async () => {
      const ok = await confirm(
        approved
          ? { title: 'Approve access', message: `Let ${u.name} (${u.email}) sign in as ${u.role === UserRole.ROOT ? 'Root' : 'Admin'}?`, confirmLabel: 'Approve' }
          : { title: 'Suspend access', danger: true, confirmLabel: 'Suspend', message: `Suspend ${u.name}? They are signed out at once and can't sign in until approved again.` },
      );
      if (!ok) return false;
      return run(() => usersApi.setApproval(u.id, approved), approved ? `${u.name} can sign in.` : `${u.name} is suspended.`);
    });

  const setRole = (u: UserDto, role: UserRole) =>
    act(u, async () => {
      const ok = await confirm({
        title: 'Change role',
        message: role === UserRole.ROOT ? `Make ${u.name} a Root admin? Root admins manage users, scrap and import units, and review edits.` : `Make ${u.name} a regular Admin?`,
        confirmLabel: 'Change role',
        danger: role === UserRole.ROOT,
      });
      if (!ok) return false;
      return run(() => usersApi.setRole(u.id, role), `${u.name} is now ${role === UserRole.ROOT ? 'Root' : 'Admin'}.`);
    });

  const remove = (u: UserDto) =>
    act(u, async () => {
      const ok = await confirm({ title: 'Remove account', danger: true, confirmLabel: 'Remove', message: `Remove ${u.name}'s account? Their name stays on past records. This can't be undone.` });
      if (!ok) return false;
      return run(() => usersApi.remove(u.id), `${u.name}'s account was removed.`);
    });

  if (error && !list) return <ListError message={error} onRetry={reload} />;

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader title="Admin Clearance" subtitle="Accounts, roles and access" />
      <FilterBar>
        <SearchBox label="Search users" placeholder="Search name, email, employee ID or mobile…" value={search} onChange={setSearch} />
      </FilterBar>
      <LoadingBar show={loading} />
      <div className={tableWrap}>
        <table className="w-full text-left mobile-stack-table">
          <thead className={theadClass}>
            <tr>
              <th className="px-6 py-4">Identity</th>
              <th className="px-6 py-4">Contact</th>
              <th className="px-6 py-4">Role</th>
              <th className="px-6 py-4">Access</th>
              <th className="px-6 py-4 text-right">Control</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EAE3D5]">
            {list && shown.length === 0 ? (
              <EmptyRow colSpan={5} text="No Accounts" />
            ) : (
              shown.map((u) => {
                const self = u.id === me?.id;
                return (
                  <tr key={u.id} className="hover:bg-slate-50" data-testid="user-row">
                    <td data-label="Identity" className="px-6 py-4">
                      <p className="font-bold text-xs text-slate-900">
                        {u.name} {self && <span className="text-[9px] text-slate-400">(you)</span>}
                      </p>
                      <p className="text-[9px] font-mono text-slate-400">{u.employee_id}</p>
                    </td>
                    <td data-label="Contact" className="px-6 py-4 text-[10px] font-bold text-slate-500 break-all">
                      {u.email}
                      {u.mobile_number && <span className="block">{u.mobile_number}</span>}
                      <span className="block text-slate-300">Joined {formatDateTime(u.created_at)}</span>
                    </td>
                    <td data-label="Role" className="px-6 py-4">
                      <select
                        aria-label={`Role of ${u.name}`}
                        className={smallSelectClass}
                        value={u.role}
                        disabled={self || busy === u.id}
                        onChange={(e) => void setRole(u, e.target.value as UserRole)}
                      >
                        <option value={UserRole.ADMIN}>Admin</option>
                        <option value={UserRole.ROOT}>Root</option>
                        {u.role === UserRole.SUPER_ADMIN && <option value={UserRole.SUPER_ADMIN}>Super Admin</option>}
                      </select>
                    </td>
                    <td data-label="Access" className="px-6 py-4">
                      <span className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${u.is_approved ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
                        {u.is_approved ? 'Active' : 'Waiting / Suspended'}
                      </span>
                    </td>
                    <td data-label="Control" className="px-6 py-4 text-left md:text-right">
                      {self ? (
                        <span className="text-[10px] font-bold text-slate-300">{u.role === UserRole.SUPER_ADMIN ? 'Your account' : 'Another Root admin manages your account'}</span>
                      ) : (
                        <div className="flex md:justify-end gap-2 flex-wrap">
                          {u.is_approved ? (
                            <button type="button" disabled={busy === u.id} onClick={() => void setApproval(u, false)} className="px-3 py-1.5 bg-white border border-amber-200 text-amber-700 rounded-lg text-[9px] font-black uppercase tracking-widest disabled:opacity-40">
                              Suspend
                            </button>
                          ) : (
                            <button type="button" disabled={busy === u.id} onClick={() => void setApproval(u, true)} className="px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-[9px] font-black uppercase tracking-widest disabled:opacity-40">
                              Approve
                            </button>
                          )}
                          <button type="button" disabled={busy === u.id} onClick={() => void remove(u)} className="px-3 py-1.5 bg-white border border-rose-200 text-rose-600 rounded-lg text-[9px] font-black uppercase tracking-widest disabled:opacity-40">
                            Remove
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
