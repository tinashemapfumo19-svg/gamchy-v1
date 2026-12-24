import type { Queryable } from '../db/pool.js';
import { AppError } from '../errors.js';
import { money } from '../lib/money.js';

export type LimitScope = 'CUSTOMER' | 'EMPLOYEE' | 'BRANCH' | 'COUNTRY' | 'CURRENCY' | 'GLOBAL';

export interface LimitRow {
  id: string;
  scope: LimitScope;
  scope_ref: string | null;
  currency: string | null;
  min_amount: string | null;
  max_amount: string | null;
  daily_send_limit: string | null;
  daily_receive_limit: string | null;
  effective_from: Date;
  effective_to: Date | null;
  active: boolean;
  created_by_id: string | null;
  created_at: Date;
}

export function presentLimit(l: LimitRow) {
  return {
    id: l.id,
    scope: l.scope,
    scopeRef: l.scope_ref,
    currency: l.currency?.trim() ?? null,
    minAmount: l.min_amount,
    maxAmount: l.max_amount,
    dailySendLimit: l.daily_send_limit,
    dailyReceiveLimit: l.daily_receive_limit,
    effectiveFrom: l.effective_from,
    effectiveTo: l.effective_to,
    active: l.active,
    createdById: l.created_by_id,
    createdAt: l.created_at,
  };
}

/**
 * Scope references (scope_ref):
 *   GLOBAL   → null                    CURRENCY → null (the limit's currency column is the scope)
 *   COUNTRY  → ISO country code (ZW)    BRANCH   → branch code (HRE-001)
 *   EMPLOYEE → user id                  CUSTOMER → customer id
 * Every limit has a currency; amounts are only compared in that currency.
 */
export interface LimitContext {
  at: Date;
  sendCurrency: string;
  payoutCurrency: string;
  sendAmount: string;
  payoutAmount: string;
  sendingBranch: { id: string; code: string; countryCode: string };
  receivingBranch: { id: string; code: string; countryCode: string };
  employeeId: string;
  senderCustomerId: string | null;
  recipientCustomerId: string | null;
}

type Side = 'SEND' | 'RECEIVE';

function sideMatches(l: LimitRow, ctx: LimitContext, side: Side): boolean {
  const currency = side === 'SEND' ? ctx.sendCurrency : ctx.payoutCurrency;
  if (l.currency?.trim() !== currency) return false;
  const branch = side === 'SEND' ? ctx.sendingBranch : ctx.receivingBranch;
  switch (l.scope) {
    case 'GLOBAL':
    case 'CURRENCY':
      return true;
    case 'COUNTRY':
      return l.scope_ref === branch.countryCode;
    case 'BRANCH':
      return l.scope_ref === branch.code;
    case 'EMPLOYEE':
      return side === 'SEND' && l.scope_ref === ctx.employeeId;
    case 'CUSTOMER':
      return l.scope_ref !== null
        && l.scope_ref === (side === 'SEND' ? ctx.senderCustomerId : ctx.recipientCustomerId);
    default:
      return false;
  }
}

const COUNTED_STATUSES = `status NOT IN ('CANCELLED','FAILED','REFUNDED')`;

