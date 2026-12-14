import { sql } from 'kysely';
import type { AuditEventDto, AuditListQuery, Page } from '@nexus/shared';
import type { Executor } from '../../db/database';
import { cappedCount } from '../../platform/paging';
import { dayAfter, likeContains } from '../../platform/search';

export const AUDIT_COLUMNS = ['id', 'at', 'actor_type', 'actor_id', 'actor_name', 'ip', 'action', 'entity_type', 'entity_id', 'before', 'after'] as const;

/** Newest first. Date filters use the browser's time zone, like every other list. */
export async function listAuditEvents(db: Executor, q: AuditListQuery): Promise<Page<AuditEventDto>> {
  let query = db.selectFrom('audit_events');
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
      .orderBy('id', 'desc')
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize)
      .execute(),
    cappedCount(db, query),
  ]);
  return { items: items as AuditEventDto[], ...count, page: q.page, pageSize: q.pageSize };
}
