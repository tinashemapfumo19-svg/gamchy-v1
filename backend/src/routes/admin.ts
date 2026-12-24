import { Router, type Request } from 'express';
import { z } from 'zod';
import type pg from 'pg';
import { requireAuth, requirePermission } from '../auth/middleware.js';
import { pool, withTransaction, type Queryable } from '../db/pool.js';
import { recordConfigChange } from '../config/versioning.js';
import { getTransferCurrency } from '../config/settings.js';
import { type FeeRuleRow, toFeeRule } from '../config/fees.js';
import { type LimitRow, presentLimit } from '../config/limits.js';
import { BRANCH_SELECT, type BranchRow, presentBranch } from './branches.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { amountString, countryCode, currencyCode, isoDate, rateString, reason, uuid } from '../lib/validation.js';
import { money } from '../lib/money.js';

export const adminRouter = Router();
adminRouter.use(requireAuth);

const read = requirePermission('config.read');
const manage = requirePermission('config.manage');
const idParam = z.object({ id: uuid });
const actor = (req: Request) => ({ actorId: req.auth!.userId, ipAddress: req.ip ?? null });

/**
 * Versioning rule shared by fees, rates and limits: an existing row is never edited in place.
 * It is closed at `from` (or, if it had not started yet, deactivated) and a new row is inserted.
 */
async function closeVersionedRow(db: Queryable, table: 'fee_rules' | 'transaction_limits', id: string, from: Date) {
  await db.query(
    `UPDATE ${table}
        SET effective_to = CASE WHEN effective_from < $2 THEN $2 ELSE effective_to END,
            active       = CASE WHEN effective_from < $2 THEN active ELSE FALSE END
      WHERE id = $1`, [id, from]);
}

async function lockOpenRow<T extends pg.QueryResultRow>(db: Queryable, table: string, id: string, what: string): Promise<T> {
  const { rows } = await db.query<T>(`SELECT * FROM ${table} WHERE id = $1 FOR UPDATE`, [id]);
  const row = rows[0] as (T & { active: boolean; effective_to: Date | null }) | undefined;
  if (!row) throw notFound(what);
  if (!row.active || (row.effective_to && row.effective_to <= new Date())) {
    throw conflict(`${what} is no longer in effect and cannot be changed; create a new one instead`);
  }
  return row;
}

// ───────────── Fee rules ─────────────

const presentFee = (r: FeeRuleRow) => ({ ...toFeeRule(r), createdById: r.created_by_id, createdAt: r.created_at });

const feeFields = {
  name: z.string().trim().min(1).max(200),
  routeId: uuid.nullable().optional(),
  sendingCountryId: uuid.nullable().optional(),
  receivingCountryId: uuid.nullable().optional(),
  sendCurrency: currencyCode.nullable().optional(),
  customerCategory: z.string().trim().min(1).max(50).nullable().optional(),
  minAmount: amountString.nullable().optional(),
  maxAmount: amountString.nullable().optional(),
  percentage: rateString.nullable().optional(),
  fixedFee: amountString.nullable().optional(),
  minCommission: amountString.nullable().optional(),
  maxCommission: amountString.nullable().optional(),
  priority: z.number().int().min(0).max(10_000).optional(),
};

type FeeInput = {
  name: string; routeId: string | null; sendingCountryId: string | null; receivingCountryId: string | null;
  sendCurrency: string | null; customerCategory: string | null; minAmount: string | null; maxAmount: string | null;
  percentage: string | null; fixedFee: string | null; minCommission: string | null; maxCommission: string | null;
  priority: number;
};

function validateFee(f: FeeInput) {
  if (f.percentage === null && f.fixedFee === null) throw badRequest('A fee rule needs a percentage, a fixed fee, or both');
  if (f.percentage !== null && !money(f.percentage).lessThan(1)) throw badRequest('percentage is a fraction: 0.03 means 3%');
  if (f.minAmount && f.maxAmount && money(f.minAmount).greaterThan(f.maxAmount)) throw badRequest('minAmount cannot exceed maxAmount');
  if (f.minCommission && f.maxCommission && money(f.minCommission).greaterThan(f.maxCommission)) {
    throw badRequest('minCommission cannot exceed maxCommission');
  }
}

