import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../auth/middleware.js';
import { pool, withTransaction, type Queryable } from '../db/pool.js';
import { recordAudit } from '../db/audit.js';
import { AppError, badRequest, notFound } from '../errors.js';
import { decryptField, encryptField, identifierIndex } from '../lib/crypto.js';
import { countryCode, phone, uuid } from '../lib/validation.js';

export const customersRouter = Router();
customersRouter.use(requireAuth);

interface CustomerRow {
  id: string; full_name: string; phone: string; country_id: string; country_code: string; category: string | null;
  created_at: Date; id_type: string | null; id_number_enc: string | null; id_country: string | null;
  whatsapp_opt_in: boolean | null;
}

const CUSTOMER_SELECT = `
  SELECT c.id, c.full_name, c.phone, c.country_id, co.code AS country_code, c.category, c.created_at,
         ci.id_type, ci.id_number_enc, ci.country_code AS id_country, np.opted_in AS whatsapp_opt_in
    FROM customers c
    JOIN countries co ON co.id = c.country_id
    LEFT JOIN LATERAL (SELECT * FROM customer_identifications i WHERE i.customer_id = c.id ORDER BY i.created_at DESC LIMIT 1) ci ON TRUE
    LEFT JOIN notification_preferences np ON np.customer_id = c.id AND np.channel = 'WHATSAPP'`;

/** Identity numbers are never returned in full: only the last three characters. */
export function maskIdNumber(enc: string | null): string | null {
  if (!enc) return null;
  const plain = decryptField(enc);
  return plain.length <= 3 ? '***' : `${'*'.repeat(Math.max(3, plain.length - 3))}${plain.slice(-3)}`;
}

function present(c: CustomerRow) {
  return {
    id: c.id,
    fullName: c.full_name,
    phone: c.phone,
    countryCode: c.country_code.trim(),
    category: c.category,
    identification: c.id_type ? { idType: c.id_type, idNumberMasked: maskIdNumber(c.id_number_enc), countryCode: c.id_country?.trim() } : null,
    whatsappOptIn: c.whatsapp_opt_in ?? false,
    createdAt: c.created_at,
  };
}

export async function loadCustomer(db: Queryable, id: string): Promise<CustomerRow> {
  const { rows } = await db.query<CustomerRow>(`${CUSTOMER_SELECT} WHERE c.id = $1`, [id]);
  if (!rows[0]) throw notFound('Customer');
  return rows[0];
}

const createSchema = z.object({
  fullName: z.string().trim().min(2).max(200),
  phone,
  countryCode,
  category: z.string().trim().min(1).max(50).optional(),
  identification: z.object({
    idType: z.enum(['NATIONAL_ID', 'PASSPORT', 'DRIVERS_LICENCE', 'OTHER']),
    idNumber: z.string().trim().min(3).max(50),
    countryCode: countryCode.optional(),
  }).optional(),
  /** Explicit WhatsApp consent. Absent means no consent. */
  whatsappOptIn: z.boolean().default(false),
});

