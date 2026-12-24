import { Decimal } from 'decimal.js';

// All money arithmetic uses arbitrary-precision decimals. Never use JS floats for money.
Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export { Decimal };

export type MoneyInput = string | number | Decimal;

export function money(value: MoneyInput): Decimal {
  const d = new Decimal(value);
  if (!d.isFinite()) throw new Error(`Invalid money value: ${String(value)}`);
  return d;
}

/** Round to the currency's configured decimal places (half-up). */
export function roundTo(value: MoneyInput, decimalPlaces: number): Decimal {
  return money(value).toDecimalPlaces(decimalPlaces, Decimal.ROUND_HALF_UP);
}

/** Render a stored amount as a display string; the format comes from configuration, not code. */
export function formatMoney(value: MoneyInput, currencyCode: string, decimalPlaces: number, template: string): string {
  const amount = roundTo(value, decimalPlaces).toFixed(decimalPlaces);
  return template.replace('{code}', currencyCode).replace('{amount}', amount);
}
