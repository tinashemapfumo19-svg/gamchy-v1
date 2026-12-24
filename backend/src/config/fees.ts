import type { Queryable } from '../db/pool.js';
import { Decimal, money, roundTo, type MoneyInput } from '../lib/money.js';

/** A fee rule as used by the engine. Amounts are decimal strings exactly as stored. */
export interface FeeRule {
  id: string;
  name: string;
  routeId: string | null;
  sendingCountryId: string | null;
  receivingCountryId: string | null;
  sendCurrency: string | null;
  customerCategory: string | null;
  minAmount: string | null;
  maxAmount: string | null;
  percentage: string | null;
  fixedFee: string | null;
  minCommission: string | null;
  maxCommission: string | null;
  priority: number;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  active: boolean;
}

export interface FeeContext {
  at: Date;
  routeId: string | null;
  sendingCountryId: string;
  receivingCountryId: string;
  sendCurrency: string;
  amount: MoneyInput;
  customerCategory?: string | null;
}

/** True when the rule applies to the context. A null criterion on the rule means "any". */
export function ruleMatches(rule: FeeRule, ctx: FeeContext): boolean {
  if (!rule.active) return false;
  if (rule.effectiveFrom > ctx.at) return false;
  if (rule.effectiveTo && rule.effectiveTo <= ctx.at) return false; // effective_to is exclusive
  if (rule.routeId && rule.routeId !== ctx.routeId) return false;
  if (rule.sendingCountryId && rule.sendingCountryId !== ctx.sendingCountryId) return false;
  if (rule.receivingCountryId && rule.receivingCountryId !== ctx.receivingCountryId) return false;
  if (rule.sendCurrency && rule.sendCurrency !== ctx.sendCurrency) return false;
  if (rule.customerCategory && rule.customerCategory !== (ctx.customerCategory ?? null)) return false;
  const amount = money(ctx.amount);
  if (rule.minAmount !== null && amount.lessThan(rule.minAmount)) return false; // band is inclusive
  if (rule.maxAmount !== null && amount.greaterThan(rule.maxAmount)) return false;
  return true;
}

/** Number of criteria the rule restricts on; a more specific rule beats a general one at equal priority. */
export function specificity(rule: FeeRule): number {
  return [rule.routeId, rule.sendingCountryId, rule.receivingCountryId, rule.sendCurrency,
    rule.customerCategory, rule.minAmount, rule.maxAmount].filter((v) => v !== null).length;
}

/**
 * Chooses the fee rule for a transfer. Among matching rules:
 *   1. lowest `priority` number wins (priority 1 beats 100);
 *   2. then the most specific rule;
 *   3. then the most recently effective rule;
 *   4. then the lowest id, so the choice is always deterministic.
 * Returns null when no rule matches — the caller must refuse the transfer, never guess a fee.
 */
export function selectFeeRule(rules: readonly FeeRule[], ctx: FeeContext): FeeRule | null {
  const candidates = rules.filter((r) => ruleMatches(r, ctx));
  candidates.sort((a, b) =>
    a.priority - b.priority
    || specificity(b) - specificity(a)
    || b.effectiveFrom.getTime() - a.effectiveFrom.getTime()
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return candidates[0] ?? null;
}

/**
 * commission = amount × percentage + fixed fee, clamped to [min_commission, max_commission],
 * rounded half-up to the send currency's decimal places.
 */
export function calculateCommission(rule: FeeRule, amount: MoneyInput, decimalPlaces: number): Decimal {
  let fee = money(0);
  if (rule.percentage !== null) fee = fee.plus(money(amount).times(rule.percentage));
  if (rule.fixedFee !== null) fee = fee.plus(rule.fixedFee);
  if (rule.minCommission !== null && fee.lessThan(rule.minCommission)) fee = money(rule.minCommission);
  if (rule.maxCommission !== null && fee.greaterThan(rule.maxCommission)) fee = money(rule.maxCommission);
  return roundTo(fee, decimalPlaces);
}

// ───────────── persistence ─────────────

export interface FeeRuleRow {
  id: string; name: string; route_id: string | null; sending_country_id: string | null;
  receiving_country_id: string | null; send_currency: string | null; customer_category: string | null;
  min_amount: string | null; max_amount: string | null; percentage: string | null; fixed_fee: string | null;
  min_commission: string | null; max_commission: string | null; priority: number;
  effective_from: Date; effective_to: Date | null; active: boolean; created_by_id: string | null; created_at: Date;
}

export function toFeeRule(r: FeeRuleRow): FeeRule {
  return {
    id: r.id,
    name: r.name,
    routeId: r.route_id,
    sendingCountryId: r.sending_country_id,
    receivingCountryId: r.receiving_country_id,
    sendCurrency: r.send_currency?.trim() ?? null,
    customerCategory: r.customer_category,
    minAmount: r.min_amount,
    maxAmount: r.max_amount,
    percentage: r.percentage,
    fixedFee: r.fixed_fee,
    minCommission: r.min_commission,
    maxCommission: r.max_commission,
    priority: r.priority,
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
    active: r.active,
  };
}

/** Loads rules that could be in effect at `at`; matching is then done in code by selectFeeRule. */
export async function loadCandidateFeeRules(db: Queryable, at: Date): Promise<FeeRule[]> {
  const { rows } = await db.query<FeeRuleRow>(
    `SELECT * FROM fee_rules
      WHERE active AND effective_from <= $1 AND (effective_to IS NULL OR effective_to > $1)`, [at]);
  return rows.map(toFeeRule);
}
