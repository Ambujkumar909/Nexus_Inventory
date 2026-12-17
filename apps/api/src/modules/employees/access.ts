import { UserRole } from '@nexus/shared';
import { inTransaction, type Db } from '../../db/database';
import type { Actor } from '../../platform/actor';
import { badRequest, conflict, notFound } from '../../platform/errors';
import { grantStaff, hashPassword, passwordProblem, revokeStaff, visibleStaffLogin } from '../identity';
import * as requests from '../requests';

export type Access = 'EMPLOYEE' | 'ADMIN' | 'ROOT';

/**
 * Makes someone in the directory an Employee, Admin or Root. Who may do what is
 * checked in the identity module (Admins make Admins; Roots do the rest). One
 * password per person: it moves to the staff account and back.
 */
export async function changeAccess(db: Db, actor: Actor, id: string, access: Access): Promise<void> {
  // Retried if Postgres picks it as a deadlock victim (two Roots changing each other at once).
  await inTransaction(db, async (trx) => {
    const person = await trx
      .selectFrom('employees')
      .select(['id', 'employee_id', 'name', 'email', 'status', 'password_hash'])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!person) throw notFound('That person is no longer in the directory.');
    if (access === 'EMPLOYEE') {
      const hash = await revokeStaff(trx, actor, person.email);
      if (hash) await trx.updateTable('employees').set({ password_hash: hash }).where('id', '=', id).execute();
      return;
    }
    if (person.status !== 'ACTIVE') throw conflict('This person has left. Mark them as active first.');
    const role = access === 'ROOT' ? UserRole.ROOT : UserRole.ADMIN;
    await grantStaff(trx, actor, { name: person.name, employeeId: person.employee_id, email: person.email }, role, person.password_hash);
    // From now on they sign in everywhere with the staff password.
    await trx.updateTable('employees').set({ password_hash: null }).where('id', '=', id).execute();
  });
}

/** The hash for a first password given when someone is added, after the same checks as setting one later. */
export async function firstPasswordHash(db: Db, email: string, password: string | undefined): Promise<string | null> {
  if (!password) return null;
  if (await visibleStaffLogin(db, email)) throw badRequest('This email has a staff account; they sign in with that password.');
  const weak = passwordProblem(password, { email });
  if (weak) throw badRequest(weak);
  return hashPassword(password);
}

/**
 * An Admin or Root removes someone from the directory. Staff lose staff access first; anyone
 * holding a device, or with a request still waiting to be approved or handed a device, keeps their entry.
 */
export async function deleteEmployee(db: Db, id: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const person = await trx.selectFrom('employees').select(['employee_id', 'email']).where('id', '=', id).forUpdate().executeTakeFirst();
    if (!person) throw notFound('That person is no longer in the directory.');
    if (await visibleStaffLogin(trx, person.email)) throw conflict('This person has staff access. Make them an Employee first.');
    // The per-person lock every new request takes, so none can be sent while we look.
    await requests.lockEmployeeRequests(trx, person.employee_id);
    // Only open loans: nothing returned after the far future.
    const out = await requests.loansForEmployee(trx, person.employee_id, '9999-12-31');
    if (out.length) throw conflict(`${out.length} device${out.length === 1 ? ' is' : 's are'} still with this person. Take ${out.length === 1 ? 'it' : 'them'} back first.`);
    const open = await requests.countOpenForEmployee(trx, person.employee_id);
    if (open) throw conflict(`${open} request${open === 1 ? ' from this person is' : 's from this person are'} still open. Reject or finish ${open === 1 ? 'it' : 'them'} first.`);
    await trx.deleteFrom('employees').where('id', '=', id).execute();
  });
}
