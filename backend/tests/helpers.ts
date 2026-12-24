import request from 'supertest';
import type { Express } from 'express';
import { pool } from '../src/db/pool.js';
import { seed } from '../src/seed.js';

export const ADMIN_PASSWORD = 'TestAdmin-Passw0rd!';
export const USER_PASSWORD = 'Staff-Passw0rd-123';

/** Drops and recreates the schema, then migrates and seeds. Used before each integration suite. */
export async function resetDatabase() {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await seed({ adminPassword: ADMIN_PASSWORD, log: () => undefined });
}

export async function closePool() {
  await pool.end();
}

export async function branchId(code: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM branches WHERE code = $1', [code]);
  if (!rows[0]) throw new Error(`no branch ${code}`);
  return rows[0].id;
}

export async function login(app: Express, username: string, password: string) {
  return request(app).post('/api/auth/login').send({ username, password });
}

/** Admin token with the first-login password change already satisfied. */
export async function adminToken(app: Express): Promise<string> {
  await pool.query("UPDATE users SET must_change_password = FALSE WHERE username = 'admin'");
  const res = await login(app, 'admin', ADMIN_PASSWORD);
  if (res.status !== 200) throw new Error(`admin login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.token as string;
}

/** Creates a staff user through the API and returns a ready-to-use token for them. */
export async function staffToken(
  app: Express, admin: string, username: string, roles: string[], branchCodes: string[],
): Promise<{ token: string; userId: string }> {
  const branchIds = await Promise.all(branchCodes.map(branchId));
  const created = await request(app).post('/api/users').set(auth(admin))
    .send({ username, fullName: username, temporaryPassword: USER_PASSWORD, roles, branchIds });
  if (created.status !== 201) throw new Error(`create user failed: ${created.status} ${JSON.stringify(created.body)}`);
  await pool.query('UPDATE users SET must_change_password = FALSE WHERE id = $1', [created.body.id]);
  const res = await login(app, username, USER_PASSWORD);
  if (res.status !== 200) throw new Error(`staff login failed: ${res.status}`);
  return { token: res.body.token as string, userId: created.body.id as string };
}

export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