async function insertFee(db: Queryable, f: FeeInput, from: Date, userId: string): Promise<FeeRuleRow> {
  const { rows } = await db.query<FeeRuleRow>(
    `INSERT INTO fee_rules (name, route_id, sending_country_id, receiving_country_id, send_currency, customer_category,
                            min_amount, max_amount, percentage, fixed_fee, min_commission, max_commission,
                            priority, effective_from, active, created_by_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,TRUE,$15) RETURNING *`,
    [f.name, f.routeId, f.sendingCountryId, f.receivingCountryId, f.sendCurrency, f.customerCategory,
      f.minAmount, f.maxAmount, f.percentage, f.fixedFee, f.minCommission, f.maxCommission, f.priority, from, userId]);
  return rows[0];
}

adminRouter.get('/fees', read, async (req, res) => {
  const includeHistory = req.query.history === 'true';
  const { rows } = await pool.query<FeeRuleRow>(
    `SELECT * FROM fee_rules ${includeHistory ? '' : 'WHERE active AND (effective_to IS NULL OR effective_to > now())'}
      ORDER BY priority, created_at DESC`);
  res.json({ fees: rows.map(presentFee) });
});

adminRouter.post('/fees', manage, async (req, res) => {
  const body = z.object({ ...feeFields, reason, effectiveFrom: isoDate.optional() }).parse(req.body);
  const f: FeeInput = {
    name: body.name, routeId: body.routeId ?? null, sendingCountryId: body.sendingCountryId ?? null,
    receivingCountryId: body.receivingCountryId ?? null, sendCurrency: body.sendCurrency ?? null,
    customerCategory: body.customerCategory ?? null, minAmount: body.minAmount ?? null, maxAmount: body.maxAmount ?? null,
    percentage: body.percentage ?? null, fixedFee: body.fixedFee ?? null, minCommission: body.minCommission ?? null,
    maxCommission: body.maxCommission ?? null, priority: body.priority ?? 100,
  };
  validateFee(f);
  const row = await withTransaction(async (db) => {
    const created = await insertFee(db, f, body.effectiveFrom ?? new Date(), req.auth!.userId);
    await recordConfigChange(db, { ...actor(req), action: 'config.fee_created', entityType: 'fee_rule', entityId: created.id,
      previous: null, next: presentFee(created), reason: body.reason });
    return created;
  });
  res.status(201).json(presentFee(row));
});

/** "Editing" a fee closes the current version and inserts a new one. Old transactions keep their snapshot. */
adminRouter.patch('/fees/:id', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = z.object({ ...feeFields, name: feeFields.name.optional(), reason, effectiveFrom: isoDate.optional() }).parse(req.body);
  const result = await withTransaction(async (db) => {
    const old = await lockOpenRow<FeeRuleRow>(db, 'fee_rules', id, 'Fee rule');
    const cur = toFeeRule(old);
    const pick = <K extends keyof FeeInput>(k: K): FeeInput[K] => (body[k] !== undefined ? body[k] : cur[k]) as FeeInput[K];
    const f: FeeInput = {
      name: pick('name'), routeId: pick('routeId'), sendingCountryId: pick('sendingCountryId'),
      receivingCountryId: pick('receivingCountryId'), sendCurrency: pick('sendCurrency'),
      customerCategory: pick('customerCategory'), minAmount: pick('minAmount'), maxAmount: pick('maxAmount'),
      percentage: pick('percentage'), fixedFee: pick('fixedFee'), minCommission: pick('minCommission'),
      maxCommission: pick('maxCommission'), priority: pick('priority'),
    };
    validateFee(f);
    const from = body.effectiveFrom ?? new Date();
    await closeVersionedRow(db, 'fee_rules', id, from);
    const created = await insertFee(db, f, from, req.auth!.userId);
    const closed = (await db.query<FeeRuleRow>('SELECT * FROM fee_rules WHERE id = $1', [id])).rows[0];
    await recordConfigChange(db, { ...actor(req), action: 'config.fee_changed', entityType: 'fee_rule', entityId: created.id,
      previous: presentFee(closed), next: presentFee(created), reason: body.reason });
    return { previous: closed, current: created };
  });
  res.json({ previous: presentFee(result.previous), current: presentFee(result.current) });
});

adminRouter.post('/fees/:id/deactivate', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = z.object({ reason }).parse(req.body);
  const row = await withTransaction(async (db) => {
    const before = await lockOpenRow<FeeRuleRow>(db, 'fee_rules', id, 'Fee rule');
    await closeVersionedRow(db, 'fee_rules', id, new Date());
    const after = (await db.query<FeeRuleRow>('SELECT * FROM fee_rules WHERE id = $1', [id])).rows[0];
    await recordConfigChange(db, { ...actor(req), action: 'config.fee_deactivated', entityType: 'fee_rule', entityId: id,
      previous: presentFee(before), next: presentFee(after), reason: body.reason });
    return after;
  });
  res.json(presentFee(row));
});

