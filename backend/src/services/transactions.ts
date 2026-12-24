import type { Queryable } from '../db/pool.js';
import { recordAudit } from '../db/audit.js';
import { AppError, badRequest, conflict, notFound } from '../errors.js';
import { calculateCommission, loadCandidateFeeRules, selectFeeRule } from '../config/fees.js';
import { type AppliedLimit, checkLimits } from '../config/limits.js';
import { getTransferCurrency } from '../config/settings.js';
import { type JournalLine, branchAccount, postJournal } from '../ledger/ledger.js';
import { branchTopic, enqueueOutbox } from '../realtime/outbox.js';
import { Decimal, money, roundTo } from '../lib/money.js';
import { maskIdNumber } from '../routes/customers.js';

// ───────────── Reading ─────────────

export interface TxRow {
  id: string; reference: string; status: string; payment_status: string; payout_status: string;
  sending_branch_id: string; receiving_branch_id: string; sending_country_id: string; receiving_country_id: string;
  route_id: string | null; send_currency: string; payout_currency: string; send_amount: string;
  commission_amount: string; total_collect_amount: string; exchange_rate: string; exchange_rate_id: string | null;
  payout_amount: string; fee_rule_id: string | null; fee_snapshot: unknown; rate_snapshot: unknown;
  limit_snapshot: unknown; created_by_id: string; created_at: Date; funded_at: Date | null; paid_out_at: Date | null;
  version: number;
  sending_branch_code: string; sending_branch_name: string; receiving_branch_code: string; receiving_branch_name: string;
  send_decimals: number; payout_decimals: number; payout_display_format: string;
  parties: Array<{ role: 'SENDER' | 'RECIPIENT'; customerId: string | null; fullName: string; phone: string; idType: string | null; idNumberEnc: string | null }> | null;
}

export const TX_SELECT = `
  SELECT t.*,
         sb.code AS sending_branch_code, sb.name AS sending_branch_name,
         rb.code AS receiving_branch_code, rb.name AS receiving_branch_name,
         sc.decimal_places AS send_decimals, pc.decimal_places AS payout_decimals, pc.display_format AS payout_display_format,
         (SELECT json_agg(json_build_object('role', p.role, 'customerId', p.customer_id, 'fullName', p.full_name,
                                            'phone', p.phone, 'idType', p.id_type, 'idNumberEnc', p.id_number_enc))
            FROM transaction_parties p WHERE p.transaction_id = t.id) AS parties
    FROM transactions t
    JOIN branches sb ON sb.id = t.sending_branch_id
    JOIN branches rb ON rb.id = t.receiving_branch_id
    JOIN currencies sc ON sc.code = t.send_currency
    JOIN currencies pc ON pc.code = t.payout_currency`;

export async function loadTx(db: Queryable, id: string, forUpdate = false): Promise<TxRow> {
  if (forUpdate) await db.query('SELECT 1 FROM transactions WHERE id = $1 FOR UPDATE', [id]);
  const { rows } = await db.query<TxRow>(`${TX_SELECT} WHERE t.id = $1`, [id]);
  if (!rows[0]) throw notFound('Transaction');
  return rows[0];
}

function party(row: TxRow, role: 'SENDER' | 'RECIPIENT') {
  const p = row.parties?.find((x) => x.role === role);
  if (!p) return null;
  return { customerId: p.customerId, fullName: p.fullName, phone: p.phone, idType: p.idType, idNumberMasked: maskIdNumber(p.idNumberEnc) };
}

/** API shape. Amounts are strings rounded to each currency's configured decimals. */
export function presentTransaction(t: TxRow) {
  const s = (v: string) => money(v).toFixed(t.send_decimals);
  const p = (v: string) => money(v).toFixed(t.payout_decimals);
  return {
    id: t.id,
    reference: t.reference,
    status: t.status,
    paymentStatus: t.payment_status,
    payoutStatus: t.payout_status,
    sendingBranch: { id: t.sending_branch_id, code: t.sending_branch_code, name: t.sending_branch_name },
    receivingBranch: { id: t.receiving_branch_id, code: t.receiving_branch_code, name: t.receiving_branch_name },
    sendCurrency: t.send_currency.trim(),
    payoutCurrency: t.payout_currency.trim(),
    sendAmount: s(t.send_amount),
    commissionAmount: s(t.commission_amount),
    totalCollectAmount: s(t.total_collect_amount),
    exchangeRate: money(t.exchange_rate).toString(),
    payoutAmount: p(t.payout_amount),
    sender: party(t, 'SENDER'),
    recipient: party(t, 'RECIPIENT'),
    feeSnapshot: t.fee_snapshot,
    rateSnapshot: t.rate_snapshot,
    limitSnapshot: t.limit_snapshot,
    createdById: t.created_by_id,
    createdAt: t.created_at,
    fundedAt: t.funded_at,
    paidOutAt: t.paid_out_at,
    version: t.version,
  };
}

