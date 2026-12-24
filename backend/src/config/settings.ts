import type { Queryable } from '../db/pool.js';
import { AppError } from '../errors.js';

/** Reads system_settings values by key. Values are JSON; callers validate the shape they need. */
export async function getSettings(db: Queryable, keys: string[]): Promise<Record<string, unknown>> {
  const { rows } = await db.query<{ key: string; value: unknown }>(
    'SELECT key, value FROM system_settings WHERE key = ANY($1::text[])', [keys]);
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export async function getIntSetting(db: Queryable, key: string): Promise<number> {
  const values = await getSettings(db, [key]);
  const v = values[key];
  if (typeof v !== 'number' || !Number.isInteger(v)) {
    throw new AppError(500, 'CONFIG_MISSING', `System setting ${key} is missing or not an integer`);
  }
  return v;
}

export interface VerificationSettings {
  codeLength: number;
  expiryMinutes: number;
  maxAttempts: number;
  lockoutMinutes: number;
  maxResends: number;
}

export async function getVerificationSettings(db: Queryable): Promise<VerificationSettings> {
  const [codeLength, expiryMinutes, maxAttempts, lockoutMinutes, maxResends] = await Promise.all([
    getIntSetting(db, 'verification.codeLength'),
    getIntSetting(db, 'verification.expiryMinutes'),
    getIntSetting(db, 'verification.maxAttempts'),
    getIntSetting(db, 'verification.lockoutMinutes'),
    getIntSetting(db, 'verification.maxResends'),
  ]);
  return { codeLength, expiryMinutes, maxAttempts, lockoutMinutes, maxResends };
}

/** The one currency every transfer is sent and paid out in (setting `transfers.currency`, "USD"; D-023). */
export async function getTransferCurrency(db: Queryable): Promise<string> {
  const v = (await getSettings(db, ['transfers.currency']))['transfers.currency'];
  if (typeof v !== 'string' || !/^[A-Z]{3}$/.test(v)) {
    throw new AppError(500, 'CONFIG_MISSING', 'System setting transfers.currency is missing or not a currency code');
  }
  return v;
}