// ───────────── Limits ─────────────

const limitFields = {
  scope: z.enum(['CUSTOMER', 'EMPLOYEE', 'BRANCH', 'COUNTRY', 'CURRENCY', 'GLOBAL']),
  scopeRef: z.string().trim().min(1).max(100).nullable().optional(),
  currency: currencyCode,
  minAmount: amountString.nullable().optional(),
  maxAmount: amountString.nullable().optional(),
  dailySendLimit: amountString.nullable().optional(),
  dailyReceiveLimit: amountString.nullable().optional(),
};

type LimitInput = {
  scope: LimitRow['scope']; scopeRef: string | null; currency: string; minAmount: string | null; maxAmount: string | null;
  dailySendLimit: string | null; dailyReceiveLimit: string | null;
};

async function validateLimit(db: Queryable, l: LimitInput) {
  const needsRef = ['CUSTOMER', 'EMPLOYEE', 'BRANCH', 'COUNTRY'].includes(l.scope);
  if (needsRef && !l.scopeRef) throw badRequest(`scopeRef is required for ${l.scope} limits`);
  if (!needsRef && l.scopeRef) throw badRequest(`${l.scope} limits do not take a scopeRef`);
  if (l.scope === 'BRANCH' && !(await db.query('SELECT 1 FROM branches WHERE code = $1', [l.scopeRef])).rowCount) {
    throw badRequest('scopeRef must be an existing branch code');
  }
  if (l.scope === 'COUNTRY' && !(await db.query('SELECT 1 FROM countries WHERE code = $1', [l.scopeRef])).rowCount) {
    throw badRequest('scopeRef must be an existing country code');
  }
  if ((l.scope === 'EMPLOYEE' || l.scope === 'CUSTOMER') && !uuid.safeParse(l.scopeRef).success) {
    throw badRequest('scopeRef must be a user or customer id');
  }
  if (!(await db.query('SELECT 1 FROM currencies WHERE code = $1', [l.currency])).rowCount) throw badRequest('Unknown currency');
  if (!l.minAmount && !l.maxAmount && !l.dailySendLimit && !l.dailyReceiveLimit) throw badRequest('A limit needs at least one amount');
  if (l.minAmount && l.maxAmount && money(l.minAmount).greaterThan(l.maxAmount)) throw badRequest('minAmount cannot exceed maxAmount');
}

async function insertLimit(db: Queryable, l: LimitInput, from: Date, userId: string): Promise<LimitRow> {
  const { rows } = await db.query<LimitRow>(
    `INSERT INTO transaction_limits (scope, scope_ref, currency, min_amount, max_amount, daily_send_limit,
                                     daily_receive_limit, effective_from, active, created_by_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE,$9) RETURNING *`,
    [l.scope, l.scopeRef, l.currency, l.minAmount, l.maxAmount, l.dailySendLimit, l.dailyReceiveLimit, from, userId]);
  return rows[0];
}

adminRouter.get('/limits', read, async (req, res) => {
  const history = req.query.history === 'true';
  const { rows } = await pool.query<LimitRow>(
    `SELECT * FROM transaction_limits ${history ? '' : 'WHERE active AND (effective_to IS NULL OR effective_to > now())'}
      ORDER BY scope, scope_ref, created_at DESC`);
  res.json({ limits: rows.map(presentLimit) });
});

adminRouter.post('/limits', manage, async (req, res) => {
  const body = z.object({ ...limitFields, reason, effectiveFrom: isoDate.optional() }).parse(req.body);
  const l: LimitInput = {
    scope: body.scope, scopeRef: body.scopeRef ?? null, currency: body.currency, minAmount: body.minAmount ?? null,
    maxAmount: body.maxAmount ?? null, dailySendLimit: body.dailySendLimit ?? null, dailyReceiveLimit: body.dailyReceiveLimit ?? null,
  };
  const row = await withTransaction(async (db) => {
    await validateLimit(db, l);
    const created = await insertLimit(db, l, body.effectiveFrom ?? new Date(), req.auth!.userId);
    await recordConfigChange(db, { ...actor(req), action: 'config.limit_created', entityType: 'transaction_limit', entityId: created.id,
      previous: null, next: presentLimit(created), reason: body.reason });
    return created;
  });
  res.status(201).json(presentLimit(row));
});