customersRouter.post('/', requirePermission('customers.create'), async (req, res) => {
  const body = createSchema.parse(req.body);
  const customer = await withTransaction(async (db) => {
    const country = (await db.query<{ id: string }>('SELECT id FROM countries WHERE code = $1 AND active', [body.countryCode])).rows[0];
    if (!country) throw badRequest('Unknown or inactive country');

    const existing = await db.query<{ id: string }>('SELECT id FROM customers WHERE phone = $1 AND country_id = $2', [body.phone, country.id]);
    if (existing.rows[0]) {
      throw new AppError(409, 'CUSTOMER_EXISTS', 'A customer with this phone number already exists', { customerId: existing.rows[0].id });
    }
    let idHash: string | null = null;
    if (body.identification) {
      idHash = identifierIndex(`${body.identification.idType}:${body.identification.idNumber}`);
      const dup = await db.query<{ customer_id: string }>('SELECT customer_id FROM customer_identifications WHERE id_number_hash = $1', [idHash]);
      if (dup.rows[0]) {
        throw new AppError(409, 'DUPLICATE_IDENTIFICATION', 'This identity document is already registered to another customer',
          { customerId: dup.rows[0].customer_id });
      }
    }

    const { rows } = await db.query<{ id: string }>(
      'INSERT INTO customers (full_name, phone, country_id, category) VALUES ($1, $2, $3, $4) RETURNING id',
      [body.fullName, body.phone, country.id, body.category ?? null]);
    const id = rows[0].id;
    if (body.identification && idHash) {
      await db.query(
        `INSERT INTO customer_identifications (customer_id, id_type, id_number_enc, id_number_hash, country_code)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, body.identification.idType, encryptField(body.identification.idNumber), idHash,
          body.identification.countryCode ?? body.countryCode]);
    }
    await db.query(
      `INSERT INTO notification_preferences (customer_id, channel, opted_in, consent_at)
       VALUES ($1, 'WHATSAPP', $2, CASE WHEN $2 THEN now() END)`, [id, body.whatsappOptIn]);
    const created = await loadCustomer(db, id);
    // The audit row carries the masked number only.
    await recordAudit(db, { actorId: req.auth!.userId, action: 'customer.created', entityType: 'customer', entityId: id,
      after: present(created), ipAddress: req.ip ?? null });
    return created;
  });
  res.status(201).json(present(customer));
});

/**
 * Customer search.
 * - phone, or idType + idNumber: exact match (identity numbers are looked up by keyed hash, never by decrypting).
 * - name: for regular customers whose number the cashier does not have to hand. Every word typed must appear in
 *   the name (case-insensitive, in any order). At most 10 results, the most frequent senders first, each with
 *   how many transfers they have sent and when they last sent.
 */
customersRouter.get('/', requirePermission('customers.read'), async (req, res) => {
  const q = z.object({
    phone: phone.optional(),
    idType: z.enum(['NATIONAL_ID', 'PASSPORT', 'DRIVERS_LICENCE', 'OTHER']).optional(),
    idNumber: z.string().trim().min(3).max(50).optional(),
    name: z.string().trim().min(2, 'Type at least 2 letters of the name').max(100).optional(),
  }).parse(req.query);
  if (!q.phone && !q.idNumber && !q.name) throw badRequest('Search by phone, by name, or by idType and idNumber');
  if (q.idNumber && !q.idType) throw badRequest('idType is required with idNumber');

  if (q.name) {
    // Each word becomes one ILIKE pattern; LIKE wildcards typed by the user are matched literally.
    const words = q.name.split(/\s+/).slice(0, 5).map((w) => `%${w.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`);
    const { rows } = await pool.query<CustomerRow & { sent_transfers: number; last_sent_at: Date | null }>(
      `WITH sends AS (
         SELECT s.customer_id, count(*)::int AS sent_transfers, max(t.created_at) AS last_sent_at
           FROM transaction_parties s
           JOIN transactions t ON t.id = s.transaction_id AND t.status <> 'CANCELLED'
          WHERE s.role = 'SENDER' AND s.customer_id IS NOT NULL
          GROUP BY s.customer_id)
       SELECT x.*, coalesce(sends.sent_transfers, 0) AS sent_transfers, sends.last_sent_at
         FROM (${CUSTOMER_SELECT} WHERE c.full_name ILIKE ALL($1::text[])) x
         LEFT JOIN sends ON sends.customer_id = x.id
        ORDER BY coalesce(sends.sent_transfers, 0) DESC, sends.last_sent_at DESC NULLS LAST, x.full_name
        LIMIT 10`, [words]);
    res.json({ customers: rows.map((r) => ({ ...present(r), sentTransfers: r.sent_transfers, lastSentAt: r.last_sent_at })) });
    return;
  }

  const { rows } = q.phone
    ? await pool.query<CustomerRow>(`${CUSTOMER_SELECT} WHERE c.phone = $1 ORDER BY c.created_at`, [q.phone])
    : await pool.query<CustomerRow>(
      `${CUSTOMER_SELECT} WHERE c.id IN (SELECT customer_id FROM customer_identifications WHERE id_number_hash = $1)`,
      [identifierIndex(`${q.idType}:${q.idNumber}`)]);
  res.json({ customers: rows.map(present) });
});

customersRouter.get('/:id', requirePermission('customers.read'), async (req, res) => {
  const { id } = z.object({ id: uuid }).parse(req.params);
  res.json(present(await loadCustomer(pool, id)));
});

/**
 * People this customer has sent money to, most recent first, for one-tap repeat transfers.
 * One entry per recipient (phone and country), with the name and destination branch of the latest transfer.
 * Cancelled transfers are left out.
 */
customersRouter.get('/:id/recipients', requirePermission('customers.read'), async (req, res) => {
  const { id } = z.object({ id: uuid }).parse(req.params);
  await loadCustomer(pool, id);
  const { rows } = await pool.query<{
    customer_id: string | null; full_name: string; phone: string; country_code: string;
    branch_id: string; branch_name: string; last_sent_at: Date; transfers: number;
  }>(
    `SELECT DISTINCT ON (r.phone, r.country_id)
            r.customer_id, r.full_name, r.phone, co.code AS country_code,
            t.receiving_branch_id AS branch_id, b.name AS branch_name, t.created_at AS last_sent_at,
            count(*) OVER (PARTITION BY r.phone, r.country_id)::int AS transfers
       FROM transaction_parties s
       JOIN transactions t ON t.id = s.transaction_id AND t.status <> 'CANCELLED'
       JOIN transaction_parties r ON r.transaction_id = t.id AND r.role = 'RECIPIENT'
       JOIN countries co ON co.id = r.country_id
       JOIN branches b ON b.id = t.receiving_branch_id
      WHERE s.role = 'SENDER' AND s.customer_id = $1
      ORDER BY r.phone, r.country_id, t.created_at DESC`, [id]);
  const recipients = rows
    .sort((a, b) => b.last_sent_at.getTime() - a.last_sent_at.getTime())
    .slice(0, 10)
    .map((r) => ({
      customerId: r.customer_id, fullName: r.full_name, phone: r.phone, countryCode: r.country_code.trim(),
      lastBranchId: r.branch_id, lastBranchName: r.branch_name, lastSentAt: r.last_sent_at, transfers: r.transfers,
    }));
  res.json({ recipients });
});

customersRouter.patch('/:id', requirePermission('customers.create'), async (req, res) => {
  const { id } = z.object({ id: uuid }).parse(req.params);
  const body = z.object({
    fullName: z.string().trim().min(2).max(200).optional(),
    category: z.string().trim().min(1).max(50).nullable().optional(),
    whatsappOptIn: z.boolean().optional(),
  }).parse(req.body);
  const customer = await withTransaction(async (db) => {
    const before = await loadCustomer(db, id);
    await db.query(
      `UPDATE customers SET full_name = COALESCE($2, full_name), category = CASE WHEN $3 THEN $4 ELSE category END, updated_at = now()
        WHERE id = $1`, [id, body.fullName ?? null, body.category !== undefined, body.category ?? null]);
    if (body.whatsappOptIn !== undefined) {
      await db.query(
        `INSERT INTO notification_preferences (customer_id, channel, opted_in, consent_at) VALUES ($1, 'WHATSAPP', $2, CASE WHEN $2 THEN now() END)
         ON CONFLICT (customer_id, channel) DO UPDATE SET opted_in = EXCLUDED.opted_in, consent_at = EXCLUDED.consent_at, updated_at = now()`,
        [id, body.whatsappOptIn]);
    }
    const after = await loadCustomer(db, id);
    await recordAudit(db, { actorId: req.auth!.userId, action: 'customer.updated', entityType: 'customer', entityId: id,
      before: present(before), after: present(after), ipAddress: req.ip ?? null });
    return after;
  });
  res.json(present(customer));
});
