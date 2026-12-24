import type { Queryable } from '../db/pool.js';
import { encryptField } from '../lib/crypto.js';

export interface NotificationRequest {
  transactionId: string | null;
  templateKey: string;
  language?: string;
  toPhone: string;
  /** Non-secret template parameters, stored in clear for support staff. */
  params: Record<string, string>;
  /** Secret parameters (payout code). Stored encrypted and erased once the provider accepts the message. */
  secretParams?: Record<string, string>;
  idempotencyKey: string;
}

/**
 * Queues a message in notification_logs inside the caller's transaction. Nothing is sent here:
 * the notification worker picks it up after COMMIT, so a rolled-back transfer never messages anyone.
 */
export async function enqueueNotification(db: Queryable, n: NotificationRequest): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO notification_logs (transaction_id, channel, template_key, language, to_phone, payload, secret_enc,
                                    status, idempotency_key, next_attempt_at)
     VALUES ($1, 'WHATSAPP', $2, $3, $4, $5, $6, 'PENDING', $7, now())
     ON CONFLICT (idempotency_key) DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
     RETURNING id`,
    [n.transactionId, n.templateKey, n.language ?? 'en', n.toPhone, JSON.stringify(n.params),
      n.secretParams ? encryptField(JSON.stringify(n.secretParams)) : null, n.idempotencyKey]);
  return rows[0].id;
}