adminRouter.patch('/limits/:id', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = z.object({
    minAmount: limitFields.minAmount, maxAmount: limitFields.maxAmount,
    dailySendLimit: limitFields.dailySendLimit, dailyReceiveLimit: limitFields.dailyReceiveLimit,
    reason, effectiveFrom: isoDate.optional(),
  }).parse(req.body);
  const result = await withTransaction(async (db) => {
    const old = await lockOpenRow<LimitRow>(db, 'transaction_limits', id, 'Limit');
    const cur = presentLimit(old);
    const l: LimitInput = {
      scope: old.scope, scopeRef: old.scope_ref, currency: cur.currency!,
      minAmount: body.minAmount !== undefined ? body.minAmount : cur.minAmount,
      maxAmount: body.maxAmount !== undefined ? body.maxAmount : cur.maxAmount,
      dailySendLimit: body.dailySendLimit !== undefined ? body.dailySendLimit : cur.dailySendLimit,
      dailyReceiveLimit: body.dailyReceiveLimit !== undefined ? body.dailyReceiveLimit : cur.dailyReceiveLimit,
    };
    await validateLimit(db, l);
    const from = body.effectiveFrom ?? new Date();
    await closeVersionedRow(db, 'transaction_limits', id, from);
    const created = await insertLimit(db, l, from, req.auth!.userId);
    const closed = (await db.query<LimitRow>('SELECT * FROM transaction_limits WHERE id = $1', [id])).rows[0];
    await recordConfigChange(db, { ...actor(req), action: 'config.limit_changed', entityType: 'transaction_limit', entityId: created.id,
      previous: presentLimit(closed), next: presentLimit(created), reason: body.reason });
    return { previous: closed, current: created };
  });
  res.json({ previous: presentLimit(result.previous), current: presentLimit(result.current) });
});

adminRouter.post('/limits/:id/deactivate', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = z.object({ reason }).parse(req.body);
  const row = await withTransaction(async (db) => {
    const before = await lockOpenRow<LimitRow>(db, 'transaction_limits', id, 'Limit');
    await closeVersionedRow(db, 'transaction_limits', id, new Date());
    const after = (await db.query<LimitRow>('SELECT * FROM transaction_limits WHERE id = $1', [id])).rows[0];
    await recordConfigChange(db, { ...actor(req), action: 'config.limit_deactivated', entityType: 'transaction_limit', entityId: id,
      previous: presentLimit(before), next: presentLimit(after), reason: body.reason });
    return after;
  });
  res.json(presentLimit(row));
});

// ───────────── Countries ─────────────

interface CountryRow { id: string; code: string; name: string; active: boolean }
const presentCountry = (c: CountryRow) => ({ id: c.id, code: c.code.trim(), name: c.name, active: c.active });

adminRouter.get('/countries', read, async (_req, res) => {
  const { rows } = await pool.query<CountryRow>('SELECT id, code, name, active FROM countries ORDER BY code');
  res.json({ countries: rows.map(presentCountry) });
});

adminRouter.post('/countries', manage, async (req, res) => {
  const body = z.object({ code: countryCode, name: z.string().trim().min(1).max(100), reason }).parse(req.body);
  const row = await withTransaction(async (db) => {
    if ((await db.query('SELECT 1 FROM countries WHERE code = $1', [body.code])).rowCount) throw conflict('Country already exists');
    const { rows } = await db.query<CountryRow>('INSERT INTO countries (code, name) VALUES ($1, $2) RETURNING id, code, name, active', [body.code, body.name]);
    await recordConfigChange(db, { ...actor(req), action: 'config.country_created', entityType: 'country', entityId: rows[0].id,
      previous: null, next: presentCountry(rows[0]), reason: body.reason });
    return rows[0];
  });
  res.status(201).json(presentCountry(row));
});

