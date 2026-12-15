/** Tables whose changes are recorded in the audit log. */
export const AUDIT_ENTITIES = ['assets', 'asset_requests', 'asset_revisions', 'users', 'employees', 'offboardings'] as const;
export type AuditEntity = (typeof AUDIT_ENTITIES)[number];

export const AUDIT_ACTIONS = ['create', 'update', 'delete'] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_ACTOR_TYPES = ['user', 'employee', 'public', 'system'] as const;
export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];

/** One recorded change. For an update, before and after hold only the fields that changed. */
export interface AuditEventDto {
  id: string;
  at: string;
  actor_type: AuditActorType;
  actor_id: string | null;
  actor_name: string | null;
  /** Shown to Root only. */
  ip?: string | null;
  action: AuditAction;
  entity_type: string;
  entity_id: string;
  /** A name people recognise for the record: an asset tag, request number or person's name. */
  record_label?: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}


const word = (s: unknown) => (typeof s === 'string' ? s.charAt(0) + s.slice(1).toLowerCase() : String(s));
const FIELD_LABELS: Record<string, string> = {
  serial_number: 'serial',
  service_id: 'asset tag',
  purchase_date: 'purchase date',
  employee_name: 'name',
  employee_email: 'email',
  return_date: 'return date',
  replacement_service_id: 'device being replaced',
  mobile_number: 'mobile number',
  is_approved: 'access',
  parent_asset_id: 'main device',
  last_day: 'last day',
};
const IGNORED_FIELDS = new Set([
  'updated_at',
  'approved_by_id',
  'rejected_by_id',
  'assigned_by_id',
  'return_approved_by_id',
  'registered_by_id',
  'scrapped_by_id',
  'maintenance_by_id',
  'reviewed_by_id',
  'proposed_by_id',
]);

function changedFields(e: Pick<AuditEventDto, 'after'>): string[] {
  return Object.keys(e.after ?? {})
    .filter((k) => !IGNORED_FIELDS.has(k))
    .map((k) => FIELD_LABELS[k] ?? k.replace(/_/g, ' '));
}

const fieldsText = (e: Pick<AuditEventDto, 'after'>) => {
  const f = changedFields(e);
  return f.length ? ` (${f.join(', ')})` : '';
};

/** A one-line, plain-English description of a recorded change, for timelines and the audit page. */
export function describeAuditEvent(e: Pick<AuditEventDto, 'action' | 'entity_type' | 'before' | 'after'>): string {
  const before = e.before ?? {};
  const after = e.after ?? {};
  const status = after.status as string | undefined;
  switch (e.entity_type) {
    case 'asset_requests': {
      if (e.action === 'create') return `Request submitted for a ${String(after.category ?? 'device')}`;
      if (e.action === 'delete') return 'Request deleted';
      if (status === 'APPROVED') return 'Request approved';
      if (status === 'REJECTED') return after.rejection_reason ? `Request rejected: ${String(after.rejection_reason)}` : 'Request rejected';
      if (status === 'ASSIGNED') return 'Device handed over';
      if (status === 'RETURNED') return after.return_note ? `Device returned: ${String(after.return_note)}` : 'Device returned';
      if (status === 'CANCELLED') return 'Request cancelled by the employee';
      return `Request edited${fieldsText(e)}`;
    }
    case 'assets': {
      if (e.action === 'create') return 'Device added';
      if (e.action === 'delete') return 'Device deleted';
      if (status === 'ASSIGNED') return after.last_assigned_to ? `Handed out to ${String(after.last_assigned_to)}` : 'Handed out';
      if (status === 'MAINTENANCE') return after.maintenance_note ? `Sent for repair: ${String(after.maintenance_note)}` : 'Sent for repair';
      if (status === 'SCRAP') return 'Scrapped';
      if (status === 'AVAILABLE') return before.status === 'MAINTENANCE' ? 'Repair finished, back on the shelf' : 'Back on the shelf';
      if ('parent_asset_id' in after) return after.parent_asset_id ? 'Linked to a main device' : 'Unlinked from its main device';
      return `Details changed${fieldsText(e)}`;
    }
    case 'asset_revisions': {
      if (e.action === 'create') return 'Edit proposed';
      if (status === 'APPROVED') return 'Proposed edit approved';
      if (status === 'REJECTED') return 'Proposed edit rejected';
      if (status === 'STALE') return 'Proposed edit marked out of date';
      return `Proposed edit changed${fieldsText(e)}`;
    }
    case 'users': {
      if (e.action === 'create') return 'Admin account created';
      if (e.action === 'delete') return 'Admin account removed';
      if ('role' in after) return `Role changed to ${word(after.role)}`;
      if ('is_approved' in after) return after.is_approved ? 'Access approved' : 'Access suspended';
      if ('password_hash' in after) return 'Password changed';
      return `Account details changed${fieldsText(e)}`;
    }
    case 'employees': {
      if (e.action === 'create') return 'Employee added to the directory';
      if (e.action === 'delete') return 'Employee removed from the directory';
      if (status === 'LEFT') return 'Employee marked as left';
      if (status === 'ACTIVE') return 'Employee marked as active';
      return `Employee details changed${fieldsText(e)}`;
    }
    case 'offboardings': {
      if (e.action === 'create') return 'Offboarding started';
      if (status === 'COMPLETED') return 'Offboarding completed';
      if (status === 'CANCELLED') return 'Offboarding cancelled';
      return `Offboarding changed${fieldsText(e)}`;
    }
    default:
      return `${word(e.action)} ${e.entity_type.replace(/_/g, ' ')}`;
  }
}

/** A human name for an audited table, for filters and the audit page. */
export const AUDIT_ENTITY_LABELS: Record<AuditEntity, string> = {
  assets: 'Devices',
  asset_requests: 'Requests',
  asset_revisions: 'Proposed edits',
  users: 'Admin accounts',
  employees: 'Employees',
  offboardings: 'Offboarding',
};
