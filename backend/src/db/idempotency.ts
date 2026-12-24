import type pg from 'pg';
import { withTransaction } from './pool.js';
import { AppError, badRequest } from '../errors.js';
import { sha256Hex } from '../lib/crypto.js';

export interface IdempotentResult<T> {
  status: number;
  body: T;
  replayed: boolean;
}

const KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/;
const RETENTION_HOURS = 24;

/** Stable JSON for hashing: object keys sorted recursively. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object).sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function parseIdempotencyKey(header: string | undefined, required: boolean): string | undefined {
  if (!header) {
    if (required) throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'An Idempotency-Key header is required for this request');
    return undefined;
  }
  if (!KEY_PATTERN.test(header)) throw badRequest('Idempotency-Key must be 8–128 characters: letters, digits, . _ : -');
  return header;
}

/**
 * Runs `fn` in a database transaction guarded by an idempotency key.
 *
 * The key row is inserted in the SAME transaction as the work. A concurrent request with the same
 * key blocks on the primary key until the first commits, then replays its stored response. If the
 * work fails, the key row rolls back with it, so the client may retry with the same key.
 * Reusing a key with a different body is refused (422) rather than silently replaying.
 */
export async function runIdempotent<T>(
  opts: { key: string | undefined; scope: string; request: unknown },
  fn: (db: pg.PoolClient) => Promise<{ status: number; body: T }>,
): Promise<IdempotentResult<T>> {
  return withTransaction(async (db) => {
    if (!opts.key) return { ...(await fn(db)), replayed: false };
    const requestHash = sha256Hex(canonical(opts.request));
    const inserted = await db.query(
      `INSERT INTO idempotency_keys (key, scope, request_hash, expires_at)
       VALUES ($1, $2, $3, now() + make_interval(hours => $4))
       ON CONFLICT (key, scope) DO NOTHING RETURNING key`,
      [opts.key, opts.scope, requestHash, RETENTION_HOURS]);
    if (!inserted.rowCount) {
      const { rows } = await db.query<{ request_hash: string; response_code: number | null; response_body: T }>(
        'SELECT request_hash, response_code, response_body FROM idempotency_keys WHERE key = $1 AND scope = $2',
        [opts.key, opts.scope]);
      const prior = rows[0];
      if (prior.request_hash !== requestHash) {
        throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request');
      }
      if (prior.response_code === null) {
        throw new AppError(409, 'REQUEST_IN_PROGRESS', 'A request with this Idempotency-Key is still being processed');
      }
      return { status: prior.response_code, body: prior.response_body, replayed: true };
    }
    const result = await fn(db);
    await db.query('UPDATE idempotency_keys SET response_code = $3, response_body = $4 WHERE key = $1 AND scope = $2',
      [opts.key, opts.scope, result.status, JSON.stringify(result.body)]);
    return { ...result, replayed: false };
  });
}
