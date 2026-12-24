import express, { Router } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { withTransaction } from '../db/pool.js';

export const webhooksRouter = Router();

/** Verifies Meta's X-Hub-Signature-256: HMAC-SHA256 of the raw body with the app secret. */
export function validSignature(rawBody: Buffer, header: string | undefined, secret: string): boolean {
  if (!secret || !header?.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const given = Buffer.from(header.slice(7), 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Meta's one-time subscription handshake. */
webhooksRouter.get('/whatsapp', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && config.WHATSAPP_VERIFY_TOKEN && token === config.WHATSAPP_VERIFY_TOKEN && typeof challenge === 'string') {
    res.type('text/plain').send(challenge);
    return;
  }
  res.status(403).end();
});

const STATUS_MAP: Record<string, 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'> = {
  sent: 'SENT', delivered: 'DELIVERED', read: 'READ', failed: 'FAILED',
};

interface StatusUpdate { id: string; status: string; timestamp?: string; errors?: Array<{ code?: number; title?: string; message?: string }> }

/**
 * Delivery status callbacks. The raw body is signature-checked BEFORE parsing. Each (message, status)
 * pair is stored once (provider_event_id is unique), so Meta's retries are harmless. Status only moves
 * forward: SENT → DELIVERED → READ; FAILED does not overwrite DELIVERED or READ.
 */
webhooksRouter.post('/whatsapp', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!validSignature(raw, req.get('X-Hub-Signature-256'), config.WHATSAPP_APP_SECRET)) {
    res.status(401).json({ error: { code: 'INVALID_SIGNATURE', message: 'Signature verification failed' } });
    return;
  }
  let body: { entry?: Array<{ changes?: Array<{ value?: { statuses?: StatusUpdate[] } }> }> };
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    res.status(400).json({ error: { code: 'BAD_JSON', message: 'Malformed JSON body' } });
    return;
  }
  const statuses = (body.entry ?? []).flatMap((e) => e.changes ?? []).flatMap((c) => c.value?.statuses ?? []);
  let applied = 0;
  for (const s of statuses) {
    const mapped = STATUS_MAP[s.status];
    if (!s.id || !mapped) continue;
    await withTransaction(async (db) => {
      const ins = await db.query(
        `INSERT INTO notification_webhook_events (provider_event_id, payload) VALUES ($1, $2)
         ON CONFLICT (provider_event_id) DO NOTHING RETURNING id`, [`${s.id}:${s.status}`, JSON.stringify(s)]);
      if (!ins.rowCount) return;
      const error = mapped === 'FAILED' ? (s.errors?.map((e) => `${e.code ?? ''} ${e.title ?? e.message ?? ''}`.trim()).join('; ') || 'Delivery failed') : null;
      await db.query(
        `UPDATE notification_logs
            SET status = $2::notification_status, last_error = COALESCE($3, last_error), updated_at = now()
          WHERE provider_message_id = $1
            AND (CASE status WHEN 'READ' THEN 3 WHEN 'DELIVERED' THEN 2 WHEN 'SENT' THEN 1 ELSE 0 END)
              < (CASE $2::notification_status WHEN 'READ' THEN 3 WHEN 'DELIVERED' THEN 2 WHEN 'SENT' THEN 1 WHEN 'FAILED' THEN 2 ELSE 0 END)`,
        [s.id, mapped, error]);
      await db.query('UPDATE notification_webhook_events SET processed_at = now() WHERE provider_event_id = $1', [`${s.id}:${s.status}`]);
      applied++;
    });
  }
  res.json({ received: statuses.length, applied });
});
