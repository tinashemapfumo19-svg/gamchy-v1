import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import { forbidden } from '../errors.js';
import { allowedTopics, canSubscribe, eventsAfter } from '../realtime/events.js';

export const eventsRouter = Router();
eventsRouter.use(requireAuth);

/**
 * Replay for clients that were offline: every event after `afterSeq` on branches the user may see.
 * Page through with the returned lastSeq until `hasMore` is false, then (re)connect to /ws.
 */
eventsRouter.get('/', async (req, res) => {
  const q = z.object({
    afterSeq: z.string().regex(/^\d+$/).default('0'),
    branchId: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
  }).parse(req.query);
  const a = req.auth!;
  if (!canSubscribe(a)) throw forbidden('Missing permission: transactions.read or payouts.incoming');
  if (q.branchId && !a.globalScope && !a.branchIds.has(q.branchId)) throw forbidden('You do not have access to this branch');
  const scope = allowedTopics(a, q.branchId ? [q.branchId] : undefined);
  const events = await eventsAfter(scope, q.afterSeq, q.limit);
  res.json({ events, lastSeq: events.length ? events[events.length - 1].seq : q.afterSeq, hasMore: events.length === q.limit });
});
