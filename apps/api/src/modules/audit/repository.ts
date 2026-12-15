import { sql } from 'kysely';
import { UserRole, type AuditEventDto, type AuditListQuery, type Page } from '@nexus/shared';
import type { Executor } from '../../db/database';
import { cappedCount } from '../../platform/paging';
import { dayAfter, likeContains } from '../../platform/search';

export const AUDIT_COLUMNS = ['id', 'at', 'actor_type', 'actor_id', 'actor_name', 'ip', 'action', 'entity_type', 'entity_id', 'before', 'after'] as const;

const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

/**
 * A name people recognise for the changed record (a unit's service tag, a request
 * number, a person's name), so the audit page never shows internal IDs.
 */
const recordLabel = sql<string | null>`CASE
  WHEN audit_events.entity_type = 'asset_requests' THEN audit_events.entity_id
  WHEN audit_events.entity_id !~ ${UUID} THEN NULL
  WHEN audit_events.entity_type = 'assets' THEN coalesce(
    (SELECT a.service_id FROM assets a WHERE a.id = audit_events.entity_id::uuid),
    audit_events.after ->> 'service_id', audit_events.before ->> 'service_id')
  WHEN audit_events.entity_type = 'asset_revisions' THEN
    (SELECT a.service_id FROM asset_revisions r JOIN assets a ON a.id = r.asset_id WHERE r.id = audit_events.entity_id::uuid)
  WHEN audit_events.entity_type = 'users' THEN coalesce(
    (SELECT u.name FROM users u WHERE u.id = audit_events.entity_id::uuid),
    audit_events.after ->> 'name', audit_events.before ->> 'name')
  WHEN audit_events.entity_type = 'employees' THEN coalesce(
    (SELECT e.name || ' (' || e.employee_id || ')' FROM employees e WHERE e.id = audit_events.entity_id::uuid),
    audit_events.before ->> 'name', audit_events.after ->> 'name')
  WHEN audit_events.entity_type = 'offboardings' THEN coalesce(
    (SELECT o.employee_name FROM offboardings o WHERE o.id = audit_events.entity_id::uuid),
    audit_events.after ->> 'employee_name')
END`;

/**
 * True for events that show the Super Admin: its own actions and changes to its
 * account. They are kept, and shown only to the Super Admin.
 */
export const touchesSuperAdmin = (actorId: string, entityType: string, entityId: string) => sql<boolean>`EXISTS (
  SELECT 1 FROM users sa WHERE sa.role = 'SUPER_ADMIN'
    AND (sa.id::text = ${sql.ref(actorId)} OR (${sql.ref(entityType)} = 'users' AND ${sql.ref(entityId)} = sa.id::text)))`;

/** Newest first. Date filters use the browser's time zone, like every other list. */
export async function listAuditEvents(db: Executor, q: AuditListQuery, viewerRole?: UserRole): Promise<Page<AuditEventDto>> {
  let query = db.selectFrom('audit_events');
  if (viewerRole !== UserRole.SUPER_ADMIN) query = query.where(sql<boolean>`NOT ${touchesSuperAdmin('audit_events.actor_id', 'audit_events.entity_type', 'audit_events.entity_id')}`);
  if (q.entity) query = query.where('entity_type', '=', q.entity);
  if (q.entityId) query = query.where('entity_id', '=', q.entityId);
  if (q.action) query = query.where('action', '=', q.action);
  if (q.actorType) query = query.where('actor_type', '=', q.actorType);
  if (q.actor) query = query.where(sql`lower(actor_name)`, 'like', likeContains(q.actor));
  if (q.from) query = query.where('at', '>=', sql<string>`(${q.from}::date)::timestamp AT TIME ZONE ${q.tz}`);
  if (q.to) query = query.where('at', '<', sql<string>`(${dayAfter(q.to)}::date)::timestamp AT TIME ZONE ${q.tz}`);

  const [items, count] = await Promise.all([
    query
      .select(AUDIT_COLUMNS)
      .select(recordLabel.as('record_label'))
      .orderBy('id', 'desc')
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize)
      .execute(),
    cappedCount(db, query),
  ]);
  return { items: items as AuditEventDto[], ...count, page: q.page, pageSize: q.pageSize };
}
