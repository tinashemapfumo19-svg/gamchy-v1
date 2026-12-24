import { Router, type Request } from 'express';
import { z } from 'zod';
import { assertAnyBranchAccess, assertBranchAccess, requireAuth, requirePermission } from '../auth/middleware.js';
import { pool, withTransaction } from '../db/pool.js';
import { parseIdempotencyKey, runIdempotent } from '../db/idempotency.js';
import { config } from '../config.js';
import { forbidden } from '../errors.js';
import { phone, positiveAmountString, reason, uuid } from '../lib/validation.js';
import {
  TX_SELECT, type TxRow, cancelTransfer, collectCash, createTransfer, loadTx, presentQuote, presentTransaction, quoteTransfer,
} from '../services/transactions.js';
import { issuePayoutCode, payOut, verifyPayoutCode } from '../services/payouts.js';

export const transactionsRouter = Router();
transactionsRouter.use(requireAuth);

const idParam = z.object({ id: uuid });
const ip = (req: Request) => req.ip ?? null;

/** Dev-only: the plaintext code is returned so the flow can be tested without WhatsApp. Never in production. */
const devCode = (code: string | undefined) => (config.EXPOSE_DEV_PAYOUT_CODES && code ? { devPayoutCode: code } : {});

const sendingAccess = (req: Request) => (tx: TxRow) => assertBranchAccess(req, tx.sending_branch_id, 'You do not have access to the sending branch');
const receivingAccess = (req: Request) => (tx: TxRow) => assertBranchAccess(req, tx.receiving_branch_id, 'You do not have access to the receiving branch');

// ───────────── Quote and create ─────────────

const quoteSchema = z.object({
  sendingBranchId: uuid,
  receivingBranchId: uuid,
  sendAmount: positiveAmountString,
  senderCustomerId: uuid.optional(),
});

transactionsRouter.post('/quote', requirePermission('transactions.create'), async (req, res) => {
  const body = quoteSchema.parse(req.body);
  assertBranchAccess(req, body.sendingBranchId, 'You do not have access to the sending branch');
  const q = await quoteTransfer(pool, {
    sendingBranchId: body.sendingBranchId, receivingBranchId: body.receivingBranchId, sendAmount: body.sendAmount,
    senderCustomerId: body.senderCustomerId ?? null, recipientCustomerId: null, employeeId: req.auth!.userId, at: new Date(),
  });
  res.json(presentQuote(q));
});

const createSchema = z.object({
  sendingBranchId: uuid,
  receivingBranchId: uuid,
  sendAmount: positiveAmountString,
  senderCustomerId: uuid,
  recipient: z.object({ customerId: uuid.optional(), fullName: z.string().trim().min(2).max(200), phone }),
});

/** Creates a transfer awaiting cash. Requires an Idempotency-Key: a retried request returns the original transfer. */
transactionsRouter.post('/', requirePermission('transactions.create'), async (req, res) => {
  const key = parseIdempotencyKey(req.get('Idempotency-Key'), true)!;
  const body = createSchema.parse(req.body);
  assertBranchAccess(req, body.sendingBranchId, 'You do not have access to the sending branch');
  const result = await runIdempotent({ key, scope: `transactions.create:${req.auth!.userId}`, request: body }, async (db) => {
    const tx = await createTransfer(db, { ...body, idempotencyKey: key, actorId: req.auth!.userId, ipAddress: ip(req) });
    return { status: 201, body: presentTransaction(tx) };
  });
  res.status(result.status).set('Idempotent-Replayed', String(result.replayed)).json(result.body);
});

// ───────────── Listing ─────────────

const listSchema = z.object({
  branchId: uuid.optional(),
  direction: z.enum(['outgoing', 'incoming', 'all']).default('all'),
  status: z.string().trim().optional(),
  reference: z.string().trim().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.date().optional(),
});

transactionsRouter.get('/', requirePermission('transactions.read'), async (req, res) => {
  const q = listSchema.parse(req.query);
  const a = req.auth!;
  if (q.branchId) assertBranchAccess(req, q.branchId);
  // Branch filter: an explicit branch, else every branch in scope (or all branches for global users).
  const scope: string[] | null = q.branchId ? [q.branchId] : a.globalScope ? null : [...a.branchIds];
  const sideSql = {
    outgoing: 't.sending_branch_id = ANY($1::uuid[])',
    incoming: 't.receiving_branch_id = ANY($1::uuid[])',
    all: '(t.sending_branch_id = ANY($1::uuid[]) OR t.receiving_branch_id = ANY($1::uuid[]))',
  }[q.direction];
  const { rows } = await pool.query<TxRow>(
    `${TX_SELECT}
      WHERE ($1::uuid[] IS NULL OR ${sideSql})
        AND ($2::text IS NULL OR t.status::text = $2)
        AND ($3::text IS NULL OR t.reference = $3)
        AND ($4::timestamptz IS NULL OR t.created_at >= $4)
        AND ($5::timestamptz IS NULL OR t.created_at < $5)
        AND ($6::timestamptz IS NULL OR t.created_at < $6)
      ORDER BY t.created_at DESC LIMIT $7`,
    [scope, q.status ?? null, q.reference ?? null, q.from ?? null, q.to ?? null, q.before ?? null, q.limit]);
  res.json({ transactions: rows.map(presentTransaction) });
});