/** Minimal event payload for real-time subscribers: no names, phones or identity numbers. */
export function eventPayload(t: TxRow) {
  const v = presentTransaction(t);
  return {
    transactionId: v.id, reference: v.reference, status: v.status, paymentStatus: v.paymentStatus, payoutStatus: v.payoutStatus,
    sendingBranchId: v.sendingBranch.id, receivingBranchId: v.receivingBranch.id,
    payoutAmount: v.payoutAmount, payoutCurrency: v.payoutCurrency, sendAmount: v.sendAmount, sendCurrency: v.sendCurrency,
    version: v.version,
  };
}

export async function recordTxEvent(db: Queryable, txId: string, type: string, actorId: string | null, payload: Record<string, unknown> = {}) {
  await db.query('INSERT INTO transaction_events (transaction_id, type, payload, actor_id) VALUES ($1, $2, $3, $4)',
    [txId, type, JSON.stringify(payload), actorId]);
}

// ───────────── Quote ─────────────

interface BranchInfo { id: string; code: string; name: string; active: boolean; currency: string; countryId: string; countryCode: string; countryActive: boolean }

async function loadBranch(db: Queryable, id: string): Promise<BranchInfo> {
  const { rows } = await db.query<{ id: string; code: string; name: string; active: boolean; currency_code: string; country_id: string; country_code: string; country_active: boolean }>(
    `SELECT b.id, b.code, b.name, b.active, b.currency_code, b.country_id, c.code AS country_code, c.active AS country_active
       FROM branches b JOIN countries c ON c.id = b.country_id WHERE b.id = $1`, [id]);
  const b = rows[0];
  if (!b) throw badRequest(`Unknown branch ${id}`);
  return { id: b.id, code: b.code, name: b.name, active: b.active, currency: b.currency_code.trim(), countryId: b.country_id, countryCode: b.country_code.trim(), countryActive: b.country_active };
}

async function currencyDecimals(db: Queryable, code: string): Promise<number> {
  const { rows } = await db.query<{ decimal_places: number; active: boolean }>('SELECT decimal_places, active FROM currencies WHERE code = $1', [code]);
  if (!rows[0] || !rows[0].active) throw new AppError(422, 'CURRENCY_INACTIVE', `Currency ${code} is not active`);
  return rows[0].decimal_places;
}

export interface QuoteInput {
  sendingBranchId: string;
  receivingBranchId: string;
  sendAmount: string;
  senderCustomerId: string | null;
  recipientCustomerId: string | null;
  employeeId: string;
  at: Date;
}

export interface Quote {
  sendingBranch: BranchInfo;
  receivingBranch: BranchInfo;
  routeId: string;
  sendCurrency: string;
  payoutCurrency: string;
  sendDecimals: number;
  payoutDecimals: number;
  sendAmount: Decimal;
  commission: Decimal;
  total: Decimal;
  rate: Decimal;
  exchangeRateId: string | null;
  payoutAmount: Decimal;
  feeRuleId: string;
  feeSnapshot: Record<string, unknown>;
  rateSnapshot: Record<string, unknown>;
  limitSnapshot: AppliedLimit[];
  senderCategory: string | null;
}

/**
 * Everything is calculated on the server from current configuration. Clients never supply fees,
 * rates or payout amounts. Missing configuration is an error, never a silent default.
 */
