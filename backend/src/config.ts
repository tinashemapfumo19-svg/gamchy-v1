import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  // 32+ chars. Used for HMAC of identity numbers and payout codes.
  TOKEN_HMAC_KEY: z.string().min(32, 'TOKEN_HMAC_KEY must be at least 32 characters'),
  // 64 hex chars = 32 bytes for AES-256-GCM.
  ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY must be 64 hex characters'),
  SESSION_TTL_HOURS: z.coerce.number().positive().default(12),
  CORS_ORIGINS: z.string().default(''),
  // Development/test only: include plaintext payout codes in API responses so the flow can be
  // exercised without WhatsApp. Refused in production (see refine below).
  EXPOSE_DEV_PAYOUT_CODES: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  // Background workers (outbox relay, notification sender). Tests drive them manually.
  WORKERS_ENABLED: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  WHATSAPP_PROVIDER: z.enum(['null', 'meta']).default('null'),
  WHATSAPP_API_VERSION: z.string().default('v21.0'),
  WHATSAPP_PHONE_NUMBER_ID: z.string().default(''),
  WHATSAPP_ACCESS_TOKEN: z.string().default(''),
  WHATSAPP_APP_SECRET: z.string().default(''),
  WHATSAPP_VERIFY_TOKEN: z.string().default(''),
}).superRefine((c, ctx) => {
  if (c.NODE_ENV === 'production' && c.EXPOSE_DEV_PAYOUT_CODES) {
    ctx.addIssue({ code: 'custom', path: ['EXPOSE_DEV_PAYOUT_CODES'], message: 'must be false in production' });
  }
  if (c.WHATSAPP_PROVIDER === 'meta') {
    for (const key of ['WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN'] as const) {
      if (!c[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'required when WHATSAPP_PROVIDER=meta' });
    }
  }
});

export type AppConfig = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${details}`);
  }
  return parsed.data;
}

export const config = loadConfig();
