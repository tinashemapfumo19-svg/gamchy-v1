import { z } from 'zod';

/**
 * Money arrives as a decimal STRING ("150.00"), never a JSON number, so it is never parsed as a float.
 */
export const amountString = z
  .string()
  .trim()
  .regex(/^\d{1,14}(\.\d{1,6})?$/, 'Amount must be a decimal string with up to 6 decimal places');

export const positiveAmountString = amountString.refine((v) => /[1-9]/.test(v), {
  message: 'Amount must be greater than zero',
});

/** Fractional rate such as 0.030000 for 3%. */
export const rateString = z.string().trim().regex(/^\d{1,10}(\.\d{1,10})?$/, 'Rate must be a decimal string');

export const uuid = z.string().uuid();

/** E.164 phone number, e.g. +263771234567. */
export const phone = z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'Phone must be in E.164 format, e.g. +263771234567');

export const countryCode = z.string().trim().length(2).transform((v) => v.toUpperCase());
export const currencyCode = z.string().trim().length(3).transform((v) => v.toUpperCase());

/** Configuration changes must carry a reason (spec: every change is audited with a reason). */
export const reason = z.string().trim().min(3, 'A reason is required').max(500);

export const isoDate = z.coerce.date();

/** Password policy for user-chosen passwords. */
export const newPassword = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(200)
  .refine((v) => /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v), {
    message: 'Password must contain upper-case, lower-case and a digit',
  });