adminRouter.patch('/countries/:id', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = z.object({ name: z.string().trim().min(1).max(100).optional(), active: z.boolean().optional(), reason }).parse(req.body);
  const row = await withTransaction(async (db) => {
    const before = (await db.query<CountryRow>('SELECT id, code, name, active FROM countries WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!before) throw notFound('Country');
    const { rows } = await db.query<CountryRow>(
      'UPDATE countries SET name = COALESCE($2, name), active = COALESCE($3, active) WHERE id = $1 RETURNING id, code, name, active',
      [id, body.name ?? null, body.active ?? null]);
    await recordConfigChange(db, { ...actor(req), action: 'config.country_changed', entityType: 'country', entityId: id,
      previous: presentCountry(before), next: presentCountry(rows[0]), reason: body.reason });
    return rows[0];
  });
  res.json(presentCountry(row));
});

// ───────────── Currencies ─────────────

interface CurrencyRow { code: string; name: string; decimal_places: number; display_format: string; active: boolean }
const presentCurrency = (c: CurrencyRow) => ({ code: c.code.trim(), name: c.name, decimalPlaces: c.decimal_places, displayFormat: c.display_format, active: c.active });
const displayFormat = z.string().trim().min(1).max(50).refine((v) => v.includes('{amount}'), 'displayFormat must contain {amount}');

adminRouter.get('/currencies', read, async (_req, res) => {
  const { rows } = await pool.query<CurrencyRow>('SELECT * FROM currencies ORDER BY code');
  res.json({ currencies: rows.map(presentCurrency) });
});

adminRouter.post('/currencies', manage, async (req, res) => {
  const body = z.object({
    code: currencyCode, name: z.string().trim().min(1).max(100), decimalPlaces: z.number().int().min(0).max(6).default(2),
    displayFormat: displayFormat.default('{code} {amount}'), reason,
  }).parse(req.body);
  const row = await withTransaction(async (db) => {
    if ((await db.query('SELECT 1 FROM currencies WHERE code = $1', [body.code])).rowCount) throw conflict('Currency already exists');
    const { rows } = await db.query<CurrencyRow>(
      'INSERT INTO currencies (code, name, decimal_places, display_format) VALUES ($1,$2,$3,$4) RETURNING *',
      [body.code, body.name, body.decimalPlaces, body.displayFormat]);
    await recordConfigChange(db, { ...actor(req), action: 'config.currency_created', entityType: 'currency', entityId: body.code,
      previous: null, next: presentCurrency(rows[0]), reason: body.reason });
    return rows[0];
  });
  res.status(201).json(presentCurrency(row));
});

adminRouter.patch('/currencies/:code', manage, async (req, res) => {
  const code = currencyCode.parse(req.params.code);
  const body = z.object({
    name: z.string().trim().min(1).max(100).optional(), decimalPlaces: z.number().int().min(0).max(6).optional(),
    displayFormat: displayFormat.optional(), active: z.boolean().optional(), reason,
  }).parse(req.body);
  const row = await withTransaction(async (db) => {
    const before = (await db.query<CurrencyRow>('SELECT * FROM currencies WHERE code = $1 FOR UPDATE', [code])).rows[0];
    if (!before) throw notFound('Currency');
    const { rows } = await db.query<CurrencyRow>(
      `UPDATE currencies SET name = COALESCE($2, name), decimal_places = COALESCE($3, decimal_places),
              display_format = COALESCE($4, display_format), active = COALESCE($5, active)
        WHERE code = $1 RETURNING *`,
      [code, body.name ?? null, body.decimalPlaces ?? null, body.displayFormat ?? null, body.active ?? null]);
    await recordConfigChange(db, { ...actor(req), action: 'config.currency_changed', entityType: 'currency', entityId: code,
      previous: presentCurrency(before), next: presentCurrency(rows[0]), reason: body.reason });
    return rows[0];
  });
  res.json(presentCurrency(row));
});

// ───────────── Branches ─────────────

const branchManage = requirePermission('branches.manage');
const operatingHours = z.record(z.string(), z.unknown()).nullable().optional();

adminRouter.post('/branches', branchManage, async (req, res) => {
  const body = z.object({
    code: z.string().trim().min(2).max(20).regex(/^[A-Z0-9-]+$/, 'Upper-case letters, digits and dashes'),
    name: z.string().trim().min(1).max(200), countryCode, currency: currencyCode.optional(),
    timezone: z.string().trim().min(1).max(64), address: z.string().trim().max(500).nullable().optional(),
    contactPhone: z.string().trim().max(30).nullable().optional(), operatingHours, reason,
  }).parse(req.body);
  const row = await withTransaction(async (db) => {
    if ((await db.query('SELECT 1 FROM branches WHERE code = $1', [body.code])).rowCount) throw conflict('Branch code already exists');
    const country = (await db.query<{ id: string }>('SELECT id FROM countries WHERE code = $1 AND active', [body.countryCode])).rows[0];
    if (!country) throw badRequest('Unknown or inactive country');
    // Every branch works in the operating currency (D-023), so transfers never need converting.
    const currency = await getTransferCurrency(db);
    if (body.currency && body.currency !== currency) throw badRequest(`Branches work in ${currency}; transfers are only in ${currency}`);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO branches (code, name, country_id, currency_code, timezone, address, contact_phone, operating_hours)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [body.code, body.name, country.id, currency, body.timezone, body.address ?? null, body.contactPhone ?? null,
        body.operatingHours ? JSON.stringify(body.operatingHours) : null]);
    const created = (await db.query<BranchRow>(`${BRANCH_SELECT} WHERE b.id = $1`, [rows[0].id])).rows[0];
    await recordConfigChange(db, { ...actor(req), action: 'config.branch_created', entityType: 'branch', entityId: created.id,
      previous: null, next: presentBranch(created), reason: body.reason });
    return created;
  });
  res.status(201).json(presentBranch(row));
});

