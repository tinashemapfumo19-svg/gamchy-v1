import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { workspacesFor } from '../src/auth/workspaces.js';
import { ROLES } from '../src/auth/catalog.js';
import { ADMIN_PASSWORD, USER_PASSWORD, adminToken, auth, closePool, login, resetDatabase, staffToken } from './helpers.js';

const app = createApp();
let admin: string;
let cashier: string;
let manager: string;

beforeAll(async () => {
  await resetDatabase();
  admin = await adminToken(app);
  cashier = (await staffToken(app, admin, 'hand.cashier', ['CASHIER'], ['HRE-001'])).token;
  manager = (await staffToken(app, admin, 'hand.manager', ['BRANCH_MANAGER'], ['HRE-001'])).token;
});
afterAll(closePool);

const role = (key: string, globalScope = false) => workspacesFor({ permissions: new Set(ROLES[key].permissions), globalScope });
const handoff = (token: string, target: string) => request(app).post('/api/auth/handoff').set(auth(token)).send({ target });
const redeem = (code: string) => request(app).post('/api/auth/handoff/redeem').send({ code });

describe('one sign-in page: where each role lands', () => {
  it('sends counter staff to the agent app and managers and administrators to the dashboard', () => {
    expect(role('CASHIER')).toEqual({ workspaces: ['agent'], home: 'agent' });
    expect(role('PAYOUT_OFFICER')).toEqual({ workspaces: ['agent'], home: 'agent' });
    expect(role('BRANCH_MANAGER')).toEqual({ workspaces: ['agent', 'dashboard'], home: 'dashboard' });
    expect(role('ADMINISTRATOR', true)).toEqual({ workspaces: ['agent', 'dashboard'], home: 'dashboard' });
  });

  it('returns home and workspaces from sign-in and from /me', async () => {
    const res = await login(app, 'hand.cashier', USER_PASSWORD);
    expect(res.body.user).toMatchObject({ home: 'agent', workspaces: ['agent'], username: 'hand.cashier' });
    const me = await request(app).get('/api/auth/me').set(auth(admin));
    expect(me.body).toMatchObject({ home: 'dashboard', globalScope: true });
  });
});

describe('hand-off between the apps', () => {
  it('signs the user in to the other app once, with a new session', async () => {
    const issued = await handoff(manager, 'agent');
    expect(issued.status).toBe(201);
    const used = await redeem(issued.body.code);
    expect(used.status).toBe(200);
    expect(used.body.token).not.toBe(manager);
    expect(used.body.user).toMatchObject({ username: 'hand.manager', home: 'dashboard' });
    expect((await request(app).get('/api/auth/me').set(auth(used.body.token))).status).toBe(200);
    // Single use.
    expect((await redeem(issued.body.code)).status).toBe(401);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM audit_logs WHERE action = 'auth.handoff_redeemed'");
    expect(rows[0].n).toBe(1);
  });

  it('refuses a target the user cannot use', async () => {
    const res = await handoff(cashier, 'dashboard');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('WORKSPACE_NOT_ALLOWED');
  });

  it('refuses expired codes and codes whose source session has ended', async () => {
    const expired = await handoff(admin, 'agent');
    await pool.query("UPDATE auth_handoffs SET expires_at = now() - interval '1 second' WHERE used_at IS NULL");
    expect((await redeem(expired.body.code)).status).toBe(401);

    const other = (await login(app, 'hand.cashier', USER_PASSWORD)).body.token as string;
    const issued = await handoff(other, 'agent');
    await request(app).post('/api/auth/logout').set(auth(other));
    expect((await redeem(issued.body.code)).status).toBe(401);
  });

  it('refuses unknown codes and users who must still change their password', async () => {
    expect((await redeem('x'.repeat(43))).status).toBe(401);
    await pool.query("UPDATE users SET must_change_password = TRUE WHERE username = 'admin'");
    const pending = (await login(app, 'admin', ADMIN_PASSWORD)).body.token as string;
    expect((await handoff(pending, 'agent')).status).toBe(403);
    await pool.query("UPDATE users SET must_change_password = FALSE WHERE username = 'admin'");
  });
});
