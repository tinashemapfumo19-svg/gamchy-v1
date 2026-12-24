import 'dotenv/config';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Integration tests share one database; run files sequentially.
    fileParallelism: false,
    // bcrypt (cost 12, pure JS) and schema resets are slow; keep production cost in tests.
    testTimeout: 60_000,
    hookTimeout: 120_000,
    include: ['tests/**/*.test.ts'],
    env: {
      NODE_ENV: 'test',
      // Override with TEST_DATABASE_URL in .env. This database is wiped on every run.
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://gamchy:gamchy_dev_pw@localhost:5432/gamchy_test',
      TOKEN_HMAC_KEY: 'test-only-hmac-key-0123456789abcdef-XYZ',
      ENCRYPTION_KEY: '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
      SEED_ADMIN_PASSWORD: 'TestAdmin-Passw0rd!',
      SESSION_TTL_HOURS: '12',
      EXPOSE_DEV_PAYOUT_CODES: 'true',
      WORKERS_ENABLED: 'false',
      WHATSAPP_PROVIDER: 'null',
      WHATSAPP_APP_SECRET: 'test-whatsapp-app-secret',
      WHATSAPP_VERIFY_TOKEN: 'test-verify-token',
    },
  },
});