/** Branch currency and country are fixed once created: existing transactions and ledger accounts depend on them. */
adminRouter.patch('/branches/:id', branchManage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = z.object({
    name: z.string().trim().min(1).max(200).optional(), timezone: z.string().trim().min(1).max(64).optional(),
    address: z.string().trim().max(500).nullable().optional(), contactPhone: z.string().trim().max(30).nullable().optional(),
    operatingHours, active: z.boolean().optional(), reason,
  }).parse(req.body);
  const row = await withTransaction(async (db) => {
    const before = (await db.query<BranchRow>(`${BRANCH_SELECT} WHERE b.id = $1 FOR UPDATE OF b`, [id])).rows[0];
    if (!before) throw notFound('Branch');
    await db.query(
      `UPDATE branches SET name = COALESCE($2, name), timezone = COALESCE($3, timezone),
              address = CASE WHEN $4 THEN $5 ELSE address END,
              contact_phone = CASE WHEN $6 THEN $7 ELSE contact_phone END,
              operating_hours = CASE WHEN $8 THEN $9::jsonb ELSE operating_hours END,
              active = COALESCE($10, active), updated_at = now()
        WHERE id = $1`,
      [id, body.name ?? null, body.timezone ?? null,
        body.address !== undefined, body.address ?? null,
        body.contactPhone !== undefined, body.contactPhone ?? null,
        body.operatingHours !== undefined, body.operatingHours ? JSON.stringify(body.operatingHours) : null,
        body.active ?? null]);
    const after = (await db.query<BranchRow>(`${BRANCH_SELECT} WHERE b.id = $1`, [id])).rows[0];
    await recordConfigChange(db, { ...actor(req), action: 'config.branch_changed', entityType: 'branch', entityId: id,
      previous: presentBranch(before), next: presentBranch(after), reason: body.reason });
    return after;
  });
  res.json(presentBranch(row));
});

// ───────────── Transfer routes ─────────────

interface RouteRow { id: string; sending_country_id: string; receiving_country_id: string; sending_code: string; receiving_code: string; active: boolean }
const ROUTE_SELECT = `SELECT r.id, r.sending_country_id, r.receiving_country_id, s.code AS sending_code, t.code AS receiving_code, r.active
  FROM transfer_routes r JOIN countries s ON s.id = r.sending_country_id JOIN countries t ON t.id = r.receiving_country_id`;
const presentRoute = (r: RouteRow) => ({
  id: r.id, sendingCountryId: r.sending_country_id, receivingCountryId: r.receiving_country_id,
  sendingCountryCode: r.sending_code.trim(), receivingCountryCode: r.receiving_code.trim(), active: r.active,
});

adminRouter.get('/routes', read, async (_req, res) => {
  const { rows } = await pool.query<RouteRow>(`${ROUTE_SELECT} ORDER BY s.code, t.code`);
  res.json({ routes: rows.map(presentRoute) });
});

