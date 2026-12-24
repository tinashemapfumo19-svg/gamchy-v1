import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../auth/middleware.js';
import { pool } from '../db/pool.js';
import { forbidden } from '../errors.js';
import { uuid } from '../lib/validation.js';

export const reportsRouter = Router();
reportsRouter.use(requireAuth, requirePermission('reports.read'));

/** Branches the caller may report on: an explicit branch, every branch in scope, or null (= all) for global users. */
function scopeFor(req: Parameters<Parameters<typeof reportsRouter.get>[1]>[0], branchId?: string): string[] | null {
  const a = req.auth!;
  if (branchId) {
    if (!a.globalScope && !a.branchIds.has(branchId)) throw forbidden('You do not have access to this branch');
    return [branchId];
  }
  return a.globalScope ? null : [...a.branchIds];
}

const periodSchema = z.object({
  branchId: uuid.optional(),
  from: z.coerce.date().default(() => new Date(Date.now() - 30 * 86400_000)),
  to: z.coerce.date().default(() => new Date()),
});

/** Dashboard overview: counts by status and money totals per currency for a period. */
reportsRouter.get('/summary', async (req, res) => {
  const q = periodSchema.parse(req.query);
  const scope = scopeFor(req, q.branchId);
  const params = [scope, q.from, q.to];
  const where = `($1::uuid[] IS NULL OR t.sending_branch_id = ANY($1::uuid[]) OR t.receiving_branch_id = ANY($1::uuid[]))
                 AND t.created_at >= $2 AND t.created_at < $3`;
  const [byStatus, sent, paid] = await Promise.all([
    pool.query<{ status: string; n: number }>(`SELECT t.status::text, count(*)::int AS n FROM transactions t WHERE ${where} GROUP BY t.status ORDER BY t.status`, params),
    pool.query<{ currency: string; count: number; send_total: string; commission_total: string }>(
      `SELECT t.send_currency AS currency, count(*)::int AS count, SUM(t.send_amount)::text AS send_total, SUM(t.commission_amount)::text AS commission_total
         FROM transactions t WHERE ${where} AND t.payment_status = 'PAID' GROUP BY t.send_currency ORDER BY 1`, params),
    pool.query<{ currency: string; count: number; payout_total: string }>(
      `SELECT t.payout_currency AS currency, count(*)::int AS count, SUM(t.payout_amount)::text AS payout_total
         FROM transactions t WHERE ${where} AND t.status = 'PAID_OUT' GROUP BY t.payout_currency ORDER BY 1`, params),
  ]);
  res.json({
    from: q.from, to: q.to, branchId: q.branchId ?? null,
    byStatus: Object.fromEntries(byStatus.rows.map((r) => [r.status, r.n])),
    funded: sent.rows.map((r) => ({ currency: r.currency.trim(), count: r.count, sendTotal: r.send_total, commissionTotal: r.commission_total })),
    paidOut: paid.rows.map((r) => ({ currency: r.currency.trim(), count: r.count, payoutTotal: r.payout_total })),
  });
});

/** Daily volumes for charts. */
reportsRouter.get('/daily', async (req, res) => {
  const q = periodSchema.parse(req.query);
  const scope = scopeFor(req, q.branchId);
  const { rows } = await pool.query<{ day: string; currency: string; count: number; send_total: string; commission_total: string }>(
    `SELECT to_char(date_trunc('day', t.funded_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day, t.send_currency AS currency,
            count(*)::int AS count, SUM(t.send_amount)::text AS send_total, SUM(t.commission_amount)::text AS commission_total
       FROM transactions t
      WHERE ($1::uuid[] IS NULL OR t.sending_branch_id = ANY($1::uuid[])) AND t.funded_at >= $2 AND t.funded_at < $3
      GROUP BY 1, 2 ORDER BY 1, 2`, [scope, q.from, q.to]);
  res.json({ days: rows.map((r) => ({ day: r.day, currency: r.currency.trim(), count: r.count, sendTotal: r.send_total, commissionTotal: r.commission_total })) });
});

/** Open inter-branch obligations, netted by branch pair and currency. */
reportsRouter.get('/obligations', async (req, res) => {
  const q = z.object({ branchId: uuid.optional(), status: z.enum(['OPEN', 'SETTLED']).default('OPEN') }).parse(req.query);
  const scope = scopeFor(req, q.branchId);
  const { rows } = await pool.query(
    `SELECT o.creditor_branch_id AS "owedByBranchId", cb.code AS "owedByBranch",
            o.debtor_branch_id AS "owedToBranchId", db.code AS "owedToBranch",
            o.currency, count(*)::int AS count, SUM(o.amount)::text AS total
       FROM branch_obligations o
       JOIN branches cb ON cb.id = o.creditor_branch_id JOIN branches db ON db.id = o.debtor_branch_id
      WHERE o.status = $2 AND ($1::uuid[] IS NULL OR o.creditor_branch_id = ANY($1::uuid[]) OR o.debtor_branch_id = ANY($1::uuid[]))
      GROUP BY 1, 2, 3, 4, 5 ORDER BY 2, 4, 5`, [scope, q.status]);
  res.json({ obligations: rows.map((r) => ({ ...r, currency: (r.currency as string).trim() })) });
});

/** Trial balance per account (global users only): proves the ledger balances per currency. */
reportsRouter.get('/trial-balance', async (req, res) => {
  if (!req.auth!.globalScope) throw forbidden('The trial balance requires global scope');
  const { rows } = await pool.query(
    `SELECT a.code, a.name, a.type, a.currency,
            COALESCE(SUM(e.amount) FILTER (WHERE e.side = 'DEBIT'), 0)::text AS debit,
            COALESCE(SUM(e.amount) FILTER (WHERE e.side = 'CREDIT'), 0)::text AS credit
       FROM accounts a LEFT JOIN ledger_entries e ON e.account_id = a.id
      GROUP BY a.id ORDER BY a.currency, a.code`);
  res.json({ accounts: rows.map((r) => ({ ...r, currency: (r.currency as string).trim() })) });
});
