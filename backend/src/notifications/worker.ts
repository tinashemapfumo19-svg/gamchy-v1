import { pool } from '../db/pool.js';
import { getIntSetting } from '../config/settings.js';
import { decryptField } from '../lib/crypto.js';
import { ProviderError, type WhatsAppProvider, templateParamOrder } from './provider.js';

interface ClaimedRow {
  id: string; template_key: string; language: string; to_phone: string; payload: Record<string, string>;
  secret_enc: string | null; attempts: number;
}

const STALE_CLAIM_MINUTES = 5;

/** Exponential backoff: 30s, 60s, 120s … capped at one hour. */
export function backoffSeconds(attempts: number): number {
  return Math.min(3600, 30 * 2 ** Math.max(0, attempts - 1));
}

async function finish(id: string, fields: { status: 'SENT' | 'FAILED' | 'PENDING'; providerMessageId?: string; error?: string | null; retryInSeconds?: number; clearSecret: boolean }) {
  await pool.query(
    `UPDATE notification_logs
        SET status = $2::notification_status,
            provider_message_id = COALESCE($3, provider_message_id),
            last_error = $4,
            next_attempt_at = CASE WHEN $5::int IS NULL THEN NULL ELSE now() + make_interval(secs => $5::int) END,
            secret_enc = CASE WHEN $6 THEN NULL ELSE secret_enc END,
            updated_at = now()
      WHERE id = $1`,
    [id, fields.status, fields.providerMessageId ?? null, fields.error ?? null, fields.retryInSeconds ?? null, fields.clearSecret]);
}

/**
 * Sends due notifications once. Rows are claimed (status QUEUED, attempts+1) and committed BEFORE the
 * network call, so no database lock is held while waiting on WhatsApp. Claims older than five minutes
 * (a crashed worker) are picked up again. Secrets are erased as soon as the outcome is final.
 */
export async function processNotifications(provider: WhatsAppProvider, batchSize = 20): Promise<number> {
  const maxRetries = await getIntSetting(pool, 'notifications.maxRetries');
  const { rows } = await pool.query<ClaimedRow>(
    `UPDATE notification_logs SET status = 'QUEUED', attempts = attempts + 1, updated_at = now()
      WHERE id IN (
        SELECT id FROM notification_logs
         WHERE (status = 'PENDING' AND next_attempt_at <= now())
            OR (status = 'QUEUED' AND updated_at < now() - make_interval(mins => $2))
         ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING id, template_key, language, to_phone, payload, secret_enc, attempts`, [batchSize, STALE_CLAIM_MINUTES]);

  for (const n of rows) {
    const tpl = (await pool.query<{ body: string; provider_template_name: string | null; approved: boolean; active: boolean }>(
      'SELECT body, provider_template_name, approved, active FROM notification_templates WHERE key = $1 AND language = $2',
      [n.template_key, n.language])).rows[0];
    if (!tpl || !tpl.active || !tpl.approved || !tpl.provider_template_name) {
      await finish(n.id, { status: 'FAILED', error: `Template ${n.template_key}/${n.language} is not approved for sending`, clearSecret: true });
      continue;
    }
    let params: Record<string, string>;
    try {
      params = { ...n.payload, ...(n.secret_enc ? JSON.parse(decryptField(n.secret_enc)) as Record<string, string> : {}) };
    } catch {
      await finish(n.id, { status: 'FAILED', error: 'Could not decrypt message parameters', clearSecret: true });
      continue;
    }
    const order = templateParamOrder(tpl.body);
    const missing = order.filter((k) => params[k] === undefined);
    if (missing.length) {
      await finish(n.id, { status: 'FAILED', error: `Missing template parameters: ${missing.join(', ')}`, clearSecret: true });
      continue;
    }
    try {
      const result = await provider.send({
        to: n.to_phone, templateName: tpl.provider_template_name, language: n.language, bodyParams: order.map((k) => params[k]),
      });
      if (result.status === 'ACCEPTED') {
        await finish(n.id, { status: 'SENT', providerMessageId: result.providerMessageId, error: null, clearSecret: true });
      } else {
        await finish(n.id, { status: 'FAILED', error: result.reason, clearSecret: true });
      }
    } catch (err) {
      const retryable = err instanceof ProviderError ? err.retryable : true;
      const message = (err as Error).message;
      if (retryable && n.attempts <= maxRetries) {
        await finish(n.id, { status: 'PENDING', error: message, retryInSeconds: backoffSeconds(n.attempts), clearSecret: false });
      } else {
        await finish(n.id, { status: 'FAILED', error: message, clearSecret: true });
      }
    }
  }
  return rows.length;
}

export function startNotificationWorker(provider: WhatsAppProvider, intervalMs = 2000, log: (m: string, e?: unknown) => void = console.error) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    if (stopped) return;
    try {
      while (!stopped && (await processNotifications(provider)) > 0) { /* drain */ }
    } catch (err) {
      log('notification worker error', err);
    }
    if (!stopped) timer = setTimeout(tick, intervalMs);
  };
  timer = setTimeout(tick, intervalMs);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
