import type { Queryable } from '../db/pool.js';

export interface AuthContext {
  userId: string;
  username: string;
  sessionId: string;
  roles: string[];
  permissions: Set<string>;
  branchIds: Set<string>;
  /** True when the user holds branches.all: may act on any branch. */
  globalScope: boolean;
  /** Set on first login and after an administrator reset; blocks everything except password change. */
  mustChangePassword: boolean;
}

/** Loads roles, permissions and branch assignments for a user. Single source of truth for authorisation. */
export async function loadUserAuthority(db: Queryable, userId: string) {
  const [roles, perms, branches] = await Promise.all([
    db.query<{ key: string }>(
      `SELECT r.key FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1`, [userId]),
    db.query<{ key: string }>(
      `SELECT DISTINCT p.key FROM user_roles ur
         JOIN role_permissions rp ON rp.role_id = ur.role_id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE ur.user_id = $1`, [userId]),
    db.query<{ branch_id: string }>(`SELECT branch_id FROM user_branches WHERE user_id = $1`, [userId]),
  ]);
  const permissions = new Set(perms.rows.map((r) => r.key));
  return {
    roles: roles.rows.map((r) => r.key),
    permissions,
    branchIds: new Set(branches.rows.map((r) => r.branch_id)),
    globalScope: permissions.has('branches.all'),
  };
}

/** Branch-level access rule: global scope, or the branch is explicitly assigned to the user. */
export function canAccessBranch(ctx: Pick<AuthContext, 'branchIds' | 'globalScope'>, branchId: string): boolean {
  return ctx.globalScope || ctx.branchIds.has(branchId);
}
