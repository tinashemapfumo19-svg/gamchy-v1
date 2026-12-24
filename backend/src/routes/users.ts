import { Router, type Request } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../auth/middleware.js';
import { hashPassword } from '../auth/passwords.js';
import { pool, withTransaction, type Queryable } from '../db/pool.js';
import { recordAudit } from '../db/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { newPassword, uuid } from '../lib/validation.js';

export const usersRouter = Router();
usersRouter.use(requireAuth);

interface UserRow {
  id: string;
  username: string;
  email: string | null;
  full_name: string;
  active: boolean;
  must_change_password: boolean;
  locked_until: Date | null;
  created_at: Date;
  roles: string[];
  branch_ids: string[];
}

const USER_SELECT = `
  SELECT u.id, u.username, u.email, u.full_name, u.active, u.must_change_password, u.locked_until, u.created_at,
         COALESCE((SELECT array_agg(r.key ORDER BY r.key) FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                    WHERE ur.user_id = u.id), '{}') AS roles,
         COALESCE((SELECT array_agg(ub.branch_id ORDER BY ub.branch_id) FROM user_branches ub
                    WHERE ub.user_id = u.id), '{}') AS branch_ids
    FROM users u`;

function present(u: UserRow) {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    fullName: u.full_name,
    active: u.active,
    mustChangePassword: u.must_change_password,
    lockedUntil: u.locked_until,
    createdAt: u.created_at,
    roles: u.roles,
    branchIds: u.branch_ids,
  };
}

async function loadUser(db: Queryable, id: string): Promise<UserRow> {
  const { rows } = await db.query<UserRow>(`${USER_SELECT} WHERE u.id = $1`, [id]);
  if (!rows[0]) throw notFound('User');
  return rows[0];
}

/** Non-global users (e.g. branch managers) only see users who share one of their branches. */
function canSeeUser(req: Request, u: UserRow) {
  const a = req.auth!;
  return a.globalScope || u.id === a.userId || u.branch_ids.some((b) => a.branchIds.has(b));
}

async function resolveRoleIds(db: Queryable, keys: string[]): Promise<string[]> {
  const { rows } = await db.query<{ id: string; key: string }>('SELECT id, key FROM roles WHERE key = ANY($1::text[])', [keys]);
  const missing = keys.filter((k) => !rows.some((r) => r.key === k));
  if (missing.length) throw badRequest(`Unknown role(s): ${missing.join(', ')}`);
  return rows.map((r) => r.id);
}

async function assertBranchesExist(db: Queryable, ids: string[]) {
  if (!ids.length) return;
  const { rows } = await db.query<{ id: string }>('SELECT id FROM branches WHERE id = ANY($1::uuid[])', [ids]);
  const missing = ids.filter((id) => !rows.some((r) => r.id === id));
  if (missing.length) throw badRequest(`Unknown branch(es): ${missing.join(', ')}`);
}

const idParam = z.object({ id: uuid });

usersRouter.get('/', requirePermission('users.read'), async (req, res) => {
  const { rows } = await pool.query<UserRow>(`${USER_SELECT} ORDER BY u.username`);
  res.json({ users: rows.filter((u) => canSeeUser(req, u)).map(present) });
});

usersRouter.get('/:id', requirePermission('users.read'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const user = await loadUser(pool, id);
  if (!canSeeUser(req, user)) throw notFound('User');
  res.json(present(user));
});

const createSchema = z.object({
  username: z.string().trim().min(3).max(100).regex(/^[a-zA-Z0-9._-]+$/, 'Letters, digits, dot, dash and underscore only'),
  fullName: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(200).optional(),
  temporaryPassword: newPassword,
  roles: z.array(z.string().trim().min(1)).default([]),
  branchIds: z.array(uuid).default([]),
});

