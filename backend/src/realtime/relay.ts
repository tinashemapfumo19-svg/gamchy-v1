import { withTransaction } from '../db/pool.js';
import type { Hub, RealtimeEvent } from './hub.js';

interface OutboxRow { id: string; seq: string; topic: string; event_type: string; payload: unknown; created_at: Date }

/**
 * Publishes unpublished outbox events in seq order, then marks them published.
 * Delivery is at-least-once: if the UPDATE fails after publishing, the events go out again,
 * so clients de-duplicate by seq. Rows are claimed with SKIP LOCKED so two relays never
 * publish the same batch at the same time.
 */
export async function relayOnce(hub: Hub, batchSize = 200): Promise<number> {
  return withTransaction(async (db) => {
    const { rows } = await db.query<OutboxRow>(
      `SELECT id, seq::text AS seq, topic, event_type, payload, created_at FROM outbox_events
        WHERE published_at IS NULL ORDER BY seq LIMIT $1 FOR UPDATE SKIP LOCKED`, [batchSize]);
    if (!rows.length) return 0;
    for (const r of rows) {
      const event: RealtimeEvent = { seq: r.seq, topic: r.topic, eventType: r.event_type, payload: r.payload, createdAt: r.created_at };
      hub.publish(event);
    }
    await db.query('UPDATE outbox_events SET published_at = now() WHERE id = ANY($1::uuid[])', [rows.map((r) => r.id)]);
    return rows.length;
  });
}

/** Polls the outbox. Returns a stop function. */
export function startRelay(hub: Hub, intervalMs = 500, log: (m: string, e?: unknown) => void = console.error): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    if (stopped) return;
    try {
      // Drain quickly when there is a backlog.
      while (!stopped && (await relayOnce(hub)) > 0) { /* keep draining */ }
    } catch (err) {
      log('outbox relay error', err);
    }
    if (!stopped) timer = setTimeout(tick, intervalMs);
  };
  timer = setTimeout(tick, intervalMs);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
