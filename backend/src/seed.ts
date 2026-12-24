import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { pool, withTransaction } from './db/pool.js';
import { migrate } from './db/migrate.js';
import { hashPassword } from './auth/passwords.js';
import { PERMISSIONS, ROLES } from './auth/catalog.js';
import { recordAudit } from './db/audit.js';

/**
 * Idempotent seed. Everything here is DATA that administrators can change later through the
 * configuration module; nothing business-critical is compiled into application logic.
 *
 * ASSUMPTIONS (require business confirmation — see docs/ASSUMPTIONS.md):
 *  - Branch names and codes below are placeholders for the first three branches.
 *  - Every branch sends and pays out in US dollars (D-023); the operating currency is the `transfers.currency` setting.
 *  - Default commission of 3% is seeded as an ordinary fee rule with no route restriction.
 *  - Initial verification settings (24h expiry, 3 attempts, 15 min lockout, 3 resends) are placeholders.
 */
export async function seed(options: { adminPassword?: string; log?: (m: string) => void } = {}) {
  const log = options.log ?? console.log;
  await migrate(log);

  await withTransaction(async (db) => {
    // Countries
    const countries: Array<[string, string]> = [['ZW', 'Zimbabwe'], ['ZM', 'Zambia'], ['TZ', 'Tanzania']];
    for (const [code, name] of countries) {
      await db.query(`INSERT INTO countries (code, name) VALUES ($1, $2) ON CONFLICT (code) DO NOTHING`, [code, name]);
    }

    // Currencies: transfers are in US dollars only (D-023). Administrators can still add currencies as data.
    const currencies: Array<[string, string]> = [['USD', 'US Dollar']];
    for (const [code, name] of currencies) {
      await db.query(`INSERT INTO currencies (code, name) VALUES ($1, $2) ON CONFLICT (code) DO NOTHING`, [code, name]);
    }

    // Branches
    const branches: Array<[string, string, string, string, string]> = [
      ['HRE-001', 'Harare Head Office', 'ZW', 'USD', 'Africa/Harare'],
      ['LSK-001', 'Lusaka Branch', 'ZM', 'USD', 'Africa/Lusaka'],
      ['DSM-001', 'Dar es Salaam Branch', 'TZ', 'USD', 'Africa/Dar_es_Salaam'],
    ];
    for (const [code, name, country, currency, tz] of branches) {
      await db.query(
        `INSERT INTO branches (code, name, country_id, currency_code, timezone)
         SELECT $1, $2, c.id, $4, $5 FROM countries c WHERE c.code = $3
         ON CONFLICT (code) DO NOTHING`,
        [code, name, country, currency, tz],
      );
    }

    // Transfer routes: all six directions
    await db.query(
      `INSERT INTO transfer_routes (sending_country_id, receiving_country_id)
       SELECT s.id, r.id FROM countries s CROSS JOIN countries r
        WHERE s.id <> r.id
       ON CONFLICT DO NOTHING`,
    );

    // Permissions and roles
    for (const [key, description] of Object.entries(PERMISSIONS)) {
      await db.query(`INSERT INTO permissions (key, description) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`, [key, description]);
    }
    for (const [key, role] of Object.entries(ROLES)) {
      await db.query(`INSERT INTO roles (key, name, description) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING`, [key, role.name, role.description]);
      await db.query(
        `INSERT INTO role_permissions (role_id, permission_id)
         SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key = ANY($2::text[])
          WHERE r.key = $1 ON CONFLICT DO NOTHING`,
        [key, role.permissions],
      );
    }

    // Default commission (3%) as an ordinary, editable fee rule
    await db.query(
      `INSERT INTO fee_rules (name, percentage, effective_from, active)
       SELECT 'Default commission', 0.030000, now(), TRUE
        WHERE NOT EXISTS (SELECT 1 FROM fee_rules WHERE name = 'Default commission')`,
    );

    // Default operational settings (editable via configuration module)
    const settings: Record<string, unknown> = {
      'verification.codeLength': 5,
      'verification.expiryMinutes': 1440,
      'verification.maxAttempts': 3,
      'verification.lockoutMinutes': 15,
      'verification.maxResends': 3,
      'notifications.maxRetries': 5,
      'transfers.currency': 'USD',
    };
    for (const [key, value] of Object.entries(settings)) {
      await db.query(`INSERT INTO system_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`, [key, JSON.stringify(value)]);
    }

    // Recipient template: wording confirmed by the business (A-7). Stays unapproved, and unsent, until Meta approves it.
    await db.query(
      `INSERT INTO notification_templates (key, language, body, approved, active) VALUES
         ('RECIPIENT_PAYOUT_READY', 'en', 'Hello {{recipient_name}}. Your Gamchy transfer is ready for collection. Reference: {{reference}}. Amount: {{amount}}. Collection branch: {{branch}}. Your verification code is: {{code}}.', FALSE, TRUE)
       ON CONFLICT (key, language) DO NOTHING`,
    );
  });

  // Initial administrator
  const existing = await pool.query('SELECT 1 FROM users WHERE username = $1', ['admin']);
  if (existing.rowCount === 0) {
    const password = options.adminPassword ?? process.env.SEED_ADMIN_PASSWORD;
    if (!password || password.length < 12) {
      throw new Error('SEED_ADMIN_PASSWORD (min 12 characters) is required to create the initial administrator');
    }
    await withTransaction(async (db) => {
      const hash = await hashPassword(password);
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO users (username, full_name, password_hash, must_change_password)
         VALUES ('admin', 'System Administrator', $1, TRUE) RETURNING id`, [hash]);
      const userId = rows[0].id;
      await db.query(`INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE key = 'ADMINISTRATOR'`, [userId]);
      await recordAudit(db, { actorId: null, action: 'seed.admin_created', entityType: 'user', entityId: userId });
    });
    log('created initial administrator "admin" (password change required on first login)');
  }

  log('seed complete');
}

// Allow `npm run seed`
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  seed()
    .then(() => pool.end())
    .catch(async (err) => {
      console.error('seed failed:', err.message);
      await pool.end();
      process.exit(1);
    });
}