usersRouter.post('/', requirePermission('users.manage'), async (req, res) => {
  const body = createSchema.parse(req.body);
  const hash = await hashPassword(body.temporaryPassword);
  const user = await withTransaction(async (db) => {
    const roleIds = await resolveRoleIds(db, body.roles);
    await assertBranchesExist(db, body.branchIds);
    const dup = await db.query('SELECT 1 FROM users WHERE username = $1 OR ($2::text IS NOT NULL AND email = $2)', [body.username, body.email ?? null]);
    if (dup.rowCount) throw conflict('Username or email is already in use');
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO users (username, full_name, email, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, TRUE) RETURNING id`,
      [body.username, body.fullName, body.email ?? null, hash],
    );
    const id = rows[0].id;
    for (const roleId of roleIds) await db.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', [id, roleId]);
    for (const b of body.branchIds) await db.query('INSERT INTO user_branches (user_id, branch_id) VALUES ($1, $2)', [id, b]);
    const created = await loadUser(db, id);
    await recordAudit(db, { actorId: req.auth!.userId, action: 'user.created', entityType: 'user', entityId: id, after: present(created), ipAddress: req.ip ?? null });
    return created;
  });
  res.status(201).json(present(user));
});

const patchSchema = z.object({
  fullName: z.string().trim().min(1).max(200).optional(),
  email: z.string().trim().email().max(200).nullable().optional(),
}).refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

usersRouter.patch('/:id', requirePermission('users.manage'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = patchSchema.parse(req.body);
  const user = await withTransaction(async (db) => {
    const before = await loadUser(db, id);
    if (body.email) {
      const dup = await db.query('SELECT 1 FROM users WHERE email = $1 AND id <> $2', [body.email, id]);
      if (dup.rowCount) throw conflict('Email is already in use');
    }
    await db.query(
      `UPDATE users SET full_name = COALESCE($2, full_name),
                        email = CASE WHEN $3 THEN $4 ELSE email END,
                        updated_at = now()
        WHERE id = $1`,
      [id, body.fullName ?? null, body.email !== undefined, body.email ?? null],
    );
    const after = await loadUser(db, id);
    await recordAudit(db, { actorId: req.auth!.userId, action: 'user.updated', entityType: 'user', entityId: id, before: present(before), after: present(after), ipAddress: req.ip ?? null });
    return after;
  });
  res.json(present(user));
});

const rolesSchema = z.object({ roles: z.array(z.string().trim().min(1)) });

/** Replaces the user's role set. */
usersRouter.post('/:id/roles', requirePermission('users.manage'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = rolesSchema.parse(req.body);
  if (id === req.auth!.userId && !body.roles.includes('ADMINISTRATOR') && req.auth!.roles.includes('ADMINISTRATOR')) {
    throw forbidden('You cannot remove your own administrator role');
  }
  const user = await withTransaction(async (db) => {
    const before = await loadUser(db, id);
    const roleIds = await resolveRoleIds(db, body.roles);
    await db.query('DELETE FROM user_roles WHERE user_id = $1', [id]);
    for (const roleId of roleIds) await db.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', [id, roleId]);
    const after = await loadUser(db, id);
    await recordAudit(db, { actorId: req.auth!.userId, action: 'user.roles_changed', entityType: 'user', entityId: id, before: { roles: before.roles }, after: { roles: after.roles }, ipAddress: req.ip ?? null });
    return after;
  });
  res.json(present(user));
});

const branchesSchema = z.object({ branchIds: z.array(uuid) });

/** Replaces the user's branch assignments. */
usersRouter.post('/:id/branches', requirePermission('users.manage'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = branchesSchema.parse(req.body);
  const user = await withTransaction(async (db) => {
    const before = await loadUser(db, id);
    await assertBranchesExist(db, body.branchIds);
    await db.query('DELETE FROM user_branches WHERE user_id = $1', [id]);
    for (const b of new Set(body.branchIds)) await db.query('INSERT INTO user_branches (user_id, branch_id) VALUES ($1, $2)', [id, b]);
    const after = await loadUser(db, id);
    await recordAudit(db, { actorId: req.auth!.userId, action: 'user.branches_changed', entityType: 'user', entityId: id, before: { branchIds: before.branch_ids }, after: { branchIds: after.branch_ids }, ipAddress: req.ip ?? null });
    return after;
  });
  res.json(present(user));
});

const reasonSchema = z.object({ reason: z.string().trim().min(3).max(500) });

/** Deactivates the account and revokes all of its sessions immediately. */
usersRouter.post('/:id/deactivate', requirePermission('users.manage'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { reason } = reasonSchema.parse(req.body);
  if (id === req.auth!.userId) throw forbidden('You cannot deactivate your own account');
  const user = await withTransaction(async (db) => {
    const before = await loadUser(db, id);
    await db.query('UPDATE users SET active = FALSE, updated_at = now() WHERE id = $1', [id]);
    await db.query('UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
    const after = await loadUser(db, id);
    await recordAudit(db, { actorId: req.auth!.userId, action: 'user.deactivated', entityType: 'user', entityId: id, before: { active: before.active }, after: { active: false }, reason, ipAddress: req.ip ?? null });
    return after;
  });
  res.json(present(user));
});

usersRouter.post('/:id/activate', requirePermission('users.manage'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { reason } = reasonSchema.parse(req.body);
  const user = await withTransaction(async (db) => {
    await loadUser(db, id);
    await db.query('UPDATE users SET active = TRUE, failed_logins = 0, locked_until = NULL, updated_at = now() WHERE id = $1', [id]);
    const after = await loadUser(db, id);
    await recordAudit(db, { actorId: req.auth!.userId, action: 'user.activated', entityType: 'user', entityId: id, after: { active: true }, reason, ipAddress: req.ip ?? null });
    return after;
  });
  res.json(present(user));
});

/** Sets a new temporary password, forces a change on next login and revokes sessions. */
usersRouter.post('/:id/reset-password', requirePermission('users.manage'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = z.object({ temporaryPassword: newPassword, reason: z.string().trim().min(3).max(500) }).parse(req.body);
  const hash = await hashPassword(body.temporaryPassword);
  await withTransaction(async (db) => {
    await loadUser(db, id);
    await db.query(
      `UPDATE users SET password_hash = $2, must_change_password = TRUE, failed_logins = 0, locked_until = NULL, updated_at = now()
        WHERE id = $1`, [id, hash]);
    await db.query('UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
    await recordAudit(db, { actorId: req.auth!.userId, action: 'user.password_reset', entityType: 'user', entityId: id, reason: body.reason, ipAddress: req.ip ?? null });
  });
  res.status(204).end();
});

/** Revokes every active session of the user. Branch managers may do this for users in their branches. */
usersRouter.post('/:id/revoke-sessions', async (req, res) => {
  const { id } = idParam.parse(req.params);
  const a = req.auth!;
  if (!a.permissions.has('users.manage') && !a.permissions.has('sessions.revoke')) {
    throw forbidden('Missing permission: sessions.revoke');
  }
  const revoked = await withTransaction(async (db) => {
    const user = await loadUser(db, id);
    if (!a.permissions.has('users.manage') && !canSeeUser(req, user)) throw notFound('User');
    const r = await db.query('UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
    await recordAudit(db, { actorId: a.userId, action: 'user.sessions_revoked', entityType: 'user', entityId: id, after: { revoked: r.rowCount }, ipAddress: req.ip ?? null });
    return r.rowCount ?? 0;
  });
  res.json({ revoked });
});

/** Role catalogue, for user-management screens. */
export const rolesRouter = Router();
rolesRouter.use(requireAuth);
rolesRouter.get('/', requirePermission('users.read'), async (_req, res) => {
  const { rows } = await pool.query<{ key: string; name: string; description: string | null; permissions: string[] }>(
    `SELECT r.key, r.name, r.description,
            COALESCE(array_agg(p.key ORDER BY p.key) FILTER (WHERE p.key IS NOT NULL), '{}') AS permissions
       FROM roles r LEFT JOIN role_permissions rp ON rp.role_id = r.id LEFT JOIN permissions p ON p.id = rp.permission_id
      GROUP BY r.id ORDER BY r.key`);
  res.json({ roles: rows });
});