adminRouter.post('/routes', manage, async (req, res) => {
  const body = z.object({ sendingCountryCode: countryCode, receivingCountryCode: countryCode, reason }).parse(req.body);
  if (body.sendingCountryCode === body.receivingCountryCode) throw badRequest('A route needs two different countries');
  const row = await withTransaction(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO transfer_routes (sending_country_id, receiving_country_id)
       SELECT s.id, r.id FROM countries s, countries r WHERE s.code = $1 AND r.code = $2
       ON CONFLICT DO NOTHING RETURNING id`, [body.sendingCountryCode, body.receivingCountryCode]);
    if (!rows[0]) throw conflict('Route already exists or a country is unknown');
    const created = (await db.query<RouteRow>(`${ROUTE_SELECT} WHERE r.id = $1`, [rows[0].id])).rows[0];
    await recordConfigChange(db, { ...actor(req), action: 'config.route_created', entityType: 'transfer_route', entityId: created.id,
      previous: null, next: presentRoute(created), reason: body.reason });
    return created;
  });
  res.status(201).json(presentRoute(row));
});

adminRouter.patch('/routes/:id', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = z.object({ active: z.boolean(), reason }).parse(req.body);
  const row = await withTransaction(async (db) => {
    const before = (await db.query<RouteRow>(`${ROUTE_SELECT} WHERE r.id = $1 FOR UPDATE OF r`, [id])).rows[0];
    if (!before) throw notFound('Route');
    await db.query('UPDATE transfer_routes SET active = $2 WHERE id = $1', [id, body.active]);
    const after = (await db.query<RouteRow>(`${ROUTE_SELECT} WHERE r.id = $1`, [id])).rows[0];
    await recordConfigChange(db, { ...actor(req), action: 'config.route_changed', entityType: 'transfer_route', entityId: id,
      previous: presentRoute(before), next: presentRoute(after), reason: body.reason });
    return after;
  });
  res.json(presentRoute(row));
});

// ───────────── System settings ─────────────

/** Validators for known settings; unknown keys are refused so typos cannot create dead settings. */
const SETTING_VALIDATORS: Record<string, z.ZodType> = {
  'verification.codeLength': z.number().int().min(4).max(10),
  'verification.expiryMinutes': z.number().int().min(5).max(60 * 24 * 30),
  'verification.maxAttempts': z.number().int().min(1).max(20),
  'verification.lockoutMinutes': z.number().int().min(1).max(60 * 24),
  'verification.maxResends': z.number().int().min(0).max(20),
  'notifications.maxRetries': z.number().int().min(0).max(50),
};

adminRouter.get('/settings', read, async (_req, res) => {
  const { rows } = await pool.query<{ key: string; value: unknown; updated_at: Date }>('SELECT key, value, updated_at FROM system_settings ORDER BY key');
  res.json({ settings: rows.map((r) => ({ key: r.key, value: r.value, updatedAt: r.updated_at })) });
});

adminRouter.put('/settings/:key', manage, async (req, res) => {
  const key = req.params.key as string;
  const validator = SETTING_VALIDATORS[key];
  if (!validator) throw badRequest(`Unknown setting: ${key}`);
  const body = z.object({ value: validator, reason }).parse(req.body);
  const row = await withTransaction(async (db) => {
    const before = (await db.query<{ value: unknown }>('SELECT value FROM system_settings WHERE key = $1 FOR UPDATE', [key])).rows[0];
    const { rows } = await db.query<{ key: string; value: unknown; updated_at: Date }>(
      `INSERT INTO system_settings (key, value, updated_by_id, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by_id = EXCLUDED.updated_by_id, updated_at = now()
       RETURNING key, value, updated_at`, [key, JSON.stringify(body.value), req.auth!.userId]);
    await recordConfigChange(db, { ...actor(req), action: 'config.setting_changed', entityType: 'system_setting', entityId: key,
      previous: before ? { value: before.value } : null, next: { value: body.value }, reason: body.reason });
    return rows[0];
  });
  res.json({ key: row.key, value: row.value, updatedAt: row.updated_at });
});

// ───────────── History and audit ─────────────

adminRouter.get('/config-history', read, async (req, res) => {
  const q = z.object({
    entityType: z.string().optional(), entityId: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  }).parse(req.query);
  const { rows } = await pool.query(
    `SELECT v.id, v.entity_type AS "entityType", v.entity_id AS "entityId", v.previous_value AS "previousValue",
            v.new_value AS "newValue", v.reason, v.changed_by_id AS "changedById", u.username AS "changedBy", v.changed_at AS "changedAt"
       FROM configuration_versions v LEFT JOIN users u ON u.id = v.changed_by_id
      WHERE ($1::text IS NULL OR v.entity_type = $1) AND ($2::text IS NULL OR v.entity_id = $2)
      ORDER BY v.changed_at DESC LIMIT $3`, [q.entityType ?? null, q.entityId ?? null, q.limit]);
  res.json({ history: rows });
});

adminRouter.get('/audit-logs', requirePermission('audit.read'), async (req, res) => {
  const q = z.object({
    entityType: z.string().optional(), entityId: z.string().optional(), action: z.string().optional(),
    actorId: uuid.optional(), beforeSeq: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  }).parse(req.query);
  const { rows } = await pool.query(
    `SELECT a.seq::text AS seq, a.action, a.entity_type AS "entityType", a.entity_id AS "entityId", a.actor_id AS "actorId",
            u.username AS actor, a.before, a.after, a.reason, a.ip_address AS "ipAddress", a.created_at AS "createdAt"
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
      WHERE ($1::text IS NULL OR a.entity_type = $1) AND ($2::text IS NULL OR a.entity_id = $2)
        AND ($3::text IS NULL OR a.action = $3) AND ($4::uuid IS NULL OR a.actor_id = $4)
        AND ($5::bigint IS NULL OR a.seq < $5)
      ORDER BY a.seq DESC LIMIT $6`,
    [q.entityType ?? null, q.entityId ?? null, q.action ?? null, q.actorId ?? null, q.beforeSeq ?? null, q.limit]);
  res.json({ auditLogs: rows });
});

// ───────────── Notifications ─────────────

interface TemplateRow { id: string; key: string; language: string; body: string; provider_template_name: string | null; approved: boolean; active: boolean; updated_at: Date }
const presentTemplate = (t: TemplateRow) => ({
  id: t.id, key: t.key, language: t.language, body: t.body, providerTemplateName: t.provider_template_name,
  approved: t.approved, active: t.active, updatedAt: t.updated_at,
});

adminRouter.get('/notification-templates', read, async (_req, res) => {
  const { rows } = await pool.query<TemplateRow>('SELECT * FROM notification_templates ORDER BY key, language');
  res.json({ templates: rows.map(presentTemplate) });
});

/**
 * Marks a template approved only once Meta has approved it under `providerTemplateName`.
 * The worker refuses to send unapproved templates.
 */
adminRouter.patch('/notification-templates/:id', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = z.object({
    body: z.string().trim().min(1).max(1024).optional(),
    providerTemplateName: z.string().trim().min(1).max(512).nullable().optional(),
    approved: z.boolean().optional(),
    active: z.boolean().optional(),
    reason,
  }).parse(req.body);
  const row = await withTransaction(async (db) => {
    const before = (await db.query<TemplateRow>('SELECT * FROM notification_templates WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!before) throw notFound('Template');
    const providerName = body.providerTemplateName !== undefined ? body.providerTemplateName : before.provider_template_name;
    // Editing the text invalidates any approval: Meta approves exact wording.
    const approved = body.body !== undefined && body.body !== before.body ? (body.approved ?? false) : (body.approved ?? before.approved);
    if (approved && !providerName) throw badRequest('An approved template needs providerTemplateName');
    const { rows } = await db.query<TemplateRow>(
      `UPDATE notification_templates SET body = COALESCE($2, body), provider_template_name = $3, approved = $4,
              active = COALESCE($5, active), updated_by_id = $6, updated_at = now()
        WHERE id = $1 RETURNING *`,
      [id, body.body ?? null, providerName, approved, body.active ?? null, req.auth!.userId]);
    await recordConfigChange(db, { ...actor(req), action: 'config.template_changed', entityType: 'notification_template', entityId: id,
      previous: presentTemplate(before), next: presentTemplate(rows[0]), reason: body.reason });
    return rows[0];
  });
  res.json(presentTemplate(row));
});

/** Delivery log. Secrets are never returned (secret_enc is not selected). */
adminRouter.get('/notifications', requirePermission('reports.read'), async (req, res) => {
  const q = z.object({
    status: z.enum(['PENDING', 'QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED']).optional(),
    transactionId: uuid.optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  }).parse(req.query);
  const { rows } = await pool.query(
    `SELECT id, transaction_id AS "transactionId", channel, template_key AS "templateKey", to_phone AS "toPhone", status,
            provider_message_id AS "providerMessageId", attempts, next_attempt_at AS "nextAttemptAt", last_error AS "lastError",
            created_at AS "createdAt", updated_at AS "updatedAt"
       FROM notification_logs
      WHERE ($1::notification_status IS NULL OR status = $1) AND ($2::uuid IS NULL OR transaction_id = $2)
      ORDER BY created_at DESC LIMIT $3`, [q.status ?? null, q.transactionId ?? null, q.limit]);
  res.json({ notifications: rows });
});
