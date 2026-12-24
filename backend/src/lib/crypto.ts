import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';

const encKey = Buffer.from(config.ENCRYPTION_KEY, 'hex');
const hmacKey = Buffer.from(config.TOKEN_HMAC_KEY, 'utf8');

/** AES-256-GCM encryption for sensitive identifiers. Output: v1:<iv>:<tag>:<ciphertext> (base64). */
export function encryptField(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encKey, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64'), tag.toString('base64'), ct.toString('base64')].join(':');
}

export function decryptField(stored: string): string {
  const [version, ivB64, tagB64, ctB64] = stored.split(':');
  if (version !== 'v1' || !ivB64 || !tagB64 || !ctB64) throw new Error('Unsupported ciphertext format');
  const decipher = createDecipheriv('aes-256-gcm', encKey, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString('utf8');
}

/**
 * Deterministic keyed index for exact-match lookups of identifiers without decrypting.
 * Separators (spaces, dashes, slashes, dots) and case are ignored, so "63-123456 A-78" and
 * "63123456a78" index identically. ':' is kept so callers can namespace (e.g. "PASSPORT:...").
 */
export function identifierIndex(value: string): string {
  const normalised = value.replace(/[^0-9A-Za-z:]/g, '').toUpperCase();
  return createHmac('sha256', hmacKey).update(`id:${normalised}`).digest('hex');
}

/** Keyed hash of a payout verification code. Plaintext codes are never stored. */
export function hashPayoutCode(transactionId: string, code: string): string {
  return createHmac('sha256', hmacKey).update(`payout:${transactionId}:${code}`).digest('hex');
}

export function verifyPayoutCodeHash(transactionId: string, code: string, expectedHex: string): boolean {
  const a = Buffer.from(hashPayoutCode(transactionId, code), 'hex');
  const b = Buffer.from(expectedHex, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Uniformly random numeric code of the given length (cryptographically secure). */
export function generateNumericCode(length: number): string {
  if (!Number.isInteger(length) || length < 4 || length > 10) {
    throw new Error('Code length must be an integer between 4 and 10');
  }
  const max = 10 ** length;
  return randomInt(0, max).toString().padStart(length, '0');
}

/** Opaque bearer token. Only its SHA-256 is stored. */
export function generateOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
