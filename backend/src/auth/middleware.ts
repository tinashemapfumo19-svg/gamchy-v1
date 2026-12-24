import type { NextFunction, Request, Response } from 'express';
import { pool } from '../db/pool.js';
import { AppError, forbidden, unauthorized } from '../errors.js';
import { sha256Hex } from '../lib/crypto.js';
import { type AuthContext, canAccessBranch, loadUserAuthority } from './context.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

/** Resolves a raw bearer token to an auth context, or null if the session is invalid. Shared with WebSocket auth. */
export async function authenticateToken(token: string): Promise<AuthContext | null> {
  const { rows } = await pool.query<{
    session_id: string; user_id: string; username: string; active: boolean; must_change_password: boolean;
  }>(
    `SELECT s.id AS session_id, u.id AS user_id, u.username, u.active, u.must_change_password
       FROM auth_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [sha256Hex(token)],
  );
  const session = rows[0];
  if (!session || !session.active) return null;
  await pool.query('UPDATE auth_sessions SET last_seen_at = now() WHERE id = $1', [session.session_id]);
  const authority = await loadUserAuthority(pool, session.user_id);
  return {
    userId: session.user_id,
    username: session.username,
    sessionId: session.session_id,
    mustChangePassword: session.must_change_password,
    ...authority,
  };
}

async function resolve(req: Request, allowPendingPasswordChange: boolean) {
  const header = req.headers.authorization ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) throw unauthorized();
  const ctx = await authenticateToken(match[1]);
  if (!ctx) throw unauthorized('Session is invalid or has expired');
  if (ctx.mustChangePassword && !allowPendingPasswordChange) {
    throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'You must change your password before continuing');
  }
  req.auth = ctx;
}

/**
 * Resolves the bearer token to an active, unexpired, unrevoked session and an active user.
 * Users who must change their password are refused (403 PASSWORD_CHANGE_REQUIRED).
 */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    await resolve(req, false);
    next();
  } catch (err) {
    next(err);
  }
}

/** Like requireAuth, but lets through users who still have to change their password (me, logout, change-password). */
export async function requireAuthAllowingPasswordChange(req: Request, _res: Response, next: NextFunction) {
  try {
    await resolve(req, true);
    next();
  } catch (err) {
    next(err);
  }
}

/** Throws 403 unless the user may act on the branch (global scope or an explicit assignment). */
export function assertBranchAccess(req: Request, branchId: string, message = 'You do not have access to this branch') {
  if (!req.auth || !canAccessBranch(req.auth, branchId)) throw forbidden(message);
}

/** Throws 403 unless the user may act on at least one of the branches. */
export function assertAnyBranchAccess(req: Request, branchIds: string[], message = 'You do not have access to this record') {
  if (!req.auth || !branchIds.some((b) => canAccessBranch(req.auth!, b))) throw forbidden(message);
}

/** Requires a permission key. Use after requireAuth. */
export function requirePermission(...keys: string[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) return next(unauthorized());
    const missing = keys.find((k) => !req.auth!.permissions.has(k));
    if (missing) return next(forbidden(`Missing permission: ${missing}`));
    next();
  };
}

