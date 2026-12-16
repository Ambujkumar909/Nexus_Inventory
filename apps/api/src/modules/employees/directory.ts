import { sql } from 'kysely';
import { parseCsv, type EmployeeInput, type EmployeeStatus } from '@nexus/shared';
import type { Db, Executor } from '../../db/database';
import { badRequest, notFound } from '../../platform/errors';
import { likeContains, lowered } from '../../platform/search';
import { deleteSessionsOf } from './sessions';

export interface EmployeeDto {
  id: string;
  employee_id: string;
  name: string;
  email: string;
  department: string | null;
  status: EmployeeStatus;
  left_at: string | null;
  created_at: string;
  updated_at: string;
}

const COLUMNS = ['id', 'employee_id', 'name', 'email', 'department', 'status', 'left_at', 'created_at', 'updated_at'] as const;

export async function listEmployees(db: Executor, q: { q?: string; status?: EmployeeStatus; page: number; pageSize: number }) {
  let query = db.selectFrom('employees');
  if (q.status) query = query.where('status', '=', q.status);
  if (q.q) {
    const like = likeContains(q.q);
    query = query.where((eb) => eb.or([eb(sql`lower(name)`, 'like', like), eb(sql`lower(employee_id)`, 'like', like), eb('email', 'like', like)]));
  }
  const [items, count] = await Promise.all([
    query.select(COLUMNS).orderBy(sql`lower(name)`).orderBy('id').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
    query.select((eb) => eb.fn.countAll<string>().as('n')).executeTakeFirstOrThrow(),
  ]);
  return { items: items as EmployeeDto[], total: Number(count.n), page: q.page, pageSize: q.pageSize, capped: false };
}

export async function getEmployee(db: Executor, id: string): Promise<EmployeeDto | undefined> {
  return db.selectFrom('employees').select(COLUMNS).where('id', '=', id).executeTakeFirst() as Promise<EmployeeDto | undefined>;
}

/** Looks someone up by their employee ID, in any letter case. */
export async function findByEmployeeId(db: Executor, employeeId: string): Promise<EmployeeDto | undefined> {
  return db
    .selectFrom('employees')
    .select(COLUMNS)
    .where(sql`lower(employee_id)`, '=', lowered(employeeId.trim()))
    .executeTakeFirst() as Promise<EmployeeDto | undefined>;
}

export async function createEmployee(db: Executor, input: EmployeeInput, passwordHash: string | null = null): Promise<EmployeeDto> {
  return db
    .insertInto('employees')
    .values({ employee_id: input.employeeId, name: input.name, email: input.email, department: input.department || null, password_hash: passwordHash })
    .returning(COLUMNS)
    .executeTakeFirstOrThrow() as Promise<EmployeeDto>;
}

export async function updateEmployee(db: Executor, id: string, input: EmployeeInput): Promise<EmployeeDto> {
  const row = await db
    .updateTable('employees')
    .set({ employee_id: input.employeeId, name: input.name, email: input.email, department: input.department || null })
    .where('id', '=', id)
    .returning(COLUMNS)
    .executeTakeFirst();
  if (!row) throw notFound('That person is no longer in the directory.');
  return row as EmployeeDto;
}

/** Marks someone as left (they lose access at once) or back as active. */
export async function setEmployeeStatus(db: Executor, id: string, status: EmployeeStatus): Promise<EmployeeDto> {
  const row = await db
    .updateTable('employees')
    .set({ status, left_at: status === 'LEFT' ? sql<string>`coalesce(left_at, now())` : null })
    .where('id', '=', id)
    .returning(COLUMNS)
    .executeTakeFirst();
  if (!row) throw notFound('That person is no longer in the directory.');
  if (status === 'LEFT') await deleteSessionsOf(db, id);
  return row as EmployeeDto;
}

/** Marks the person with this employee ID as left, if they are in the directory. */
export async function markLeftByEmployeeId(db: Executor, employeeId: string): Promise<boolean> {
  const found = await findByEmployeeId(db, employeeId);
  if (!found) return false;
  await setEmployeeStatus(db, found.id, 'LEFT');
  return true;
}

export interface EmployeeImportReport {
  added: number;
  updated: number;
  skipped: { line: number; reason: string }[];
}

const HEADERS = { employeeId: ['employee id', 'employee_id', 'id'], name: ['name', 'full name'], email: ['email', 'work email'], department: ['department', 'team'] };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Adds or updates people from a CSV (Employee ID, Name, Email, Department).
 * A row matching an existing employee ID updates that person; bad rows are
 * skipped with a reason, and the rest still go in.
 */
export async function importEmployees(db: Db, csv: string): Promise<EmployeeImportReport> {
  const rows = parseCsv(csv);
  if (rows.length < 2) throw badRequest('The file needs a header row and at least one person.');
  const header = rows[0]!.cells.map((c) => c.trim().toLowerCase());
  const col = (names: string[]) => header.findIndex((h) => names.includes(h));
  const idx = { employeeId: col(HEADERS.employeeId), name: col(HEADERS.name), email: col(HEADERS.email), department: col(HEADERS.department) };
  if (idx.employeeId < 0 || idx.name < 0 || idx.email < 0) throw badRequest('The header row needs Employee ID, Name and Email columns.');
  if (rows.length > 20_001) throw badRequest('Please import at most 20,000 people at a time.');

  const report: EmployeeImportReport = { added: 0, updated: 0, skipped: [] };
  const seenIds = new Set<string>();
  const seenEmails = new Set<string>();
  for (const row of rows.slice(1)) {
    const cell = (i: number) => (i >= 0 ? (row.cells[i] ?? '').replace(/\0/g, '').trim() : '');
    const employeeId = cell(idx.employeeId);
    const name = cell(idx.name);
    const email = cell(idx.email).toLowerCase();
    const department = cell(idx.department) || null;
    if (!employeeId || employeeId.length > 40) {
      report.skipped.push({ line: row.line, reason: 'Missing or too long employee ID' });
      continue;
    }
    if (!name || name.length > 120) {
      report.skipped.push({ line: row.line, reason: 'Missing or too long name' });
      continue;
    }
    if (!EMAIL.test(email) || email.length > 254) {
      report.skipped.push({ line: row.line, reason: 'Not a valid email' });
      continue;
    }
    if (department && department.length > 120) {
      report.skipped.push({ line: row.line, reason: 'Department is too long' });
      continue;
    }
    const key = employeeId.toLowerCase();
    if (seenIds.has(key) || seenEmails.has(email)) {
      report.skipped.push({ line: row.line, reason: 'Appears twice in the file' });
      continue;
    }
    seenIds.add(key);
    seenEmails.add(email);
    // One savepoint per row, so a clash on one row (an email used by someone else) skips only that row.
    try {
      await db.transaction().execute(async (trx) => {
        const existing = await findByEmployeeId(trx, employeeId);
        if (existing) {
          await trx.updateTable('employees').set({ name, email, department }).where('id', '=', existing.id).execute();
          report.updated += 1;
        } else {
          await trx.insertInto('employees').values({ employee_id: employeeId, name, email, department }).execute();
          report.added += 1;
        }
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') report.skipped.push({ line: row.line, reason: 'Email already belongs to someone else in the directory' });
      else throw err;
    }
  }
  return report;
}
