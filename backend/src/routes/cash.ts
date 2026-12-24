import { Router, type Request } from 'express';
import { z } from 'zod';
import { assertBranchAccess, requireAuth, requirePermission } from '../auth/middleware.js';
import { pool } from '../db/pool.js';
import { parseIdempotencyKey, runIdempotent } from '../db/idempotency.js';
import { recordAudit } from '../db/audit.js';
import { badRequest, forbidden } from '../errors.js';
import { branchAccount, postJournal } from '../ledger/ledger.js';
import { money } from '../lib/money.js';
import { currencyCode, positiveAmountString, reason, uuid } from '../lib/validation.js';

export const cashRouter = Router();
cashRouter.use(requireAuth);

function requireCashView(req: Request) {
  const p = req.auth!.permissions;
  if (!p.has('cash.manage') && !p.has('cash.monitor')) throw forbidden('Missing permission: cash.manage or cash.monitor');
}

/** Expected cash on hand per currency, from the append-only cash movements. */
cashRouter.get('/position', async (req, res) => {
  requireCashView(req);
  const { branchId } = z.object({ branchId: uuid }).parse(req.query);
  assertBranchAccess(req, branchId);
  const { rows } = await pool.query<{ currency: string; cash_in: string; cash_out: string; movements: number }>(
    `SELECT currency,
            COALESCE(SUM(amount) FILTER (WHERE direction = 'IN'), 0)::text AS cash_in,
            COALESCE(SUM(amount) FILTER (WHERE direction = 'OUT'), 0)::text AS cash_out,
            count(*)::int AS movements
       FROM cash_movements WHERE branch_id = $1 GROUP BY currency ORDER BY currency`, [branchId]);
  res.json({
    branchId,
    positions: rows.map((r) => ({
      currency: r.currency.trim(), cashIn: r.cash_in, cashOut: r.cash_out,
      balance: money(r.cash_in).minus(r.cash_out).toFixed(), movements: r.movements,
    })),
  });
});

cashRouter.get('/movements', async (req, res) => {
  requireCashView(req);
  const q = z.object({ branchId: uuid, limit: z.coerce.number().int().min(1).max(500).default(100), before: z.coerce.date().optional() }).parse(req.query);
  assertBranchAccess(req, q.branchId);
  const { rows } = await pool.query(
    `SELECT m.id, m.type, m.direction, m.currency, m.amount::text AS amount, m.transaction_id AS "transactionId",
            t.reference, m.created_by_id AS "createdById", u.username AS "createdBy", m.created_at AS "createdAt"
       FROM cash_movements m LEFT JOIN transactions t ON t.id = m.transaction_id LEFT JOIN users u ON u.id = m.created_by_id
      WHERE m.branch_id = $1 AND ($2::timestamptz IS NULL OR m.created_at < $2)
      ORDER BY m.created_at DESC LIMIT $3`, [q.branchId, q.before ?? null, q.limit]);
  res.json({ movements: rows });
});

/**
 * Places cash into a branch (opening float, top-up) or removes it. Posted to the ledger against the
 * branch float (equity) account. Requires cash.monitor, branch scope, a reason and an Idempotency-Key.
 */
cashRouter.post('/float', requirePermission('cash.monitor'), async (req, res) => {
  const key = parseIdempotencyKey(req.get('Idempotency-Key'), true)!;
  const body = z.object({ branchId: uuid, currency: currencyCode, amount: positiveAmountString, direction: z.enum(['IN', 'OUT']), reason }).parse(req.body);
  assertBranchAccess(req, body.branchId);
  const result = await runIdempotent({ key, scope: `cash.float:${req.auth!.userId}`, request: body }, async (db) => {
    const branch = (await db.query<{ id: string; code: string }>('SELECT id, code FROM branches WHERE id = $1', [body.branchId])).rows[0];
    if (!branch) throw badRequest('Unknown branch');
    const cur = (await db.query<{ decimal_places: number }>('SELECT decimal_places FROM currencies WHERE code = $1 AND active', [body.currency])).rows[0];
    if (!cur) throw badRequest('Unknown or inactive currency');
    if (money(body.amount).decimalPlaces() > cur.decimal_places) throw badRequest(`${body.currency} allows ${cur.decimal_places} decimal places`);
    const type = body.direction === 'IN' ? 'OPENING_BALANCE' : 'ADJUSTMENT';
    const { rows } = await db.query<{ id: string; created_at: Date }>(
      `INSERT INTO cash_movements (branch_id, type, direction, currency, amount, created_by_id, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, created_at`,
      [branch.id, type, body.direction, body.currency, body.amount, req.auth!.userId, `float:${req.auth!.userId}:${key}`]);
    const [cash, float] = await Promise.all([branchAccount(db, 'CASH', branch, body.currency), branchAccount(db, 'OPENING_FLOAT', branch, body.currency)]);
    await postJournal(db, {
      reference: `FLOAT-${rows[0].id}`, description: `Cash float ${body.direction} at ${branch.code}: ${body.reason}`, createdById: req.auth!.userId,
      lines: body.direction === 'IN'
        ? [{ accountId: cash, side: 'DEBIT', amount: body.amount, currency: body.currency }, { accountId: float, side: 'CREDIT', amount: body.amount, currency: body.currency }]
        : [{ accountId: float, side: 'DEBIT', amount: body.amount, currency: body.currency }, { accountId: cash, side: 'CREDIT', amount: body.amount, currency: body.currency }],
    });
    await recordAudit(db, { actorId: req.auth!.userId, action: 'cash.float', entityType: 'branch', entityId: branch.id,
      after: { direction: body.direction, amount: body.amount, currency: body.currency, cashMovementId: rows[0].id }, reason: body.reason, ipAddress: req.ip ?? null });
    return { status: 201, body: { id: rows[0].id, type, direction: body.direction, currency: body.currency, amount: body.amount, createdAt: rows[0].created_at } };
  });
  res.status(result.status).json(result.body);
});
