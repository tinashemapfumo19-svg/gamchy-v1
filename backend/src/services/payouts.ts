import type { Queryable } from '../db/pool.js';
import { recordAudit } from '../db/audit.js';
import { AppError } from '../errors.js';
import { generateNumericCode, hashPayoutCode, verifyPayoutCodeHash } from '../lib/crypto.js';
import { formatMoney, money } from '../lib/money.js';
import { getVerificationSettings, type VerificationSettings } from '../config/settings.js';
import { branchAccount, postJournal } from '../ledger/ledger.js';
import { branchTopic, enqueueOutbox } from '../realtime/outbox.js';
import { enqueueNotification } from '../notifications/queue.js';
import { type TxRow, eventPayload, loadTx, recordTxEvent } from './transactions.js';

interface CodeRow {
  id: string; transaction_id: string; code_hash: string; code_length: number; config_snapshot: VerificationSettings;
  issued_at: Date; expires_at: Date; attempts: number; max_attempts: number; locked_until: Date | null;
  used_at: Date | null; revoked_at: Date | null; superseded_by_id: string | null;
}

const LIVE = 'used_at IS NULL AND revoked_at IS NULL AND superseded_by_id IS NULL';

async function liveCode(db: Queryable, txId: string): Promise<CodeRow | null> {
  const { rows } = await db.query<CodeRow>(
    `SELECT * FROM payout_verification_codes WHERE transaction_id = $1 AND ${LIVE} FOR UPDATE`, [txId]);
  return rows[0] ?? null;
}

export interface IssuedCode {
  codeId: string;
  /** Plaintext: delivered via the notification queue (encrypted at rest). Exposed by the API only in dev mode. */
  code: string;
  expiresAt: Date;
  notificationId: string;
}

/**
 * Issues a payout code for a funded transfer. Settings are snapshotted onto the code row so later
 * configuration changes do not alter a code already sent. Any previous live code is superseded.
 * The code is queued for WhatsApp delivery to the recipient in the same database transaction.
 */
export async function issuePayoutCode(
  db: Queryable, tx: TxRow, input: { actorId: string; ipAddress: string | null; isResend: boolean },
): Promise<IssuedCode> {
  if (tx.status !== 'FUNDED' || tx.payout_status !== 'READY') {
    throw new AppError(409, 'NOT_READY_FOR_PAYOUT', `A payout code can only be issued for a funded transfer (status ${tx.status})`);
  }
  const settings = await getVerificationSettings(db);
  const previous = await liveCode(db, tx.id);
  if (input.isResend) {
    const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM payout_verification_codes WHERE transaction_id = $1', [tx.id]);
    const resendsSoFar = Math.max(0, rows[0].n - 1);
    if (resendsSoFar >= settings.maxResends) {
      throw new AppError(429, 'RESEND_LIMIT_REACHED', `The payout code can be resent at most ${settings.maxResends} times`);
    }
    // A lockout must not be bypassed by requesting a fresh code.
    if (previous?.locked_until && previous.locked_until > new Date()) {
      throw new AppError(423, 'CODE_LOCKED', 'Verification is locked after too many wrong attempts', { lockedUntil: previous.locked_until });
    }
  }

  // Take the old code out of the "live" set first so the one-live-code unique index is never violated.
  if (previous) await db.query('UPDATE payout_verification_codes SET revoked_at = now() WHERE id = $1', [previous.id]);

  const code = generateNumericCode(settings.codeLength);
  const { rows } = await db.query<{ id: string; expires_at: Date }>(
    `INSERT INTO payout_verification_codes (transaction_id, code_hash, code_length, config_snapshot, expires_at, max_attempts, issued_by_id)
     VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5), $6, $7) RETURNING id, expires_at`,
    [tx.id, hashPayoutCode(tx.id, code), settings.codeLength, JSON.stringify(settings), settings.expiryMinutes, settings.maxAttempts, input.actorId]);
  const codeId = rows[0].id;
  if (previous) await db.query('UPDATE payout_verification_codes SET superseded_by_id = $2 WHERE id = $1', [previous.id, codeId]);

  const recipient = tx.parties?.find((p) => p.role === 'RECIPIENT');
  const notificationId = await enqueueNotification(db, {
    transactionId: tx.id,
    templateKey: 'RECIPIENT_PAYOUT_READY',
    toPhone: recipient!.phone,
    params: {
      recipient_name: recipient!.fullName,
      reference: tx.reference,
      amount: formatMoney(tx.payout_amount, tx.payout_currency.trim(), tx.payout_decimals, tx.payout_display_format),
      branch: tx.receiving_branch_name,
    },
    secretParams: { code },
    idempotencyKey: `payout-code:${codeId}`,
  });

  await recordTxEvent(db, tx.id, input.isResend ? 'PAYOUT_CODE_RESENT' : 'PAYOUT_CODE_ISSUED', input.actorId,
    { codeId, expiresAt: rows[0].expires_at, supersededCodeId: previous?.id ?? null });
  await recordAudit(db, { actorId: input.actorId, action: input.isResend ? 'payout_code.resent' : 'payout_code.issued',
    entityType: 'transaction', entityId: tx.id, after: { codeId, expiresAt: rows[0].expires_at }, ipAddress: input.ipAddress });
  return { codeId, code, expiresAt: rows[0].expires_at, notificationId };
}

