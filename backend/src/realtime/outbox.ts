import type { Queryable } from '../db/pool.js';

export interface OutboxEvent {
  /** e.g. branch:<branchId>. Subscribers are authorised per topic. */
  topic: string;
  eventType: string;
  payload: Record<string, unknown>;
}

// Any constant works; it only has to be the same everywhere outbox rows are written.
const OUTBOX_WRITE_LOCK = 7_020_001;

export const branchTopic = (branchId: string) => `branch:${branchId}`;

/**
 * Writes events to the transactional outbox inside the caller's transaction.
 *
 * A transaction-scoped advisory lock serialises outbox writers, so `seq` order equals commit order.
 * Without it, a transaction that took seq 10 could commit after one that took seq 11, and a client
 * replaying "afterSeq=11" would silently miss event 10. The lock is held only from here to COMMIT,
 * so callers should enqueue as their last step.
 */
export async function enqueueOutbox(db: Queryable, events: OutboxEvent[]): Promise<void> {
  if (!events.length) return;
  await db.query('SELECT pg_advisory_xact_lock($1)', [OUTBOX_WRITE_LOCK]);
  for (const e of events) {
    await db.query('INSERT INTO outbox_events (topic, event_type, payload) VALUES ($1, $2, $3)',
      [e.topic, e.eventType, JSON.stringify(e.payload)]);
  }
}
