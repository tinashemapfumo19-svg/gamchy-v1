import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { ADMIN_PASSWORD, USER_PASSWORD, adminToken, auth, branchId, closePool, login, resetDatabase, staffToken } from './helpers.js';

const app = createApp();

beforeAll(resetDatabase);
afterAll(closePool);

describe('first-login password change', () => {
  it('blocks every route except me/logout/change-password until the password is changed', async () => {
    const { body } = await login(app, 'admin', ADMIN_PASSWORD);
    expect(body.user.mustChangePassword).toBe(true);

    const blocked = await request(app).get('/api/users').set(auth(body.token));
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');

    const me = await request(app).get('/api/auth/me').set(auth(body.token));
    expect(me.status).toBe(200);
    expect(me.body.mustChangePassword).toBe(true);
  });

  it('rejects a wrong current password and a weak new password', async () => {
    const { body } = await login(app, 'admin', ADMIN_PASSWORD);
    const wrong = await request(app).post('/api/auth/change-password').set(auth(body.token))
      .send({ currentPassword: 'not-it-at-all', newPassword: 'Brand-New-Passw0rd' });
    expect(wrong.status).toBe(401);
    const weak = await request(app).post('/api/auth/change-password').set(auth(body.token))
      .send({ currentPassword: ADMIN_PASSWORD, newPassword: 'short' });
    expect(weak.status).toBe(400);
  });

  it('changes the password, unblocks the account and revokes other sessions', async () => {
    const other = await login(app, 'admin', ADMIN_PASSWORD);
    const current = await login(app, 'admin', ADMIN_PASSWORD);
    const changed = await request(app).post('/api/auth/change-password').set(auth(current.body.token))
      .send({ currentPassword: ADMIN_PASSWORD, newPassword: 'Brand-New-Passw0rd' });
    expect(changed.status).toBe(204);

    expect((await request(app).get('/api/users').set(auth(current.body.token))).status).toBe(200);
    expect((await request(app).get('/api/auth/me').set(auth(other.body.token))).status).toBe(401);
    expect((await login(app, 'admin', ADMIN_PASSWORD)).status).toBe(401);
    expect((await login(app, 'admin', 'Brand-New-Passw0rd')).status).toBe(200);

    const { rows } = await pool.query("SELECT 1 FROM audit_logs WHERE action = 'auth.password_changed'");
    expect(rows.length).toBe(1);
  });
});

describe('user management', () => {
  let admin: string;
  beforeAll(async () => {
    await resetDatabase();
    admin = await adminToken(app);
  });

  it('creates a user who must change their password on first login', async () => {
    const res = await request(app).post('/api/users').set(auth(admin)).send({
      username: 'cashier1', fullName: 'Cashier One', temporaryPassword: USER_PASSWORD,
      roles: ['CASHIER'], branchIds: [await branchId('HRE-001')],
    });
    expect(res.status).toBe(201);
    expect(res.body.mustChangePassword).toBe(true);
    expect(res.body.roles).toEqual(['CASHIER']);
    const first = await login(app, 'cashier1', USER_PASSWORD);
    expect(first.body.user.mustChangePassword).toBe(true);
  });

  it('rejects duplicate usernames and unknown roles', async () => {
    const dup = await request(app).post('/api/users').set(auth(admin))
      .send({ username: 'cashier1', fullName: 'X', temporaryPassword: USER_PASSWORD });
    expect(dup.status).toBe(409);
    const badRole = await request(app).post('/api/users').set(auth(admin))
      .send({ username: 'other', fullName: 'X', temporaryPassword: USER_PASSWORD, roles: ['SUPERUSER'] });
    expect(badRole.status).toBe(400);
  });

  it('updates profile, roles and branches with an audit row for each change', async () => {
    const list = await request(app).get('/api/users').set(auth(admin));
    const user = list.body.users.find((u: { username: string }) => u.username === 'cashier1');

    const patched = await request(app).patch(`/api/users/${user.id}`).set(auth(admin)).send({ fullName: 'Cashier Uno' });
    expect(patched.body.fullName).toBe('Cashier Uno');

    const roles = await request(app).post(`/api/users/${user.id}/roles`).set(auth(admin)).send({ roles: ['CASHIER', 'PAYOUT_OFFICER'] });
    expect(roles.body.roles).toEqual(['CASHIER', 'PAYOUT_OFFICER']);

    const lsk = await branchId('LSK-001');
    const branches = await request(app).post(`/api/users/${user.id}/branches`).set(auth(admin)).send({ branchIds: [lsk] });
    expect(branches.body.branchIds).toEqual([lsk]);

    const { rows } = await pool.query<{ action: string }>('SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY seq', [user.id]);
    expect(rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(['user.created', 'user.updated', 'user.roles_changed', 'user.branches_changed']));
  });

  it('deactivation revokes sessions immediately and blocks login', async () => {
    const { token, userId } = await staffToken(app, admin, 'payout1', ['PAYOUT_OFFICER'], ['LSK-001']);
    expect((await request(app).get('/api/auth/me').set(auth(token))).status).toBe(200);

    const res = await request(app).post(`/api/users/${userId}/deactivate`).set(auth(admin)).send({ reason: 'Left the company' });
    expect(res.status).toBe(200);
    expect(res.body.active).toBe(false);
    expect((await request(app).get('/api/auth/me').set(auth(token))).status).toBe(401);
    expect((await login(app, 'payout1', USER_PASSWORD)).status).toBe(401);
  });

  it('revoke-sessions logs the user out everywhere', async () => {
    const { token, userId } = await staffToken(app, admin, 'cashier2', ['CASHIER'], ['HRE-001']);
    const res = await request(app).post(`/api/users/${userId}/revoke-sessions`).set(auth(admin));
    expect(res.status).toBe(200);
    expect(res.body.revoked).toBe(1);
    expect((await request(app).get('/api/auth/me').set(auth(token))).status).toBe(401);
  });

  it('refuses user management without users.manage', async () => {
    const { token } = await staffToken(app, admin, 'cashier3', ['CASHIER'], ['HRE-001']);
    const res = await request(app).post('/api/users').set(auth(token))
      .send({ username: 'sneaky', fullName: 'X', temporaryPassword: USER_PASSWORD });
    expect(res.status).toBe(403);
  });

  it('prevents an administrator from deactivating themselves', async () => {
    const me = await request(app).get('/api/auth/me').set(auth(admin));
    const res = await request(app).post(`/api/users/${me.body.id}/deactivate`).set(auth(admin)).send({ reason: 'oops' });
    expect(res.status).toBe(403);
  });
});

describe('branch scoping', () => {
  let manager: string;
  beforeAll(async () => {
    await resetDatabase();
    const admin = await adminToken(app);
    ({ token: manager } = await staffToken(app, admin, 'mgr-hre', ['BRANCH_MANAGER'], ['HRE-001']));
  });

  it('allows a user to read their own branch', async () => {
    const res = await request(app).get(`/api/branches/${await branchId('HRE-001')}`).set(auth(manager));
    expect(res.status).toBe(200);
    expect(res.body.code).toBe('HRE-001');
  });

  it('returns 403 for a branch the user is not assigned to', async () => {
    const res = await request(app).get(`/api/branches/${await branchId('LSK-001')}`).set(auth(manager));
    expect(res.status).toBe(403);
  });

  it('lists only in-scope branches with mine=true', async () => {
    const res = await request(app).get('/api/branches?mine=true').set(auth(manager));
    expect(res.body.branches.map((b: { code: string }) => b.code)).toEqual(['HRE-001']);
  });
});
