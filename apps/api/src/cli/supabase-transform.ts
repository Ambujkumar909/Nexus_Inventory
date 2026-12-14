/**
 * Pure mapping from the old Supabase tables to the new schema. Kept separate
 * from the database code so it can be tested on its own.
 */
import { randomBytes } from 'node:crypto';
import {
  ASSET_CATEGORIES,
  AssetStatus,
  EDITABLE_ASSET_FIELDS,
  RequestStatus,
  RevisionStatus,
  UserRole,
  isIsoDate,
  type AssetCategory,
  type RequestType,
} from '@nexus/shared';

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());
const ts = (v: unknown): string | null => {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const date = (v: unknown): string | null => {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = str(v)?.slice(0, 10) ?? null;
  return s && isIsoDate(s) ? s : null;
};
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  (allowed as readonly string[]).includes(String(v)) ? (v as T) : fallback;

export interface SourceData {
  authUsers: Row[];
  profiles: Row[];
  laptops: Row[];
  requests: Row[];
  edits: Row[];
}

export interface Report {
  notes: string[];
  counts: Record<string, number>;
}

export interface Transformed {
  users: Row[];
  assets: Row[];
  requests: Row[];
  revisions: Row[];
  report: Report;
}

/** An unusable hash for accounts without a Supabase password: reset with the reset-password command. */
const lockedHash = () => `!locked-${randomBytes(12).toString('hex')}`;

export function transform(src: SourceData, existingEmails: Set<string> = new Set()): Transformed {
  const notes: string[] = [];
  const authById = new Map(src.authUsers.map((u) => [String(u.id), u]));

  // ---- users
  const users: Row[] = [];
  const emails = new Set(existingEmails);
  const employeeIds = new Set<string>();
  const userIdByName = new Map<string, string | null>();
  for (const p of src.profiles) {
    const id = String(p.id);
    const auth = authById.get(id);
    const email = (str(p.email) ?? str(auth?.email))?.toLowerCase();
    if (!email) {
      notes.push(`Skipped profile ${id}: it has no email.`);
      continue;
    }
    if (emails.has(email)) {
      notes.push(`Skipped profile ${email}: an account with that email already exists.`);
      continue;
    }
    let employeeId = str(p.employee_id) ?? `LEGACY-${id.slice(0, 8)}`;
    if (employeeIds.has(employeeId.toLowerCase())) {
      const renamed = `${employeeId}-${id.slice(0, 4)}`;
      notes.push(`Profile ${email}: employee ID ${employeeId} was used twice, stored as ${renamed}.`);
      employeeId = renamed;
    }
    const role = p.role === UserRole.ROOT ? UserRole.ROOT : UserRole.ADMIN;
    const hash = str(auth?.encrypted_password);
    if (!hash) notes.push(`Account ${email} has no password in Supabase. Set one with reset-password.`);
    emails.add(email);
    employeeIds.add(employeeId.toLowerCase());
    const name = str(p.name) ?? email;
    userIdByName.set(name.toLowerCase(), userIdByName.has(name.toLowerCase()) ? null : id);
    users.push({
      id,
      email,
      name,
      employee_id: employeeId,
      mobile_number: str(p.mobile_number),
      role,
      is_approved: role === UserRole.ROOT ? true : p.is_approved === true,
      password_hash: hash ?? lockedHash(),
      created_at: ts(p.created_at) ?? new Date().toISOString(),
    });
  }
  // The old app stored who did things by name. Link to a user only when the name is unique.
  const byName = (name: string | null) => (name ? (userIdByName.get(name.toLowerCase()) ?? null) : null);

  // ---- assets
  const assets: Row[] = [];
  const keptIdBySerial = new Map<string, string>();
  const keptIdByTag = new Map<string, string>();
  const remap = new Map<string, string>(); // skipped duplicate id -> kept id
  const sortedLaptops = [...src.laptops].sort((a, b) => String(ts(a.created_at)).localeCompare(String(ts(b.created_at))));
  for (const l of sortedLaptops) {
    const id = String(l.id);
    const serial = str(l.serial_number);
    const tag = str(l.service_id) ?? serial;
    const brand = str(l.brand);
    if (!serial || !tag || !brand) {
      notes.push(`Skipped unit ${id}: missing serial, service ID or brand.`);
      continue;
    }
    const dupOf = keptIdBySerial.get(serial.toLowerCase()) ?? keptIdByTag.get(tag.toLowerCase());
    if (dupOf) {
      notes.push(`Skipped unit ${serial} (${id}): same serial or service ID as ${dupOf}. Its requests now point to that unit.`);
      remap.set(id, dupOf);
      continue;
    }
    const category = ASSET_CATEGORIES.find((c) => c.toLowerCase() === String(l.category ?? '').toLowerCase()) ?? 'Laptop';
    if (String(l.category ?? '').toLowerCase() !== category.toLowerCase()) {
      notes.push(`Unit ${serial}: category '${String(l.category)}' is unknown, stored as Laptop.`);
    }
    const status = oneOf(l.status, Object.values(AssetStatus), AssetStatus.AVAILABLE);
    keptIdBySerial.set(serial.toLowerCase(), id);
    keptIdByTag.set(tag.toLowerCase(), id);
    const scrappedBy = str(l.scrapped_by);
    const registeredBy = str(l.registered_by);
    assets.push({
      id,
      serial_number: serial,
      service_id: tag,
      brand,
      model: str(l.model) ?? '',
      specs: str(l.specs) ?? '',
      category: category as AssetCategory,
      status,
      last_assigned_to: status === AssetStatus.ASSIGNED ? str(l.last_assigned_to) : null,
      purchase_date: date(l.purchase_date),
      registered_by_id: byName(registeredBy),
      registered_by_name: registeredBy,
      scrapped_by_id: status === AssetStatus.SCRAP ? byName(scrappedBy) : null,
      scrapped_by_name: status === AssetStatus.SCRAP ? scrappedBy : null,
      scrapped_at: status === AssetStatus.SCRAP ? (ts(l.scrapped_at) ?? ts(l.created_at) ?? new Date().toISOString()) : null,
      created_at: ts(l.created_at) ?? new Date().toISOString(),
    });
  }
  const assetById = new Map(assets.map((a) => [String(a.id), a]));

  // ---- requests
  const requests: Row[] = [];
  const seenIds = new Set<string>();
  const openLoanByAsset = new Map<string, Row>();
  const sortedRequests = [...src.requests].sort((a, b) =>
    String(ts(a.assigned_at) ?? ts(a.requested_at)).localeCompare(String(ts(b.assigned_at) ?? ts(b.requested_at))),
  );
  for (const r of sortedRequests) {
    const id = str(r.id);
    if (!id || seenIds.has(id.toUpperCase())) {
      notes.push(`Skipped request ${id ?? '(no id)'}: missing or repeated ID.`);
      continue;
    }
    const employeeId = str(r.employee_id);
    const employeeName = str(r.employee_name);
    if (!employeeId || !employeeName) {
      notes.push(`Skipped request ${id}: missing employee ID or name.`);
      continue;
    }
    seenIds.add(id.toUpperCase());
    let status = oneOf(r.status, Object.values(RequestStatus), RequestStatus.PENDING);
    const rawAsset = str(r.assigned_laptop_id);
    const assetId = rawAsset ? (remap.get(rawAsset) ?? (assetById.has(rawAsset) ? rawAsset : null)) : null;
    if (rawAsset && !assetId) notes.push(`Request ${id}: its unit ${rawAsset} no longer exists, link removed.`);
    const returnNote: string | null = null;
    let actualReturn = ts(r.actual_return_date);
    if (status === RequestStatus.ASSIGNED && !assetId) {
      status = RequestStatus.APPROVED;
      notes.push(`Request ${id} was Assigned with no unit, stored as Approved.`);
    }
    const row: Row = {
      id,
      employee_id: employeeId,
      employee_name: employeeName,
      employee_email: str(r.employee_email)?.toLowerCase() ?? null,
      type: oneOf(r.type, ['PERMANENT', 'TEMPORARY', 'REPLACEMENT'] as RequestType[], 'PERMANENT'),
      category: assetId ? (assetById.get(assetId)?.category ?? null) : null,
      reason: str(r.reason) ?? '',
      requested_at: ts(r.requested_at) ?? new Date().toISOString(),
      return_date: date(r.return_date),
      replacement_service_id: str(r.replacement_service_id),
      approved_by_id: byName(str(r.approved_by)),
      approved_by_name: str(r.approved_by),
      approved_at: null,
      assigned_asset_id: assetId,
      assigned_at: assetId ? (ts(r.assigned_at) ?? ts(r.requested_at)) : null,
      return_approved_by_id: byName(str(r.return_approved_by)),
      return_approved_by_name: str(r.return_approved_by),
    };
    if (status === RequestStatus.ASSIGNED && assetId) {
      const previous = openLoanByAsset.get(assetId);
      if (previous) {
        previous.status = RequestStatus.RETURNED;
        previous.return_note = `Closed during migration: unit was also given out on ${id}`;
        previous.actual_return_date ??= row.assigned_at;
        notes.push(`Unit ${assetId} was on two open loans; ${String(previous.id)} was closed and ${id} kept.`);
      }
      openLoanByAsset.set(assetId, row);
    }
    if (status === RequestStatus.RETURNED) actualReturn ??= row.requested_at as string;
    row.status = status;
    row.actual_return_date = actualReturn;
    row.return_note = returnNote;
    requests.push(row);
  }

  // Units must match their loans: an Assigned unit has one open loan and the other way round.
  for (const a of assets) {
    const loan = openLoanByAsset.get(String(a.id));
    if (loan && a.status !== AssetStatus.ASSIGNED) {
      if (a.status === AssetStatus.AVAILABLE) {
        a.status = AssetStatus.ASSIGNED;
        a.last_assigned_to = loan.employee_id;
        notes.push(`Unit ${String(a.serial_number)} had an open loan but showed Available; stored as Assigned.`);
      } else {
        loan.status = RequestStatus.RETURNED;
        loan.return_note = `Closed during migration: unit is ${String(a.status).toLowerCase()}`;
        loan.actual_return_date ??= loan.assigned_at;
        notes.push(`Loan ${String(loan.id)} closed because its unit is ${String(a.status).toLowerCase()}.`);
      }
    } else if (!loan && a.status === AssetStatus.ASSIGNED) {
      // Keep it assigned so nobody loses track of who has it; list it for a manual check.
      notes.push(`Unit ${String(a.serial_number)} shows Assigned to ${String(a.last_assigned_to ?? 'someone')} with no open request. Please check it.`);
    }
  }

  // ---- revisions
  const revisions: Row[] = [];
  const pickEditable = (v: unknown) => {
    const out: Row = {};
    if (v && typeof v === 'object') {
      for (const f of EDITABLE_ASSET_FIELDS) if (f in (v as Row)) out[f] = (v as Row)[f];
    }
    return out;
  };
  for (const e of src.edits) {
    const raw = str(e.laptop_id);
    const assetId = raw ? (remap.get(raw) ?? (assetById.has(raw) ? raw : null)) : null;
    if (!assetId) {
      notes.push(`Skipped edit ${String(e.id)}: its unit no longer exists.`);
      continue;
    }
    const newValues = pickEditable(e.new_values);
    if (Object.keys(newValues).length === 0) continue;
    let status = oneOf(e.status, Object.values(RevisionStatus), RevisionStatus.PENDING);
    // Old pending edits were saved with every field, so they can't be checked for staleness. Mark them out of date.
    const rejection = str(e.rejection_reason);
    let reason = rejection;
    if (status === RevisionStatus.PENDING) {
      status = RevisionStatus.STALE;
      reason = 'Proposed in the old system; please propose it again if still needed.';
      notes.push(`Pending edit ${String(e.id)} was carried over as out of date. Propose it again if still needed.`);
    }
    revisions.push({
      id: String(e.id),
      asset_id: assetId,
      proposed_by_id: byName(str(e.proposed_by)),
      proposed_by_name: str(e.proposed_by),
      requested_at: ts(e.requested_at) ?? new Date().toISOString(),
      old_values: JSON.stringify(pickEditable(e.old_values)),
      new_values: JSON.stringify(newValues),
      status,
      reviewed_by_id: byName(str(e.reviewed_by)),
      reviewed_by_name: str(e.reviewed_by),
      reviewed_at: ts(e.reviewed_at),
      rejection_reason: reason,
    });
  }

  return {
    users,
    assets,
    requests,
    revisions,
    report: {
      notes,
      counts: {
        users: users.length,
        assets: assets.length,
        requests: requests.length,
        revisions: revisions.length,
      },
    },
  };
}
