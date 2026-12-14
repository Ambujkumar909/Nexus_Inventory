import { z } from 'zod';
import { AUDIT_ACTIONS, AUDIT_ACTOR_TYPES, AUDIT_ENTITIES, type AuditAction, type AuditActorType, type AuditEntity } from './audit-text';
import { listQueryParts } from './queries';

export * from './audit-text';

const { paging, optionalText, optionalDate, optionalEnum, checkRange } = listQueryParts;

export const auditListQuerySchema = z
  .object({
    ...paging,
    entity: optionalEnum<AuditEntity>(AUDIT_ENTITIES),
    entityId: optionalText(80),
    action: optionalEnum<AuditAction>(AUDIT_ACTIONS),
    actorType: optionalEnum<AuditActorType>(AUDIT_ACTOR_TYPES),
    /** Matches the actor's name. */
    actor: optionalText(120),
    from: optionalDate,
    to: optionalDate,
  })
  .refine((q) => checkRange(q.from, q.to), 'The "from" date is after the "to" date');
export type AuditListQuery = z.infer<typeof auditListQuerySchema>;
