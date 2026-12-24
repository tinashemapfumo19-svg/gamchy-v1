import { describe, expect, it } from 'vitest';
import { type FeeContext, type FeeRule, calculateCommission, ruleMatches, selectFeeRule, specificity } from '../src/config/fees.js';

const T0 = new Date('2026-01-01T00:00:00Z');
const NOW = new Date('2026-06-01T12:00:00Z');

function rule(over: Partial<FeeRule> = {}): FeeRule {
  return {
    id: over.id ?? 'r-default', name: 'rule', routeId: null, sendingCountryId: null, receivingCountryId: null,
    sendCurrency: null, customerCategory: null, minAmount: null, maxAmount: null, percentage: '0.030000',
    fixedFee: null, minCommission: null, maxCommission: null, priority: 100, effectiveFrom: T0, effectiveTo: null,
    active: true, ...over,
  };
}

const ctx: FeeContext = {
  at: NOW, routeId: 'route-zw-zm', sendingCountryId: 'ZW', receivingCountryId: 'ZM', sendCurrency: 'USD',
  amount: '100.00', customerCategory: null,
};

describe('ruleMatches', () => {
  it('matches an unrestricted active rule', () => expect(ruleMatches(rule(), ctx)).toBe(true));
  it('ignores inactive rules', () => expect(ruleMatches(rule({ active: false }), ctx)).toBe(false));
  it('ignores rules that start in the future', () => expect(ruleMatches(rule({ effectiveFrom: new Date('2026-07-01Z') }), ctx)).toBe(false));
  it('treats effective_to as exclusive', () => {
    expect(ruleMatches(rule({ effectiveTo: NOW }), ctx)).toBe(false);
    expect(ruleMatches(rule({ effectiveTo: new Date(NOW.getTime() + 1) }), ctx)).toBe(true);
  });
  it('filters by route', () => {
    expect(ruleMatches(rule({ routeId: 'route-zw-zm' }), ctx)).toBe(true);
    expect(ruleMatches(rule({ routeId: 'route-zm-tz' }), ctx)).toBe(false);
  });
  it('filters by sending and receiving country', () => {
    expect(ruleMatches(rule({ sendingCountryId: 'ZW' }), ctx)).toBe(true);
    expect(ruleMatches(rule({ sendingCountryId: 'TZ' }), ctx)).toBe(false);
    expect(ruleMatches(rule({ receivingCountryId: 'ZM' }), ctx)).toBe(true);
    expect(ruleMatches(rule({ receivingCountryId: 'TZ' }), ctx)).toBe(false);
  });
  it('filters by send currency', () => {
    expect(ruleMatches(rule({ sendCurrency: 'USD' }), ctx)).toBe(true);
    expect(ruleMatches(rule({ sendCurrency: 'ZMW' }), ctx)).toBe(false);
  });
  it('filters by customer category, and a category rule never applies to an uncategorised customer', () => {
    expect(ruleMatches(rule({ customerCategory: 'VIP' }), { ...ctx, customerCategory: 'VIP' })).toBe(true);
    expect(ruleMatches(rule({ customerCategory: 'VIP' }), { ...ctx, customerCategory: 'STANDARD' })).toBe(false);
    expect(ruleMatches(rule({ customerCategory: 'VIP' }), ctx)).toBe(false);
  });
  it('applies an inclusive amount band', () => {
    const band = rule({ minAmount: '100.00', maxAmount: '500.00' });
    expect(ruleMatches(band, { ...ctx, amount: '100.00' })).toBe(true);
    expect(ruleMatches(band, { ...ctx, amount: '500.00' })).toBe(true);
    expect(ruleMatches(band, { ...ctx, amount: '99.99' })).toBe(false);
    expect(ruleMatches(band, { ...ctx, amount: '500.01' })).toBe(false);
  });
});

describe('selectFeeRule', () => {
  it('returns null when nothing matches (the transfer must be refused)', () => {
    expect(selectFeeRule([rule({ sendCurrency: 'TZS' })], ctx)).toBeNull();
    expect(selectFeeRule([], ctx)).toBeNull();
  });

  it('prefers the lowest priority number', () => {
    const chosen = selectFeeRule([rule({ id: 'a', priority: 100 }), rule({ id: 'b', priority: 10 })], ctx);
    expect(chosen?.id).toBe('b');
  });

  it('prefers the more specific rule at equal priority', () => {
    const general = rule({ id: 'general' });
    const route = rule({ id: 'route', routeId: 'route-zw-zm' });
    const routeBand = rule({ id: 'route-band', routeId: 'route-zw-zm', minAmount: '50', maxAmount: '200' });
    expect(selectFeeRule([general, route, routeBand], ctx)?.id).toBe('route-band');
    expect(specificity(routeBand)).toBe(3);
  });

  it('priority beats specificity', () => {
    const specific = rule({ id: 'specific', routeId: 'route-zw-zm', priority: 100 });
    const general = rule({ id: 'general', priority: 1 });
    expect(selectFeeRule([specific, general], ctx)?.id).toBe('general');
  });

  it('prefers the most recently effective rule when priority and specificity tie', () => {
    const older = rule({ id: 'older', effectiveFrom: T0 });
    const newer = rule({ id: 'newer', effectiveFrom: new Date('2026-03-01Z') });
    expect(selectFeeRule([older, newer], ctx)?.id).toBe('newer');
  });

  it('breaks complete ties deterministically by id', () => {
    expect(selectFeeRule([rule({ id: 'b' }), rule({ id: 'a' })], ctx)?.id).toBe('a');
    expect(selectFeeRule([rule({ id: 'a' }), rule({ id: 'b' })], ctx)?.id).toBe('a');
  });

  it('selects by amount band across tiers', () => {
    const small = rule({ id: 'small', maxAmount: '99.99', percentage: '0.05' });
    const large = rule({ id: 'large', minAmount: '100', percentage: '0.02' });
    expect(selectFeeRule([small, large], { ...ctx, amount: '50' })?.id).toBe('small');
    expect(selectFeeRule([small, large], { ...ctx, amount: '1000' })?.id).toBe('large');
  });
});

describe('calculateCommission', () => {
  it('computes a percentage commission', () => {
    expect(calculateCommission(rule(), '100.00', 2).toFixed(2)).toBe('3.00');
  });
  it('adds a fixed fee to the percentage', () => {
    expect(calculateCommission(rule({ fixedFee: '1.50' }), '100.00', 2).toFixed(2)).toBe('4.50');
  });
  it('supports a fixed-only fee', () => {
    expect(calculateCommission(rule({ percentage: null, fixedFee: '5' }), '1000', 2).toFixed(2)).toBe('5.00');
  });
  it('applies the minimum commission', () => {
    expect(calculateCommission(rule({ minCommission: '2.00' }), '10.00', 2).toFixed(2)).toBe('2.00');
  });
  it('applies the maximum commission', () => {
    expect(calculateCommission(rule({ maxCommission: '50.00' }), '10000.00', 2).toFixed(2)).toBe('50.00');
  });
  it('rounds half-up to the currency decimals', () => {
    // 3% of 10.15 = 0.3045 → 0.30 ; 3% of 10.25 = 0.3075 → 0.31
    expect(calculateCommission(rule(), '10.15', 2).toFixed(2)).toBe('0.30');
    expect(calculateCommission(rule(), '10.25', 2).toFixed(2)).toBe('0.31');
    // zero-decimal currency (TZS)
    expect(calculateCommission(rule(), '1050', 0).toFixed(0)).toBe('32');
  });
});