export async function quoteTransfer(db: Queryable, input: QuoteInput): Promise<Quote> {
  if (input.sendingBranchId === input.receivingBranchId) throw badRequest('Sending and receiving branch must differ');
  const [sending, receiving] = await Promise.all([loadBranch(db, input.sendingBranchId), loadBranch(db, input.receivingBranchId)]);
  for (const b of [sending, receiving]) {
    if (!b.active || !b.countryActive) throw new AppError(422, 'BRANCH_INACTIVE', `Branch ${b.code} is not active`);
  }
  const route = (await db.query<{ id: string; active: boolean }>(
    'SELECT id, active FROM transfer_routes WHERE sending_country_id = $1 AND receiving_country_id = $2',
    [sending.countryId, receiving.countryId])).rows[0];
  if (!route || !route.active) {
    throw new AppError(422, 'ROUTE_NOT_AVAILABLE', `Transfers from ${sending.countryCode} to ${receiving.countryCode} are not available`);
  }

  // One currency end to end (D-023): the customer pays in it and the recipient is paid in it. No conversion, no rate.
  const currency = await getTransferCurrency(db);
  for (const b of [sending, receiving]) {
    if (b.currency !== currency) {
      throw new AppError(422, 'BRANCH_CURRENCY_MISMATCH', `Branch ${b.code} works in ${b.currency}; transfers are only in ${currency}`);
    }
  }
  const sendCurrency = currency;
  const payoutCurrency = currency;
  const sendDecimals = await currencyDecimals(db, currency);
  const payoutDecimals = sendDecimals;

  const sendAmount = money(input.sendAmount);
  if (!sendAmount.greaterThan(0)) throw badRequest('Send amount must be greater than zero');
  if (sendAmount.decimalPlaces() > sendDecimals) {
    throw badRequest(`${sendCurrency} amounts allow at most ${sendDecimals} decimal places`);
  }

  let senderCategory: string | null = null;
  if (input.senderCustomerId) {
    const c = (await db.query<{ category: string | null }>('SELECT category FROM customers WHERE id = $1', [input.senderCustomerId])).rows[0];
    if (!c) throw badRequest('Unknown sender customer');
    senderCategory = c.category;
  }

  const rules = await loadCandidateFeeRules(db, input.at);
  const rule = selectFeeRule(rules, {
    at: input.at, routeId: route.id, sendingCountryId: sending.countryId, receivingCountryId: receiving.countryId,
    sendCurrency, amount: sendAmount, customerCategory: senderCategory,
  });
  if (!rule) throw new AppError(422, 'NO_FEE_RULE', 'No fee rule applies to this transfer; ask an administrator to configure one');
  const commission = calculateCommission(rule, sendAmount, sendDecimals);

  // The recipient receives exactly the amount sent; the commission is paid on top by the sender.
  const rate = money(1);
  const exchangeRateId: string | null = null;
  const rateSnapshot: Record<string, unknown> = { sameCurrency: true, fromCurrency: sendCurrency, toCurrency: payoutCurrency, rate: '1' };
  const payoutAmount = sendAmount;
  const total = sendAmount.plus(commission);

  const limitSnapshot = await checkLimits(db, {
    at: input.at, sendCurrency, payoutCurrency, sendAmount: sendAmount.toFixed(), payoutAmount: payoutAmount.toFixed(),
    sendingBranch: { id: sending.id, code: sending.code, countryCode: sending.countryCode },
    receivingBranch: { id: receiving.id, code: receiving.code, countryCode: receiving.countryCode },
    employeeId: input.employeeId, senderCustomerId: input.senderCustomerId, recipientCustomerId: input.recipientCustomerId,
  });

  return {
    sendingBranch: sending, receivingBranch: receiving, routeId: route.id, sendCurrency, payoutCurrency, sendDecimals, payoutDecimals,
    sendAmount, commission, total, rate, exchangeRateId, payoutAmount, feeRuleId: rule.id,
    feeSnapshot: { ...rule, sendAmount: sendAmount.toFixed(sendDecimals), commission: commission.toFixed(sendDecimals), currencyDecimals: sendDecimals },
    rateSnapshot, limitSnapshot, senderCategory,
  };
}

export function presentQuote(q: Quote) {
  return {
    sendingBranchId: q.sendingBranch.id,
    receivingBranchId: q.receivingBranch.id,
    sendCurrency: q.sendCurrency,
    payoutCurrency: q.payoutCurrency,
    sendAmount: q.sendAmount.toFixed(q.sendDecimals),
    commissionAmount: q.commission.toFixed(q.sendDecimals),
    totalCollectAmount: q.total.toFixed(q.sendDecimals),
    exchangeRate: q.rate.toString(),
    payoutAmount: q.payoutAmount.toFixed(q.payoutDecimals),
    feeRuleId: q.feeRuleId,
  };
}

// ───────────── Create ─────────────

export interface CreateInput {
  sendingBranchId: string;
  receivingBranchId: string;
  sendAmount: string;
  senderCustomerId: string;
  recipient: { customerId?: string; fullName: string; phone: string };
  idempotencyKey: string;
  actorId: string;
  ipAddress: string | null;
}

