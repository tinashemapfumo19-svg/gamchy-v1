import { Router } from 'express';
import { z } from 'zod';
import { assertBranchAccess, requireAuth, requirePermission } from '../auth/middleware.js';
import { canAccessBranch } from '../auth/context.js';
import { pool } from '../db/pool.js';
import { notFound } from '../errors.js';
import { uuid } from '../lib/validation.js';

export interface BranchRow {
  id: string;
  code: string;
  name: string;
  country_id: string;
  country_code: string;
  currency_code: string;
  timezone: string;
  address: string | null;
  contact_phone: string | null;
  operating_hours: unknown;
  active: boolean;
}

export const BRANCH_SELECT = `
  SELECT b.id, b.code, b.name, b.country_id, c.code AS country_code, b.currency_code, b.timezone,
         b.address, b.contact_phone, b.operating_hours, b.active
    FROM branches b JOIN countries c ON c.id = b.country_id`;

export function presentBranch(b: BranchRow) {
  return {
    id: b.id,
    code: b.code,
    name: b.name,
    countryId: b.country_id,
    countryCode: b.country_code.trim(),
    currency: b.currency_code.trim(),
    timezone: b.timezone,
    address: b.address,
    contactPhone: b.contact_phone,
    operatingHours: b.operating_hours,
    active: b.active,
  };
}

export const branchesRouter = Router();
branchesRouter.use(requireAuth);

/**
 * Branch directory. Every signed-in user may list active branches as transfer destinations
 * (a cashier must be able to choose the receiving branch); `mine=true` limits to branches in scope.
 */
branchesRouter.get('/', async (req, res) => {
  const mine = req.query.mine === 'true';
  const { rows } = await pool.query<BranchRow>(`${BRANCH_SELECT} ORDER BY b.code`);
  const a = req.auth!;
  const visible = rows.filter((b) => (mine ? canAccessBranch(a, b.id) : b.active || canAccessBranch(a, b.id)));
  res.json({ branches: visible.map((b) => ({ ...presentBranch(b), inScope: canAccessBranch(a, b.id) })) });
});

/** Branch detail: requires branches.read and branch scope. */
branchesRouter.get('/:id', requirePermission('branches.read'), async (req, res) => {
  const { id } = z.object({ id: uuid }).parse(req.params);
  assertBranchAccess(req, id);
  const { rows } = await pool.query<BranchRow>(`${BRANCH_SELECT} WHERE b.id = $1`, [id]);
  if (!rows[0]) throw notFound('Branch');
  res.json(presentBranch(rows[0]));
});