export type CodeCheck =
  | { ok: true; codeId: string }
  | { ok: false; error: AppError };

/**
 * Checks a code against the live code row (locked FOR UPDATE). A wrong code increments attempts;
 * reaching max_attempts locks verification for the snapshotted lockout period and resets the counter.
 * Returns a result instead of throwing so the caller can COMMIT the attempt counter before failing.
 */
export async function checkCode(db: Queryable, txId: string, code: string): Promise<CodeCheck> {
  const row = await liveCode(db, txId);
  if (!row) return { ok: false, error: new AppError(409, 'NO_ACTIVE_CODE', 'There is no active payout code for this transfer') };
  if (row.locked_until && row.locked_until > new Date()) {
    return { ok: false, error: new AppError(423, 'CODE_LOCKED', 'Verification is locked after too many wrong attempts', { lockedUntil: row.locked_until }) };
  }
  if (row.expires_at <= new Date()) {
    return { ok: false, error: new AppError(410, 'CODE_EXPIRED', 'The payout code has expired; request a new one') };
  }
  if (/^\d+$/.test(code) && code.length === row.code_length && verifyPayoutCodeHash(txId, code, row.code_hash)) {
    if (row.attempts > 0) await db.query('UPDATE payout_verification_codes SET attempts = 0 WHERE id = $1', [row.id]);
    return { ok: true, codeId: row.id };
  }
  const attempts = row.attempts + 1;
  if (attempts >= row.max_attempts) {
    const { rows } = await db.query<{ locked_until: Date }>(
      `UPDATE payout_verification_codes SET attempts = 0, locked_until = now() + make_interval(mins => $2)
        WHERE id = $1 RETURNING locked_until`, [row.id, row.config_snapshot.lockoutMinutes]);
    await recordTxEvent(db, txId, 'PAYOUT_CODE_LOCKED', null, { codeId: row.id, lockedUntil: rows[0].locked_until });
    return { ok: false, error: new AppError(423, 'CODE_LOCKED', 'Too many wrong attempts; verification is locked', { lockedUntil: rows[0].locked_until }) };
  }
  await db.query('UPDATE payout_verification_codes SET attempts = $2 WHERE id = $1', [row.id, attempts]);
  return { ok: false, error: new AppError(422, 'INVALID_CODE', 'The payout code is incorrect', { attemptsRemaining: row.max_attempts - attempts }) };
}

function assertPayable(tx: TxRow) {
  if (tx.status === 'PAID_OUT' || tx.payout_status === 'PAID') {
    throw new AppError(409, 'ALREADY_PAID', 'This transfer has already been paid out');
  }
  if (tx.status !== 'FUNDED' || tx.payout_status !== 'READY') {
    throw new AppError(409, 'NOT_READY_FOR_PAYOUT', `This transfer is not ready for payout (status ${tx.status})`);
  }
}

/** Pre-check for the payout screen. Verification alone NEVER marks a transfer paid. */
export async function verifyPayoutCode(
  db: Queryable, input: { txId: string; code: string; actorId: string; assertAccess: (tx: TxRow) => void },
): Promise<CodeCheck & { tx: TxRow }> {
  const tx = await loadTx(db, input.txId, true);
  input.assertAccess(tx);
  assertPayable(tx);
  const result = await checkCode(db, tx.id, input.code);
  await recordTxEvent(db, tx.id, result.ok ? 'PAYOUT_CODE_VERIFIED' : 'PAYOUT_CODE_REJECTED', input.actorId,
    result.ok ? { codeId: result.codeId } : { reason: result.error.code });
  return { ...result, tx };
}

export interface PayoutResult {
  tx: TxRow;
  payout: { id: string; amount: string; currency: string; branchId: string; paidById: string; createdAt: Date };
}

/**
 * Pays out a transfer. ONE database transaction, with the transaction row locked FOR UPDATE:
 * valid unused code → code marked used → transaction_payouts row (unique per transfer) → cash OUT →
 * balanced ledger journal → inter-branch obligation → status PAID_OUT → event, outbox, audit.
 * Concurrent requests serialise on the row lock; the loser sees ALREADY_PAID.
 */