/** Sum already sent/received today (UTC) within the limit's scope, in the limit's currency. */
async function usedToday(db: Queryable, l: LimitRow, ctx: LimitContext, side: Side): Promise<string> {
  const amountCol = side === 'SEND' ? 't.send_amount' : 't.payout_amount';
  const currencyCol = side === 'SEND' ? 't.send_currency' : 't.payout_currency';
  const branchCol = side === 'SEND' ? 't.sending_branch_id' : 't.receiving_branch_id';
  const countryCol = side === 'SEND' ? 't.sending_country_id' : 't.receiving_country_id';
  const params: unknown[] = [l.currency, ctx.at];
  let scopeSql = 'TRUE';
  switch (l.scope) {
    case 'COUNTRY':
      params.push(l.scope_ref);
      scopeSql = `${countryCol} = (SELECT id FROM countries WHERE code = $3)`;
      break;
    case 'BRANCH':
      params.push(l.scope_ref);
      scopeSql = `${branchCol} = (SELECT id FROM branches WHERE code = $3)`;
      break;
    case 'EMPLOYEE':
      params.push(l.scope_ref);
      scopeSql = 't.created_by_id = $3::uuid';
      break;
    case 'CUSTOMER':
      params.push(l.scope_ref, side === 'SEND' ? 'SENDER' : 'RECIPIENT');
      scopeSql = `EXISTS (SELECT 1 FROM transaction_parties p WHERE p.transaction_id = t.id
                            AND p.customer_id = $3::uuid AND p.role = $4::party_role)`;
      break;
  }
  const { rows } = await db.query<{ used: string }>(
    `SELECT COALESCE(SUM(${amountCol}), 0)::text AS used FROM transactions t
      WHERE ${currencyCol} = $1 AND t.${COUNTED_STATUSES}
        AND t.created_at >= date_trunc('day', $2::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
        AND ${scopeSql}`, params);
  return rows[0].used;
}

export interface AppliedLimit {
  id: string;
  scope: LimitScope;
  scopeRef: string | null;
  currency: string;
  side: Side;
  minAmount: string | null;
  maxAmount: string | null;
  dailyLimit: string | null;
  usedToday: string | null;
}

/**
 * Checks every active limit that applies to the transfer. Throws 422 LIMIT_EXCEEDED on the first
 * violation; otherwise returns the applied limits, which are stored as the transaction's limit_snapshot.
 * NOTE: daily totals are read, not locked; two simultaneous transfers can both pass a nearly-full limit.
 */
export async function checkLimits(db: Queryable, ctx: LimitContext): Promise<AppliedLimit[]> {
  const { rows } = await db.query<LimitRow>(
    `SELECT * FROM transaction_limits
      WHERE active AND effective_from <= $1 AND (effective_to IS NULL OR effective_to > $1)`, [ctx.at]);
  const applied: AppliedLimit[] = [];
  const fail = (l: LimitRow, message: string, details: Record<string, unknown>) => {
    throw new AppError(422, 'LIMIT_EXCEEDED', message, { limitId: l.id, scope: l.scope, scopeRef: l.scope_ref, ...details });
  };

  for (const l of rows) {
    if (sideMatches(l, ctx, 'SEND')) {
      const amount = money(ctx.sendAmount);
      if (l.min_amount !== null && amount.lessThan(l.min_amount)) fail(l, `Amount is below the minimum of ${l.min_amount}`, { minAmount: l.min_amount });
      if (l.max_amount !== null && amount.greaterThan(l.max_amount)) fail(l, `Amount exceeds the maximum of ${l.max_amount}`, { maxAmount: l.max_amount });
      let used: string | null = null;
      if (l.daily_send_limit !== null) {
        used = await usedToday(db, l, ctx, 'SEND');
        if (money(used).plus(amount).greaterThan(l.daily_send_limit)) {
          fail(l, `Daily send limit of ${l.daily_send_limit} would be exceeded`, { dailySendLimit: l.daily_send_limit, usedToday: used });
        }
      }
      applied.push({ id: l.id, scope: l.scope, scopeRef: l.scope_ref, currency: ctx.sendCurrency, side: 'SEND',
        minAmount: l.min_amount, maxAmount: l.max_amount, dailyLimit: l.daily_send_limit, usedToday: used });
    }
    if (l.daily_receive_limit !== null && sideMatches(l, ctx, 'RECEIVE')) {
      const used = await usedToday(db, l, ctx, 'RECEIVE');
      if (money(used).plus(ctx.payoutAmount).greaterThan(l.daily_receive_limit)) {
        fail(l, `Daily receive limit of ${l.daily_receive_limit} would be exceeded`, { dailyReceiveLimit: l.daily_receive_limit, usedToday: used });
      }
      applied.push({ id: l.id, scope: l.scope, scopeRef: l.scope_ref, currency: ctx.payoutCurrency, side: 'RECEIVE',
        minAmount: null, maxAmount: null, dailyLimit: l.daily_receive_limit, usedToday: used });
    }
  }
  return applied;
}
