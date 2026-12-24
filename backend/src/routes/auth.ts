import { Router, type Request } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { requireAuth, requireAuthAllowingPasswordChange } from '../auth/middleware.js';
import { loadUserAuthority } from '../auth/context.js';
import { hashPassword, verifyPassword } from '../auth/passwords.js';
import { pool, withTransaction, type Queryable } from '../db/pool.js';
import { recordAudit } from '../db/audit.js';
import { AppError, badRequest, unauthorized } from '../errors.js';
import { newPassword } from '../lib/validation.js';
import { generateOpaqueToken, sha256Hex } from '../lib/crypto.js';
import { workspacesFor } from '../auth/workspaces.js';

export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_LOCK_MINUTES = 15;

// Used to keep response timing similar when the username does not exist.
const DUMMY_HASH = '$2a$12$CwTycUXWue0Thq9StjUM0uJ8.4mLk1JfNa3Hw9Gp0c7vYJb1sX2Ry';

const loginSchema = z.object({
  username: z.string().trim().min(1).max(100),
  password: z.string().min(1).max(200),
});

/** Hand-off codes live just long enough to open the other app. */
export const HANDOFF_TTL_SECONDS = 60;

export const authRouter = Router();

/** Creates a session for a user inside the caller's transaction and returns the raw token (shown once). */
async function issueSession(db: Queryable, userId: string, req: Request) {
  const token = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + config.SESSION_TTL_HOURS * 3600_000);
  await db.query(
    `INSERT INTO auth_sessions (user_id, token_hash, expires_at, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, sha256Hex(token), expiresAt, req.ip ?? null, req.get('user-agent') ?? null],
  );
  return { token, expiresAt };
}

/** The profile both apps use: who the user is, what they may do and which app is their home. */
async function profile(userId: string, mustChangePassword: boolean) {
  const [{ rows }, authority] = await Promise.all([
    pool.query<{ username: string; full_name: string; email: string | null }>(
      'SELECT username, full_name, email FROM users WHERE id = $1', [userId]),
    loadUserAuthority(pool, userId),
  ]);
  return {
    id: userId,
    username: rows[0]?.username,
    fullName: rows[0]?.full_name,
    email: rows[0]?.email ?? null,
    mustChangePassword,
    roles: authority.roles,
    permissions: [...authority.permissions],
    branchIds: [...authority.branchIds],
    globalScope: authority.globalScope,
    ...workspacesFor(authority),
  };
}

authRouter.post('/login', async (req, res) => {
  const { username, password } = loginSchema.parse(req.body);
  const ip = req.ip ?? null;

  const { rows } = await pool.query<{
    id: string; username: string; full_name: string; password_hash: string; active: boolean;
    failed_logins: number; locked_until: Date | null; must_change_password: boolean;
  }>(
    `SELECT id, username, full_name, password_hash, active, failed_logins, locked_until, must_change_password
       FROM users WHERE username = $1`,
    [username],
  );
  const user = rows[0];

  if (!user) {
    await verifyPassword(password, DUMMY_HASH);
    throw unauthorized('Invalid username or password');
  }
  if (!user.active) throw unauthorized('Invalid username or password');
  if (user.locked_until && user.locked_until > new Date()) {
    throw new AppError(423, 'ACCOUNT_LOCKED', 'Account is temporarily locked. Try again later.');
  }

  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) {
    await withTransaction(async (db) => {
      const failures = user.failed_logins + 1;
      const lock = failures >= LOGIN_MAX_FAILURES;
      await db.query(
        `UPDATE users SET failed_logins = $2,
           locked_until = CASE WHEN $3 THEN now() + make_interval(mins => $4) ELSE NULL END
         WHERE id = $1`,
        [user.id, lock ? 0 : failures, lock, LOGIN_LOCK_MINUTES],
      );
      await recordAudit(db, { actorId: user.id, action: 'auth.login_failed', entityType: 'user', entityId: user.id, ipAddress: ip });
    });
    throw unauthorized('Invalid username or password');
  }

  const session = await withTransaction(async (db) => {
    await db.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [user.id]);
    const issued = await issueSession(db, user.id, req);
    await recordAudit(db, { actorId: user.id, action: 'auth.login', entityType: 'user', entityId: user.id, ipAddress: ip });
    return issued;
  });

  res.json({ ...session, user: await profile(user.id, user.must_change_password) });
});

authRouter.post('/logout', requireAuthAllowingPasswordChange, async (req, res) => {
  await withTransaction(async (db) => {
    await db.query('UPDATE auth_sessions SET revoked_at = now() WHERE id = $1', [req.auth!.sessionId]);
    await recordAudit(db, { actorId: req.auth!.userId, action: 'auth.logout', entityType: 'session', entityId: req.auth!.sessionId, ipAddress: req.ip ?? null });
  });
  res.status(204).end();
});

authRouter.get('/me', requireAuthAllowingPasswordChange, async (req, res) => {
  res.json(await profile(req.auth!.userId, req.auth!.mustChangePassword));
});

const handoffSchema = z.object({ target: z.enum(['agent', 'dashboard']) });

/**
 * Issues a single-use code that signs the caller in to the other Gamchy app (one sign-in page for everyone).
 * Only for a target the user may use, and never while a password change is pending.
 */
authRouter.post('/handoff', requireAuth, async (req, res) => {
  const { target } = handoffSchema.parse(req.body);
  const a = req.auth!;
  if (!workspacesFor(a).workspaces.includes(target)) {
    throw new AppError(403, 'WORKSPACE_NOT_ALLOWED', `Your account does not use the ${target === 'agent' ? 'agent app' : 'dashboard'}`);
  }
  const code = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + HANDOFF_TTL_SECONDS * 1000);
  await withTransaction(async (db) => {
    await db.query(
      `INSERT INTO auth_handoffs (user_id, source_session_id, code_hash, target, expires_at) VALUES ($1, $2, $3, $4, $5)`,
      [a.userId, a.sessionId, sha256Hex(code), target, expiresAt]);
    await recordAudit(db, { actorId: a.userId, action: 'auth.handoff_issued', entityType: 'session', entityId: a.sessionId, ipAddress: req.ip ?? null, after: { target } });
  });
  res.status(201).json({ code, target, expiresAt });
});

const redeemSchema = z.object({ code: z.string().min(20).max(200) });

/**
 * Exchanges a hand-off code for a new session. The code works once, within HANDOFF_TTL_SECONDS, and only while
 * the session that issued it is still valid and the user is still active.
 */
authRouter.post('/handoff/redeem', async (req, res) => {
  const { code } = redeemSchema.parse(req.body);
  const result = await withTransaction(async (db) => {
    const { rows } = await db.query<{ user_id: string; target: string; must_change_password: boolean }>(
      `UPDATE auth_handoffs h SET used_at = now()
         FROM auth_sessions s, users u
        WHERE h.code_hash = $1 AND h.used_at IS NULL AND h.expires_at > now()
          AND s.id = h.source_session_id AND s.revoked_at IS NULL AND s.expires_at > now()
          AND u.id = h.user_id AND u.active
       RETURNING h.user_id, h.target, u.must_change_password`,
      [sha256Hex(code)]);
    const h = rows[0];
    if (!h) return null;
    const issued = await issueSession(db, h.user_id, req);
    await recordAudit(db, { actorId: h.user_id, action: 'auth.handoff_redeemed', entityType: 'user', entityId: h.user_id, ipAddress: req.ip ?? null, after: { target: h.target } });
    return { ...issued, userId: h.user_id, mustChangePassword: h.must_change_password };
  });
  if (!result) throw unauthorized('This sign-in link has expired or was already used. Please sign in again.');
  res.json({ token: result.token, expiresAt: result.expiresAt, user: await profile(result.userId, result.mustChangePassword) });
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword,
});

/**
 * Changes the caller's password. Clears must_change_password and revokes every OTHER session,
 * so a leaked temporary password stops working everywhere except the current device.
 */
authRouter.post('/change-password', requireAuthAllowingPasswordChange, async (req, res) => {
  const body = changePasswordSchema.parse(req.body);
  const a = req.auth!;
  const { rows } = await pool.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [a.userId]);
  if (!rows[0] || !(await verifyPassword(body.currentPassword, rows[0].password_hash))) {
    throw unauthorized('Current password is incorrect');
  }
  if (body.currentPassword === body.newPassword) {
    throw badRequest('New password must be different from the current password');
  }
  const hash = await hashPassword(body.newPassword);
  await withTransaction(async (db) => {
    await db.query(
      `UPDATE users SET password_hash = $2, must_change_password = FALSE, password_changed_at = now(), updated_at = now()
        WHERE id = $1`, [a.userId, hash]);
    await db.query(
      'UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL',
      [a.userId, a.sessionId]);
    await recordAudit(db, { actorId: a.userId, action: 'auth.password_changed', entityType: 'user', entityId: a.userId, ipAddress: req.ip ?? null });
  });
  res.status(204).end();
});