/** Reference GAM-YYYYMMDD-NNNN, sequential per UTC day. */
async function nextReference(db: Queryable, at: Date): Promise<string> {
  const day = at.toISOString().slice(0, 10);
  const { rows } = await db.query<{ last_value: number }>(
    `INSERT INTO reference_counters (day, last_value) VALUES ($1, 1)
     ON CONFLICT (day) DO UPDATE SET last_value = reference_counters.last_value + 1 RETURNING last_value`, [day]);
  return `GAM-${day.replaceAll('-', '')}-${String(rows[0].last_value).padStart(4, '0')}`;
}

/**
 * Finds the recipient's customer record by phone and country, creating one if this is a new recipient.
 * An existing customer's name is left unchanged; the transfer itself records the name typed for it.
 */
async function saveRecipient(
  db: Queryable, r: { fullName: string; phone: string }, countryId: string, actorId: string, ipAddress: string | null,
): Promise<string> {
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO customers (full_name, phone, country_id) VALUES ($1, $2, $3)
     ON CONFLICT (phone, country_id) DO NOTHING RETURNING id`, [r.fullName, r.phone, countryId]);
  if (inserted.rows[0]) {
    const id = inserted.rows[0].id;
    // No WhatsApp marketing consent is implied; the payout code itself is sent without opt-in (assumption A-16).
    await db.query(`INSERT INTO notification_preferences (customer_id, channel, opted_in) VALUES ($1, 'WHATSAPP', FALSE)`, [id]);
    await recordAudit(db, { actorId, action: 'customer.created', entityType: 'customer', entityId: id,
      after: { fullName: r.fullName, phone: r.phone, source: 'recipient' }, ipAddress });
    return id;
  }
  return (await db.query<{ id: string }>('SELECT id FROM customers WHERE phone = $1 AND country_id = $2', [r.phone, countryId])).rows[0].id;
}

export async function createTransfer(db: Queryable, input: CreateInput): Promise<TxRow> {
  const at = new Date();
  const sender = (await db.query<{ id: string; full_name: string; phone: string; country_id: string }>(
    'SELECT id, full_name, phone, country_id FROM customers WHERE id = $1', [input.senderCustomerId])).rows[0];
  if (!sender) throw badRequest('Unknown sender customer');
  if (input.recipient.customerId) {
    const r = await db.query('SELECT 1 FROM customers WHERE id = $1', [input.recipient.customerId]);
    if (!r.rowCount) throw badRequest('Unknown recipient customer');
  }
  // A returning recipient is recognised before the limit check, so per-recipient limits apply to them.
  const knownRecipientId = input.recipient.customerId ?? (await db.query<{ id: string }>(
    `SELECT c.id FROM customers c JOIN branches b ON b.country_id = c.country_id WHERE b.id = $1 AND c.phone = $2`,
    [input.receivingBranchId, input.recipient.phone])).rows[0]?.id ?? null;

  const q = await quoteTransfer(db, {
    sendingBranchId: input.sendingBranchId, receivingBranchId: input.receivingBranchId, sendAmount: input.sendAmount,
    senderCustomerId: sender.id, recipientCustomerId: knownRecipientId, employeeId: input.actorId, at,
  });
  const reference = await nextReference(db, at);

  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO transactions (reference, status, payment_status, payout_status, sending_branch_id, receiving_branch_id,
        sending_country_id, receiving_country_id, route_id, send_currency, payout_currency, send_amount, commission_amount,
        total_collect_amount, exchange_rate, exchange_rate_id, payout_amount, fee_rule_id, fee_snapshot, rate_snapshot,
        limit_snapshot, created_by_id, created_at, idempotency_key)
     VALUES ($1,'AWAITING_PAYMENT','UNPAID','NOT_READY',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
     RETURNING id`,
    [reference, q.sendingBranch.id, q.receivingBranch.id, q.sendingBranch.countryId, q.receivingBranch.countryId, q.routeId,
      q.sendCurrency, q.payoutCurrency, q.sendAmount.toFixed(), q.commission.toFixed(), q.total.toFixed(), q.rate.toFixed(),
      q.exchangeRateId, q.payoutAmount.toFixed(), q.feeRuleId, JSON.stringify(q.feeSnapshot), JSON.stringify(q.rateSnapshot),
      JSON.stringify(q.limitSnapshot), input.actorId, at, `${input.actorId}:${input.idempotencyKey}`]);
  const id = rows[0].id;

  // The sender's identity document is copied (still encrypted) so the record survives later edits.
  await db.query(
    `INSERT INTO transaction_parties (transaction_id, role, customer_id, full_name, phone, country_id, id_type, id_number_enc)
     SELECT $1, 'SENDER', c.id, c.full_name, c.phone, c.country_id, ci.id_type, ci.id_number_enc
       FROM customers c
       LEFT JOIN LATERAL (SELECT * FROM customer_identifications i WHERE i.customer_id = c.id ORDER BY i.created_at DESC LIMIT 1) ci ON TRUE
      WHERE c.id = $2`, [id, sender.id]);
  // The recipient is kept as a customer (matched by phone and country) so the next transfer to them is one tap.
  const recipientCustomerId = knownRecipientId
    ?? await saveRecipient(db, input.recipient, q.receivingBranch.countryId, input.actorId, input.ipAddress);
  await db.query(
    `INSERT INTO transaction_parties (transaction_id, role, customer_id, full_name, phone, country_id)
     VALUES ($1, 'RECIPIENT', $2, $3, $4, $5)`,
    [id, recipientCustomerId, input.recipient.fullName, input.recipient.phone, q.receivingBranch.countryId]);

  const tx = await loadTx(db, id);
  await recordTxEvent(db, id, 'CREATED', input.actorId, { reference, totalCollectAmount: tx.total_collect_amount });
  await recordAudit(db, { actorId: input.actorId, action: 'transaction.created', entityType: 'transaction', entityId: id,
    after: { reference, sendAmount: tx.send_amount, commission: tx.commission_amount, payoutAmount: tx.payout_amount, feeRuleId: q.feeRuleId, exchangeRateId: q.exchangeRateId },
    ipAddress: input.ipAddress });
  await enqueueOutbox(db, [{ topic: branchTopic(tx.sending_branch_id), eventType: 'transaction.created', payload: eventPayload(tx) }]);
  return tx;
}

