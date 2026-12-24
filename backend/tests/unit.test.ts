import { describe, expect, it } from 'vitest';
import { decryptField, encryptField, generateNumericCode, hashPayoutCode, identifierIndex, verifyPayoutCodeHash } from '../src/lib/crypto.js';
import { formatMoney, money, roundTo } from '../src/lib/money.js';

describe('money', () => {
  it('avoids binary floating-point drift', () => {
    // 0.1 + 0.2 is 0.30000000000000004 in JS floats
    expect(money('0.1').plus('0.2').toFixed(2)).toBe('0.30');
  });

  it('rounds half-up to the currency precision', () => {
    expect(roundTo('10.125', 2).toFixed(2)).toBe('10.13');
    expect(roundTo('10.5', 0).toFixed(0)).toBe('11');
  });

  it('calculates a 3% commission exactly', () => {
    const commission = roundTo(money('100').times('0.03'), 2);
    expect(commission.toFixed(2)).toBe('3.00');
    expect(money('100').plus(commission).toFixed(2)).toBe('103.00');
  });

  it('formats using a configured template, not hardcoded symbols', () => {
    expect(formatMoney('100', 'USD', 2, '{code} {amount}')).toBe('USD 100.00');
    expect(formatMoney('100', 'TZS', 0, '{amount} {code}')).toBe('100 TZS');
  });

  it('rejects non-finite values', () => {
    expect(() => money('abc')).toThrow();
  });
});

describe('crypto', () => {
  it('round-trips encrypted identifiers and never returns the same ciphertext twice', () => {
    const a = encryptField('AB1234567');
    const b = encryptField('AB1234567');
    expect(a).not.toBe(b); // random IV
    expect(decryptField(a)).toBe('AB1234567');
  });

  it('detects tampered ciphertext', () => {
    const parts = encryptField('secret').split(':');
    parts[3] = Buffer.from('tampered!!').toString('base64');
    expect(() => decryptField(parts.join(':'))).toThrow();
  });

  it('indexes identifiers case- and space-insensitively', () => {
    expect(identifierIndex('ab 123 cd')).toBe(identifierIndex('AB123CD'));
    expect(identifierIndex('63-123456 a-78')).toBe(identifierIndex('63123456A78'));
    expect(identifierIndex('NATIONAL_ID:63123456A78')).not.toBe(identifierIndex('PASSPORT:63123456A78'));
  });

  it('generates numeric codes of the configured length with leading zeros', () => {
    for (let i = 0; i < 200; i++) {
      const code = generateNumericCode(5);
      expect(code).toMatch(/^\d{5}$/);
    }
  });

  it('hashes payout codes per transaction so codes cannot be replayed across transactions', () => {
    const h = hashPayoutCode('tx-1', '48291');
    expect(verifyPayoutCodeHash('tx-1', '48291', h)).toBe(true);
    expect(verifyPayoutCodeHash('tx-2', '48291', h)).toBe(false);
    expect(verifyPayoutCodeHash('tx-1', '48292', h)).toBe(false);
  });
});