/** Funded transfers waiting to be paid out at the user's branches (payout officer's live list). */
transactionsRouter.get('/incoming', requirePermission('payouts.incoming'), async (req, res) => {
  const q = z.object({ branchId: uuid.optional() }).parse(req.query);
  const a = req.auth!;
  if (q.branchId) assertBranchAccess(req, q.branchId);
  const scope: string[] | null = q.branchId ? [q.branchId] : a.globalScope ? null : [...a.branchIds];
  const { rows } = await pool.query<TxRow>(
    `${TX_SELECT}
      WHERE ($1::uuid[] IS NULL OR t.receiving_branch_id = ANY($1::uuid[]))
        AND t.status = 'FUNDED' AND t.payout_status = 'READY'
      ORDER BY t.funded_at ASC LIMIT 500`, [scope]);
  res.json({ transactions: rows.map(presentTransaction) });
});

transactionsRouter.get('/:id', requirePermission('transactions.read'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const tx = await loadTx(pool, id);
  assertAnyBranchAccess(req, [tx.sending_branch_id, tx.receiving_branch_id]);
  const [events, payment, payout, codes] = await Promise.all([
    pool.query(`SELECT seq::text AS seq, type, payload, actor_id AS "actorId", created_at AS "createdAt"
                  FROM transaction_events WHERE transaction_id = $1 ORDER BY seq`, [id]),
    pool.query(`SELECT id, amount, currency, recorded_by_id AS "recordedById", created_at AS "createdAt"
                  FROM transaction_payments WHERE transaction_id = $1`, [id]),
    pool.query(`SELECT id, amount, currency, branch_id AS "branchId", paid_by_id AS "paidById", created_at AS "createdAt"
                  FROM transaction_payouts WHERE transaction_id = $1`, [id]),
    pool.query(`SELECT id, issued_at AS "issuedAt", expires_at AS "expiresAt", attempts, max_attempts AS "maxAttempts",
                       locked_until AS "lockedUntil", used_at AS "usedAt", revoked_at AS "revokedAt"
                  FROM payout_verification_codes WHERE transaction_id = $1 ORDER BY issued_at`, [id]),
  ]);
  res.json({
    ...presentTransaction(tx),
    events: events.rows,
    payment: payment.rows[0] ?? null,
    payout: payout.rows[0] ?? null,
    payoutCodes: codes.rows,
  });
});

// ───────────── Collect and cancel ─────────────

/**
 * Records the cash received. Idempotent by state: collecting a funded transfer again returns the
 * original payment (200) instead of recording a second one. Also issues and queues the payout code.
 */
transactionsRouter.post('/:id/collect', requirePermission('transactions.collect'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = z.object({ amountReceived: positiveAmountString.optional() }).parse(req.body ?? {});
  let issued: string | undefined;
  const result = await withTransaction((db) => collectCash(db,
    { txId: id, amountReceived: body.amountReceived, actorId: req.auth!.userId, ipAddress: ip(req), assertAccess: sendingAccess(req) },
    async (tx) => { issued = (await issuePayoutCode(db, tx, { actorId: req.auth!.userId, ipAddress: ip(req), isResend: false })).code; }));
  res.status(result.replayed ? 200 : 201).set('Idempotent-Replayed', String(result.replayed)).json({
    transaction: presentTransaction(result.tx),
    payment: result.payment,
    ...devCode(issued),
  });
});

transactionsRouter.post('/:id/cancel', requirePermission('transactions.create'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = z.object({ reason }).parse(req.body);
  const tx = await withTransaction((db) => cancelTransfer(db, { txId: id, reason: body.reason, actorId: req.auth!.userId, ipAddress: ip(req), assertAccess: sendingAccess(req) }));
  res.json(presentTransaction(tx));
});

// ───────────── Payout (Step D) ─────────────

/**
 * Issues (or re-issues) the payout code. Allowed for staff of either branch who collect or pay out.
 * The new code supersedes any live one and is queued for WhatsApp delivery to the recipient.
 */
transactionsRouter.post('/:id/payout-code', async (req, res) => {
  const { id } = idParam.parse(req.params);
  const a = req.auth!;
  if (!a.permissions.has('transactions.collect') && !a.permissions.has('transactions.payout')) {
    throw forbidden('Missing permission: transactions.collect or transactions.payout');
  }
  const issued = await withTransaction(async (db) => {
    const tx = await loadTx(db, id, true);
    assertAnyBranchAccess(req, [tx.sending_branch_id, tx.receiving_branch_id]);
    return issuePayoutCode(db, tx, { actorId: a.userId, ipAddress: ip(req), isResend: true });
  });
  res.status(201).json({ codeId: issued.codeId, expiresAt: issued.expiresAt, notificationId: issued.notificationId, ...devCode(issued.code) });
});

const codeSchema = z.object({ code: z.string().trim().min(1).max(12) });

transactionsRouter.post('/:id/verify-payout-code', requirePermission('transactions.payout'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { code } = codeSchema.parse(req.body);
  const result = await withTransaction((db) => verifyPayoutCode(db, { txId: id, code, actorId: req.auth!.userId, assertAccess: receivingAccess(req) }));
  if (!result.ok) throw result.error; // thrown after COMMIT so the attempt counter is kept
  res.json({ verified: true, transaction: presentTransaction(result.tx) });
});

transactionsRouter.post('/:id/payout', requirePermission('transactions.payout'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { code } = codeSchema.parse(req.body);
  const outcome = await withTransaction((db) => payOut(db, { txId: id, code, actorId: req.auth!.userId, ipAddress: ip(req), assertAccess: receivingAccess(req) }));
  if (!outcome.ok) throw outcome.error;
  res.status(201).json({ transaction: presentTransaction(outcome.result.tx), payout: outcome.result.payout });
});

