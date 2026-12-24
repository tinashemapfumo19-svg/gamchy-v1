import type { Queryable } from '../db/pool.js';
import { recordAudit } from '../db/audit.js';

export interface ConfigChange {
  entityType: string;
  entityId: string;
  previous: unknown;
  next: unknown;
  reason: string;
  actorId: string;
  ipAddress?: string | null;
  action: string;
}

/** Records a configuration change in configuration_versions AND audit_logs, inside the caller's transaction. */
export async function recordConfigChange(db: Queryable, c: ConfigChange): Promise<void> {
  await db.query(
    `INSERT INTO configuration_versions (entity_type, entity_id, previous_value, new_value, reason, changed_by_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      c.entityType,
      c.entityId,
      c.previous == null ? null : JSON.stringify(c.previous),
      c.next == null ? null : JSON.stringify(c.next),
      c.reason,
      c.actorId,
    ],
  );
  await recordAudit(db, {
    actorId: c.actorId,
    action: c.action,
    entityType: c.entityType,
    entityId: c.entityId,
    before: c.previous ?? undefined,
    after: c.next ?? undefined,
    reason: c.reason,
    ipAddress: c.ipAddress ?? null,
  });
}
