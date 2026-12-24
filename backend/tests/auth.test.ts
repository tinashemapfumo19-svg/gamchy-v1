import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { closePool, resetDatabase } from './helpers.js';
import { LOGIN_MAX_FAILURES } from '../src/routes/auth.js';

const app = createApp();

beforeAll(async () => {
  await resetDatabase();
});
afterAll(closePool);

async function login(username: string, password: string) {
  return request(app).post('/api/auth/login').send({ username, password });
}

describe('authentication', () => {
  it('seeds countries, branches and the six transfer routes', async () => {
    const countries = await pool.query('SELECT code FROM countries ORDER BY code');
    expect(countries.rows.map((r) => r.code)).toEqual(['TZ', 'ZM', 'ZW']);
    const branches = await pool.query('SELECT count(*)::int AS n FROM branches');
    expect(branches.rows[0].n).toBe(3);
    const routes = await pool.query('SELECT count(*)::int AS n FROM transfer_routes');
    expect(routes.rows[0].n).toBe(6);
  });

  it('seeds the default 3% commission as editable data', async () => {
    const { rows } = await pool.query("SELECT percentage::text FROM fee_rules WHERE name = 'Default commission'");
    expect(rows[0].percentage).toBe('0.030000');
  });

  it('logs in the seeded administrator and returns an opaque token', async () => {
    const res = await login('admin', 'TestAdmin-Passw0rd!');
    expect(res.status).toBe(200);
    expect(res.body.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(res.body.user.roles).toContain('ADMINISTRATOR');
    expect(res.body.user.permissions).toContain('config.manage');
  });

  it('stores only a hash of the session token', async () => {
    const res = await login('admin', 'TestAdmin-Passw0rd!');
    const { rows } = await pool.query('SELECT token_hash FROM auth_sessions');
    expect(rows.some((r) => r.token_hash === res.body.token)).toBe(false);
  });

  it('rejects a wrong password with a generic message', async () => {
    const res = await login('admin', 'wrong-password-123');
    expect(res.status).toBe(401);
    expect(res.body.error.message).toBe('Invalid username or password');
  });

  it('gives the same generic error for an unknown username', async () => {
    const res = await login('nobody', 'whatever-password');
    expect(res.status).toBe(401);
    expect(res.body.error.message).toBe('Invalid username or password');
  });

  it('locks the account after repeated failures, even with the correct password afterwards', async () => {
    await resetDatabase();
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) {
      await login('admin', 'bad-password-xxx');
    }
    const locked = await login('admin', 'TestAdmin-Passw0rd!');
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
  });

  it('returns the current user from a valid token and rejects requests without one', async () => {
    await resetDatabase();
    const { body } = await login('admin', 'TestAdmin-Passw0rd!');
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.username).toBe('admin');
    expect(me.body.globalScope).toBe(true);

    const anon = await request(app).get('/api/auth/me');
    expect(anon.status).toBe(401);
  });

  it('revokes the session on logout so the token no longer works', async () => {
    const { body } = await login('admin', 'TestAdmin-Passw0rd!');
    const out = await request(app).post('/api/auth/logout').set('Authorization', `Bearer ${body.token}`);
    expect(out.status).toBe(204);
    const after = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${body.token}`);
    expect(after.status).toBe(401);
  });

  it('returns a validation error for malformed input', async () => {
    const res = await request(app).post('/api/auth/login').send({ username: '' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('reports health with database status', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.database).toBe('ok');
  });
});

describe('audit and ledger integrity', () => {
  it('writes audit rows for login and failed login', async () => {
    await resetDatabase();
    await login('admin', 'bad-password-xxx');
    await login('admin', 'TestAdmin-Passw0rd!');
    const { rows } = await pool.query("SELECT action FROM audit_logs ORDER BY seq");
    const actions = rows.map((r) => r.action);
    expect(actions).toContain('auth.login_failed');
    expect(actions).toContain('auth.login');
  });

  it('refuses to update or delete audit rows (append-only)', async () => {
    await resetDatabase();
    await login('admin', 'TestAdmin-Passw0rd!');
    await expect(pool.query("UPDATE audit_logs SET action = 'tampered'")).rejects.toThrow(/append-only/);
    await expect(pool.query('DELETE FROM audit_logs')).rejects.toThrow(/append-only/);
  });

  it('refuses to store money as floating point', async () => {
    const { rows } = await pool.query<{ data_type: string }>(
      `SELECT data_type FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name IN ('amount','send_amount','payout_amount','rate','commission_amount')`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.data_type).toBe('numeric');
  });
});