export async function payOut(
  db: Queryable,
  input: { txId: string; code: string; actorId: string; ipAddress: string | null; assertAccess: (tx: TxRow) => void },
): Promise<{ ok: true; result: PayoutResult } | { ok: false; error: AppError }> {
  let tx = await loadTx(db, input.txId, true);
  input.assertAccess(tx);
  assertPayable(tx);

  const check = await checkCode(db, tx.id, input.code);
  if (!check.ok) {
    await recordTxEvent(db, tx.id, 'PAYOUT_CODE_REJECTED', input.actorId, { reason: check.error.code });
    return check;
  }
  await db.query('UPDATE payout_verification_codes SET used_at = now() WHERE id = $1', [check.codeId]);

  const payoutCurrency = tx.payout_currency.trim();
  const sendCurrency = tx.send_currency.trim();
  const payingBranch = { id: tx.receiving_branch_id, code: tx.receiving_branch_code };
  const sendingBranch = { id: tx.sending_branch_id, code: tx.sending_branch_code };
  const amount = money(tx.payout_amount);

  const sessionId = (await db.query<{ id: string }>(
    `SELECT id FROM cash_sessions WHERE user_id = $1 AND branch_id = $2 AND currency = $3 AND status = 'OPEN' ORDER BY opened_at DESC LIMIT 1`,
    [input.actorId, payingBranch.id, payoutCurrency])).rows[0]?.id ?? null;
  const cm = await db.query<{ id: string }>(
    `INSERT INTO cash_movements (branch_id, cash_session_id, type, direction, currency, amount, transaction_id, created_by_id, idempotency_key)
     VALUES ($1, $2, 'PAYOUT', 'OUT', $3, $4, $5, $6, $7) RETURNING id`,
    [payingBranch.id, sessionId, payoutCurrency, amount.toFixed(), tx.id, input.actorId, `payout:${tx.id}`]);
  const { rows: payoutRows } = await db.query<{ id: string; created_at: Date }>(
    `INSERT INTO transaction_payouts (transaction_id, branch_id, amount, currency, cash_movement_id, paid_by_id)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, created_at`,
    [tx.id, payingBranch.id, amount.toFixed(), payoutCurrency, cm.rows[0].id, input.actorId]);

  // Two balanced legs, one per currency:
  //  paying branch:  DR due-from-branches / CR cash               (payout currency)
  //  sending branch: DR transfers-payable / CR due-to-branches    (send currency)
  const [receivable, payingCash, payable, dueTo] = await Promise.all([
    branchAccount(db, 'INTERBRANCH_RECEIVABLE', payingBranch, payoutCurrency),
    branchAccount(db, 'CASH', payingBranch, payoutCurrency),
    branchAccount(db, 'TRANSFERS_PAYABLE', sendingBranch, sendCurrency),
    branchAccount(db, 'INTERBRANCH_PAYABLE', sendingBranch, sendCurrency),
  ]);
  await postJournal(db, {
    reference: `${tx.reference}-PAYOUT`, description: `Payout of ${tx.reference}`, transactionId: tx.id,
    createdById: input.actorId, idempotencyKey: `payout:${tx.id}`,
    lines: [
      { accountId: receivable, side: 'DEBIT', amount, currency: payoutCurrency },
      { accountId: payingCash, side: 'CREDIT', amount, currency: payoutCurrency },
      { accountId: payable, side: 'DEBIT', amount: tx.send_amount, currency: sendCurrency },
      { accountId: dueTo, side: 'CREDIT', amount: tx.send_amount, currency: sendCurrency },
    ],
  });

  // Schema naming (migration 0001): debtor_branch_id = branch that paid out and is owed reimbursement;
  // creditor_branch_id = branch that collected the cash and owes it. Amount is in the send currency.
  await db.query(
    `INSERT INTO branch_obligations (debtor_branch_id, creditor_branch_id, currency, amount, transaction_id)
     VALUES ($1, $2, $3, $4, $5)`, [payingBranch.id, sendingBranch.id, sendCurrency, tx.send_amount, tx.id]);

  await db.query(
    `UPDATE transactions SET status = 'PAID_OUT', payout_status = 'PAID', paid_out_at = now(), version = version + 1 WHERE id = $1`, [tx.id]);
  tx = await loadTx(db, tx.id);
  await recordTxEvent(db, tx.id, 'PAID_OUT', input.actorId, { amount: amount.toFixed(), currency: payoutCurrency, payoutId: payoutRows[0].id });
  await recordAudit(db, { actorId: input.actorId, action: 'transaction.paid_out', entityType: 'transaction', entityId: tx.id,
    before: { status: 'FUNDED' }, after: { status: 'PAID_OUT', amount: amount.toFixed(), currency: payoutCurrency }, ipAddress: input.ipAddress });
  await enqueueOutbox(db, [
    { topic: branchTopic(tx.receiving_branch_id), eventType: 'transaction.paid_out', payload: eventPayload(tx) },
    { topic: branchTopic(tx.sending_branch_id), eventType: 'transaction.paid_out', payload: eventPayload(tx) },
  ]);
  return {
    ok: true,
    result: {
      tx,
      payout: { id: payoutRows[0].id, amount: amount.toFixed(tx.payout_decimals), currency: payoutCurrency, branchId: payingBranch.id, paidById: input.actorId, createdAt: payoutRows[0].created_at },
    },
  };
}