// ───────────── Collect ─────────────

export interface CollectResult {
  tx: TxRow;
  payment: { id: string; amount: string; currency: string; cashMovementId: string; recordedById: string; createdAt: Date };
  replayed: boolean;
}

async function loadPayment(db: Queryable, txId: string) {
  const { rows } = await db.query<{ id: string; amount: string; currency: string; cash_movement_id: string; recorded_by_id: string; created_at: Date }>(
    'SELECT * FROM transaction_payments WHERE transaction_id = $1', [txId]);
  const p = rows[0];
  return p ? { id: p.id, amount: p.amount, currency: p.currency.trim(), cashMovementId: p.cash_movement_id, recordedById: p.recorded_by_id, createdAt: p.created_at } : null;
}

async function openCashSession(db: Queryable, userId: string, branchId: string, currency: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM cash_sessions WHERE user_id = $1 AND branch_id = $2 AND currency = $3 AND status = 'OPEN'
      ORDER BY opened_at DESC LIMIT 1`, [userId, branchId, currency]);
  return rows[0]?.id ?? null;
}

/**
 * Records physical cash received for a transfer. ONE database transaction:
 * payment + cash movement (IN) + balanced ledger journal + status FUNDED / payout READY
 * + transaction event + outbox events + audit row. The transaction row is locked FOR UPDATE,
 * so a second collect waits, then sees PAID and returns the original result.
 * `afterFunded` runs inside the same transaction (used to issue the payout code).
 */
export async function collectCash(
  db: Queryable,
  input: { txId: string; amountReceived?: string; actorId: string; ipAddress: string | null; assertAccess: (tx: TxRow) => void },
  afterFunded?: (tx: TxRow) => Promise<void>,
): Promise<CollectResult> {
  let tx = await loadTx(db, input.txId, true);
  input.assertAccess(tx);

  if (tx.payment_status === 'PAID') {
    const payment = await loadPayment(db, tx.id);
    if (payment) return { tx, payment, replayed: true };
  }
  if (tx.status !== 'AWAITING_PAYMENT') {
    throw new AppError(409, 'INVALID_STATE', `Cannot collect cash for a transaction in status ${tx.status}`);
  }
  const total = money(tx.total_collect_amount);
  if (input.amountReceived !== undefined && !money(input.amountReceived).equals(total)) {
    throw new AppError(422, 'AMOUNT_MISMATCH', `Amount received must equal the total to collect (${total.toFixed(tx.send_decimals)})`,
      { expected: total.toFixed(tx.send_decimals), received: input.amountReceived });
  }

  const currency = tx.send_currency.trim();
  const branch = { id: tx.sending_branch_id, code: tx.sending_branch_code };
  const sessionId = await openCashSession(db, input.actorId, branch.id, currency);

  const cm = await db.query<{ id: string }>(
    `INSERT INTO cash_movements (branch_id, cash_session_id, type, direction, currency, amount, transaction_id, created_by_id, idempotency_key)
     VALUES ($1, $2, 'COLLECTION', 'IN', $3, $4, $5, $6, $7) RETURNING id`,
    [branch.id, sessionId, currency, total.toFixed(), tx.id, input.actorId, `collect:${tx.id}`]);
  await db.query(
    `INSERT INTO transaction_payments (transaction_id, branch_id, amount, currency, cash_movement_id, recorded_by_id)
     VALUES ($1, $2, $3, $4, $5, $6)`, [tx.id, branch.id, total.toFixed(), currency, cm.rows[0].id, input.actorId]);

  const [cash, payable, commission] = await Promise.all([
    branchAccount(db, 'CASH', branch, currency),
    branchAccount(db, 'TRANSFERS_PAYABLE', branch, currency),
    branchAccount(db, 'COMMISSION', branch, currency),
  ]);
  const lines: JournalLine[] = [
    { accountId: cash, side: 'DEBIT', amount: total, currency },
    { accountId: payable, side: 'CREDIT', amount: tx.send_amount, currency },
  ];
  if (money(tx.commission_amount).greaterThan(0)) {
    lines.push({ accountId: commission, side: 'CREDIT', amount: tx.commission_amount, currency });
  }
  await postJournal(db, {
    reference: `${tx.reference}-COLLECT`, description: `Cash collected for ${tx.reference}`, transactionId: tx.id,
    createdById: input.actorId, idempotencyKey: `collect:${tx.id}`, lines,
  });

  await db.query(
    `UPDATE transactions SET status = 'FUNDED', payment_status = 'PAID', payout_status = 'READY', funded_at = now(), version = version + 1
      WHERE id = $1`, [tx.id]);
  tx = await loadTx(db, tx.id);
  await recordTxEvent(db, tx.id, 'FUNDED', input.actorId, { amount: total.toFixed(), currency });
  await recordAudit(db, { actorId: input.actorId, action: 'transaction.collected', entityType: 'transaction', entityId: tx.id,
    before: { status: 'AWAITING_PAYMENT' }, after: { status: 'FUNDED', payoutStatus: 'READY', amount: total.toFixed(), currency },
    ipAddress: input.ipAddress });
  if (afterFunded) await afterFunded(tx);
  await enqueueOutbox(db, [
    { topic: branchTopic(tx.sending_branch_id), eventType: 'transaction.funded', payload: eventPayload(tx) },
    { topic: branchTopic(tx.receiving_branch_id), eventType: 'transaction.ready_for_payout', payload: eventPayload(tx) },
  ]);
  return { tx, payment: (await loadPayment(db, tx.id))!, replayed: false };
}

// ───────────── Cancel ─────────────

/** Only unfunded transfers can be cancelled. Funded transfers need a refund flow (not in this MVP). */
export async function cancelTransfer(
  db: Queryable, input: { txId: string; reason: string; actorId: string; ipAddress: string | null; assertAccess: (tx: TxRow) => void },
): Promise<TxRow> {
  let tx = await loadTx(db, input.txId, true);
  input.assertAccess(tx);
  if (tx.status !== 'AWAITING_PAYMENT') throw conflict(`Only transfers awaiting payment can be cancelled (status ${tx.status})`);
  await db.query(`UPDATE transactions SET status = 'CANCELLED', version = version + 1 WHERE id = $1`, [tx.id]);
  tx = await loadTx(db, tx.id);
  await recordTxEvent(db, tx.id, 'CANCELLED', input.actorId, { reason: input.reason });
  await recordAudit(db, { actorId: input.actorId, action: 'transaction.cancelled', entityType: 'transaction', entityId: tx.id,
    before: { status: 'AWAITING_PAYMENT' }, after: { status: 'CANCELLED' }, reason: input.reason, ipAddress: input.ipAddress });
  await enqueueOutbox(db, [{ topic: branchTopic(tx.sending_branch_id), eventType: 'transaction.cancelled', payload: eventPayload(tx) }]);
  return tx;
}
