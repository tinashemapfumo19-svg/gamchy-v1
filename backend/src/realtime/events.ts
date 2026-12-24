import type { AuthContext } from '../auth/context.js';
import { pool } from '../db/pool.js';
import type { RealtimeEvent } from './hub.js';
import { branchTopic } from './outbox.js';

/** May this user receive real-time events at all? */
export function canSubscribe(a: AuthContext): boolean {
  return a.permissions.has('transactions.read') || a.permissions.has('payouts.incoming');
}

/**
 * Topics a user may see, optionally narrowed to requested branches.
 * Returns { all: true } for global users who did not narrow the request.
 */
export function allowedTopics(a: AuthContext, requestedBranchIds?: string[]): { all: boolean; topics: Set<string> } {
  if (requestedBranchIds?.length) {
    const ids = requestedBranchIds.filter((id) => a.globalScope || a.branchIds.has(id));
    return { all: false, topics: new Set(ids.map(branchTopic)) };
  }
  if (a.globalScope) return { all: true, topics: new Set() };
  return { all: false, topics: new Set([...a.branchIds].map(branchTopic)) };
}

/** Events after `afterSeq` on the given topics, in seq order (for reconnecting clients). */
export async function eventsAfter(
  scope: { all: boolean; topics: Set<string> }, afterSeq: string, limit: number,
): Promise<RealtimeEvent[]> {
  if (!scope.all && scope.topics.size === 0) return [];
  const { rows } = await pool.query<{ seq: string; topic: string; event_type: string; payload: unknown; created_at: Date }>(
    `SELECT seq::text AS seq, topic, event_type, payload, created_at FROM outbox_events
      WHERE seq > $1::bigint AND ($2 OR topic = ANY($3::text[]))
      ORDER BY seq LIMIT $4`, [afterSeq, scope.all, [...scope.topics], limit]);
  return rows.map((r) => ({ seq: r.seq, topic: r.topic, eventType: r.event_type, payload: r.payload, createdAt: r.created_at }));
}
