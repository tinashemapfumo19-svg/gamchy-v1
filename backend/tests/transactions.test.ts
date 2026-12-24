import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { auth, closePool } from './helpers.js';
import { BRANCHES, type BranchCode, type World, buildWorld, createCustomer, createTransfer, fundedTransfer, nextPhone } from './world.js';

const app = createApp();
let w: World;

beforeAll(async () => { w = await buildWorld(app); });
afterAll(closePool);

/** Net of debits minus credits per currency over the whole ledger must be zero. */
async function ledgerImbalances() {
  const { rows } = await pool.query<{ currency: string; net: string }>(
    `SELECT currency, SUM(CASE WHEN side = 'DEBIT' THEN amount ELSE -amount END)::text AS net
       FROM ledger_entries GROUP BY currency HAVING SUM(CASE WHEN side = 'DEBIT' THEN amount ELSE -amount END) <> 0`);
  return rows;
}

describe('customers', () => {
  it('stores identity numbers encrypted and returns them masked', async () => {
    const res = await request(app).post('/api/customers').set(auth(w.cashier['HRE-001'])).send({
      fullName: 'Tendai Moyo', phone: '+263771111111', countryCode: 'ZW', whatsappOptIn: true,
      identification: { idType: 'NATIONAL_ID', idNumber: '63-123456A-78' },
    });
    expect(res.status).toBe(201);
    expect(res.body.identification.idNumberMasked).toMatch(/^\*+-78$/);
    expect(res.body.whatsappOptIn).toBe(true);
    const { rows } = await pool.query('SELECT id_number_enc FROM customer_identifications WHERE customer_id = $1', [res.body.id]);
    expect(rows[0].id_number_enc).not.toContain('123456');
    const audit = await pool.query("SELECT after::text AS a FROM audit_logs WHERE action = 'customer.created' AND entity_id = $1", [res.body.id]);
    expect(audit.rows[0].a).not.toContain('123456');
  });

  it('finds customers by phone and by identity number without decrypting', async () => {
    const byPhone = await request(app).get('/api/customers?phone=%2B263771111111').set(auth(w.cashier['HRE-001']));
    expect(byPhone.body.customers).toHaveLength(1);
    const byId = await request(app).get('/api/customers').query({ idType: 'NATIONAL_ID', idNumber: '63 123456a 78' }).set(auth(w.cashier['HRE-001']));
    expect(byId.body.customers[0].fullName).toBe('Tendai Moyo');
  });

  it('rejects duplicate phone numbers and duplicate identity documents', async () => {
    const dupPhone = await request(app).post('/api/customers').set(auth(w.cashier['HRE-001']))
      .send({ fullName: 'Someone Else', phone: '+263771111111', countryCode: 'ZW' });
    expect(dupPhone.status).toBe(409);
    expect(dupPhone.body.error.code).toBe('CUSTOMER_EXISTS');
    const dupId = await request(app).post('/api/customers').set(auth(w.cashier['HRE-001'])).send({
      fullName: 'Someone Else', phone: '+263772222222', countryCode: 'ZW',
      identification: { idType: 'NATIONAL_ID', idNumber: '63123456A78' },
    });
    expect(dupId.status).toBe(409);
    expect(dupId.body.error.code).toBe('DUPLICATE_IDENTIFICATION');
  });
});

describe('transaction creation', () => {
  it('requires an Idempotency-Key header', async () => {
    const res = await request(app).post('/api/transactions').set(auth(w.cashier['HRE-001'])).send({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('calculates fee and payout on the server and stores snapshots', async () => {
    const res = await createTransfer(app, w, 'HRE-001', 'LSK-001', '100.00');
    expect(res.status).toBe(201);
    expect(res.body.reference).toMatch(/^GAM-\d{8}-\d{4}$/);
    expect(res.body.status).toBe('AWAITING_PAYMENT');
    expect(res.body.sendCurrency).toBe('USD');
    expect(res.body.payoutCurrency).toBe('USD');
    expect(res.body.commissionAmount).toBe('3.00');
    expect(res.body.totalCollectAmount).toBe('103.00');
    expect(res.body.payoutAmount).toBe('100.00'); // the recipient receives exactly what was sent, in US dollars
    expect(res.body.feeSnapshot.name).toBe('Default commission');
    expect(res.body.feeSnapshot.percentage).toBe('0.030000');
    expect(res.body.rateSnapshot).toMatchObject({ sameCurrency: true, rate: '1' });
    expect(res.body.sender.customerId).toBe(w.customer['HRE-001']);
  });

  it('ignores any fee or payout amount sent by the client', async () => {
    const res = await request(app).post('/api/transactions').set(auth(w.cashier['HRE-001'])).set('Idempotency-Key', randomUUID()).send({
      sendingBranchId: w.branch['HRE-001'], receivingBranchId: w.branch['LSK-001'], sendAmount: '100.00',
      senderCustomerId: w.customer['HRE-001'], recipient: { fullName: 'R P', phone: nextPhone('ZM') },
      commissionAmount: '0.00', payoutAmount: '999999',
    });
    expect(res.body.commissionAmount).toBe('3.00');
    expect(res.body.payoutAmount).toBe('100.00');
  });

  it('numbers references sequentially per day', async () => {
    const a = await createTransfer(app, w, 'HRE-001', 'DSM-001');
    const b = await createTransfer(app, w, 'HRE-001', 'DSM-001');
    const n = (ref: string) => Number(ref.slice(-4));
    expect(n(b.body.reference)).toBe(n(a.body.reference) + 1);
  });

  it('replays the original transaction for a repeated Idempotency-Key', async () => {
    const key = randomUUID();
    const first = await createTransfer(app, w, 'HRE-001', 'LSK-001', '50.00', key);
    const before = await pool.query('SELECT count(*)::int AS n FROM transactions');
    const second = await request(app).post('/api/transactions').set(auth(w.cashier['HRE-001'])).set('Idempotency-Key', key).send({
      sendingBranchId: w.branch['HRE-001'], receivingBranchId: w.branch['LSK-001'], sendAmount: '50.00',
      senderCustomerId: w.customer['HRE-001'], recipient: first.body.recipient && { fullName: 'Recipient Person', phone: first.body.recipient.phone },
    });
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.id).toBe(first.body.id);
    const after = await pool.query('SELECT count(*)::int AS n FROM transactions');
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it('creates exactly one transaction when the same key is sent concurrently', async () => {
    const key = randomUUID();
    const body = {
      sendingBranchId: w.branch['HRE-001'], receivingBranchId: w.branch['LSK-001'], sendAmount: '75.00',
      senderCustomerId: w.customer['HRE-001'], recipient: { fullName: 'Same Person', phone: '+260970000001' },
    };
    const send = () => request(app).post('/api/transactions').set(auth(w.cashier['HRE-001'])).set('Idempotency-Key', key).send(body);
    const [a, b] = await Promise.all([send(), send()]);
    expect(a.body.id).toBe(b.body.id);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM transactions WHERE send_amount = 75");
    expect(rows[0].n).toBe(1);
  });

  it('rejects reuse of a key with a different request', async () => {
    const key = randomUUID();
    await createTransfer(app, w, 'HRE-001', 'LSK-001', '20.00', key);
    const reused = await createTransfer(app, w, 'HRE-001', 'LSK-001', '21.00', key);
    expect(reused.status).toBe(422);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('refuses a cashier acting for a branch they are not assigned to', async () => {
    const res = await request(app).post('/api/transactions').set(auth(w.cashier['LSK-001'])).set('Idempotency-Key', randomUUID()).send({
      sendingBranchId: w.branch['HRE-001'], receivingBranchId: w.branch['DSM-001'], sendAmount: '10.00',
      senderCustomerId: w.customer['HRE-001'], recipient: { fullName: 'R P', phone: nextPhone('TZ') },
    });
    expect(res.status).toBe(403);
  });

  it('rejects amounts with more decimals than the currency allows, and numeric JSON amounts', async () => {
    expect((await createTransfer(app, w, 'HRE-001', 'LSK-001', '10.005')).status).toBe(400);
    const numeric = await request(app).post('/api/transactions').set(auth(w.cashier['HRE-001'])).set('Idempotency-Key', randomUUID()).send({
      sendingBranchId: w.branch['HRE-001'], receivingBranchId: w.branch['LSK-001'], sendAmount: 10.5,
      senderCustomerId: w.customer['HRE-001'], recipient: { fullName: 'R P', phone: nextPhone('ZM') },
    });
    expect(numeric.status).toBe(400);
  });

  it('quotes without creating anything', async () => {
    const before = await pool.query('SELECT count(*)::int AS n FROM transactions');
    const q = await request(app).post('/api/transactions/quote').set(auth(w.cashier['LSK-001']))
      .send({ sendingBranchId: w.branch['LSK-001'], receivingBranchId: w.branch['DSM-001'], sendAmount: '1000.00' });
    expect(q.status).toBe(200);
    expect(q.body.commissionAmount).toBe('30.00');
    expect(q.body.payoutAmount).toBe('1000.00');
    const after = await pool.query('SELECT count(*)::int AS n FROM transactions');
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });
});

describe('configuration-dependent refusals', () => {
  it('refuses a branch that does not work in US dollars, in either direction', async () => {
    await pool.query("INSERT INTO currencies (code, name) VALUES ('TZS', 'Tanzanian Shilling') ON CONFLICT DO NOTHING");
    await pool.query("UPDATE branches SET currency_code = 'TZS' WHERE code = 'DSM-001'");
    try {
      for (const [from, to] of [['DSM-001', 'HRE-001'], ['HRE-001', 'DSM-001']] as const) {
        const res = await createTransfer(app, w, from, to, '100.00');
        expect(res.status).toBe(422);
        expect(res.body.error.code).toBe('BRANCH_CURRENCY_MISMATCH');
      }
    } finally {
      await pool.query("UPDATE branches SET currency_code = 'USD' WHERE code = 'DSM-001'");
    }
  });

  it('the database refuses a transfer that converts currencies', async () => {
    const t = await createTransfer(app, w, 'HRE-001', 'LSK-001', '10.00');
    await pool.query("INSERT INTO currencies (code, name) VALUES ('ZMW', 'Zambian Kwacha') ON CONFLICT DO NOTHING");
    await expect(pool.query("UPDATE transactions SET payout_currency = 'ZMW' WHERE id = $1", [t.body.id])).rejects.toThrow(/transactions_single_currency/);
  });

  it('refuses when the route is inactive', async () => {
    const routes = await request(app).get('/api/admin/routes').set(auth(w.admin));
    const r = routes.body.routes.find((x: { sendingCountryCode: string; receivingCountryCode: string }) => x.sendingCountryCode === 'ZM' && x.receivingCountryCode === 'TZ');
    await request(app).patch(`/api/admin/routes/${r.id}`).set(auth(w.admin)).send({ active: false, reason: 'pause' });
    const res = await createTransfer(app, w, 'LSK-001', 'DSM-001', '100.00');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('ROUTE_NOT_AVAILABLE');
    await request(app).patch(`/api/admin/routes/${r.id}`).set(auth(w.admin)).send({ active: true, reason: 'resume' });
  });

  it('applies route-specific and category-specific fee rules', async () => {
    const routes = await request(app).get('/api/admin/routes').set(auth(w.admin));
    const r = routes.body.routes.find((x: { sendingCountryCode: string; receivingCountryCode: string }) => x.sendingCountryCode === 'ZW' && x.receivingCountryCode === 'TZ');
    await request(app).post('/api/admin/fees').set(auth(w.admin)).send({ name: 'ZW→TZ promo', routeId: r.id, percentage: '0.01', fixedFee: '1.00', reason: 'promo' });
    const res = await createTransfer(app, w, 'HRE-001', 'DSM-001', '200.00');
    expect(res.body.commissionAmount).toBe('3.00'); // 1% of 200 + 1.00
    expect(res.body.feeSnapshot.name).toBe('ZW→TZ promo');

    const vip = await createCustomer(app, w.cashier['HRE-001'], 'ZW', { category: 'VIP' });
    await request(app).post('/api/admin/fees').set(auth(w.admin)).send({ name: 'VIP', customerCategory: 'VIP', percentage: '0', fixedFee: '0.50', priority: 10, reason: 'vip' });
    const vipTx = await request(app).post('/api/transactions').set(auth(w.cashier['HRE-001'])).set('Idempotency-Key', randomUUID()).send({
      sendingBranchId: w.branch['HRE-001'], receivingBranchId: w.branch['LSK-001'], sendAmount: '500.00', senderCustomerId: vip,
      recipient: { fullName: 'R P', phone: nextPhone('ZM') },
    });
    expect(vipTx.body.commissionAmount).toBe('0.50');
  });

  it('enforces per-transaction and daily limits', async () => {
    const max = await request(app).post('/api/admin/limits').set(auth(w.admin)).send({ scope: 'BRANCH', scopeRef: 'LSK-001', currency: 'USD', maxAmount: '5000', reason: 'cap' });
    expect(max.status).toBe(201);
    const over = await createTransfer(app, w, 'LSK-001', 'HRE-001', '5000.01');
    expect(over.status).toBe(422);
    expect(over.body.error.code).toBe('LIMIT_EXCEEDED');
    expect((await createTransfer(app, w, 'LSK-001', 'HRE-001', '5000.00')).status).toBe(201);

    const lskCustomer = await createCustomer(app, w.cashier['LSK-001'], 'ZM');
    await request(app).post('/api/admin/limits').set(auth(w.admin)).send({ scope: 'CUSTOMER', scopeRef: lskCustomer, currency: 'USD', dailySendLimit: '1500', reason: 'kyc tier 1' });
    const send = (amount: string) => request(app).post('/api/transactions').set(auth(w.cashier['LSK-001'])).set('Idempotency-Key', randomUUID()).send({
      sendingBranchId: w.branch['LSK-001'], receivingBranchId: w.branch['HRE-001'], sendAmount: amount, senderCustomerId: lskCustomer,
      recipient: { fullName: 'R P', phone: nextPhone('ZW') },
    });
    expect((await send('1000.00')).status).toBe(201);
    const second = await send('600.00');
    expect(second.status).toBe(422);
    expect(second.body.error.details.usedToday).toBe('1000.000000');
    expect((await send('500.00')).status).toBe(201);
  });
});

describe('fee history', () => {
  it('changing the fee does not alter an existing transaction snapshot', async () => {
    const tx = await createTransfer(app, w, 'DSM-001', 'LSK-001', '100000.00');
    expect(tx.body.commissionAmount).toBe('3000.00');

    const fees = await request(app).get('/api/admin/fees').set(auth(w.admin));
    const def = fees.body.fees.find((f: { name: string }) => f.name === 'Default commission');
    const patched = await request(app).patch(`/api/admin/fees/${def.id}`).set(auth(w.admin)).send({ percentage: '0.05', reason: 'price rise' });
    expect(patched.status).toBe(200);

    const after = await request(app).get(`/api/transactions/${tx.body.id}`).set(auth(w.cashier['DSM-001']));
    expect(after.body.commissionAmount).toBe('3000.00');
    expect(after.body.feeSnapshot.percentage).toBe('0.030000');
    expect(after.body.feeSnapshot.id).toBe(def.id);

    const fresh = await createTransfer(app, w, 'DSM-001', 'LSK-001', '100000.00');
    expect(fresh.body.commissionAmount).toBe('5000.00');
    await request(app).patch(`/api/admin/fees/${patched.body.current.id}`).set(auth(w.admin)).send({ percentage: '0.03', reason: 'revert' });
  });
});

describe('cash collection', () => {
  it('funds the transfer atomically: payment, cash, ledger, status, event, outbox, audit, notification', async () => {
    const created = await createTransfer(app, w, 'HRE-001', 'LSK-001', '100.00');
    const res = await request(app).post(`/api/transactions/${created.body.id}/collect`).set(auth(w.cashier['HRE-001'])).send({ amountReceived: '103.00' });
    expect(res.status).toBe(201);
    expect(res.body.transaction.status).toBe('FUNDED');
    expect(res.body.transaction.paymentStatus).toBe('PAID');
    expect(res.body.transaction.payoutStatus).toBe('READY');
    expect(res.body.devPayoutCode).toMatch(/^\d{5}$/);

    const id = created.body.id;
    const q = (sql: string) => pool.query(sql, [id]);
    expect((await q('SELECT 1 FROM transaction_payments WHERE transaction_id = $1')).rowCount).toBe(1);
    const cm = await q("SELECT direction, amount::text, currency FROM cash_movements WHERE transaction_id = $1");
    expect(cm.rows).toEqual([{ direction: 'IN', amount: '103.000000', currency: 'USD' }]);
    const entries = await q(`SELECT a.code, e.side, e.amount::text FROM ledger_entries e JOIN accounts a ON a.id = e.account_id
                               JOIN ledger_transactions l ON l.id = e.ledger_transaction_id WHERE l.transaction_id = $1 ORDER BY e.side, a.code`);
    expect(entries.rows).toEqual([
      { code: 'CASH:HRE-001:USD', side: 'DEBIT', amount: '103.000000' },
      { code: 'COMMISSION:HRE-001:USD', side: 'CREDIT', amount: '3.000000' },
      { code: 'TRANSFERS_PAYABLE:HRE-001:USD', side: 'CREDIT', amount: '100.000000' },
    ]);
    const events = await q('SELECT type FROM transaction_events WHERE transaction_id = $1 ORDER BY seq');
    expect(events.rows.map((r) => r.type)).toEqual(['CREATED', 'FUNDED', 'PAYOUT_CODE_ISSUED']);
    const outbox = await pool.query("SELECT topic, event_type FROM outbox_events WHERE payload->>'transactionId' = $1 ORDER BY seq", [id]);
    expect(outbox.rows.map((r) => r.event_type)).toEqual(['transaction.created', 'transaction.funded', 'transaction.ready_for_payout']);
    expect(outbox.rows[2].topic).toBe(`branch:${w.branch['LSK-001']}`);
    expect((await q("SELECT 1 FROM audit_logs WHERE action = 'transaction.collected' AND entity_id = $1::text")).rowCount).toBe(1);

    const n = await q('SELECT template_key, status, secret_enc, payload::text FROM notification_logs WHERE transaction_id = $1');
    expect(n.rows[0].template_key).toBe('RECIPIENT_PAYOUT_READY');
    expect(n.rows[0].status).toBe('PENDING');
    expect(n.rows[0].secret_enc).not.toContain(res.body.devPayoutCode);
    expect(n.rows[0].payload).not.toContain(res.body.devPayoutCode);
    const codes = await q('SELECT code_hash FROM payout_verification_codes WHERE transaction_id = $1');
    expect(codes.rows[0].code_hash).not.toContain(res.body.devPayoutCode);
    expect(await ledgerImbalances()).toEqual([]);
  });

  it('returns the original result for a duplicate collect and records one payment', async () => {
    const created = await createTransfer(app, w, 'HRE-001', 'LSK-001', '40.00');
    const first = await request(app).post(`/api/transactions/${created.body.id}/collect`).set(auth(w.cashier['HRE-001'])).send({});
    const second = await request(app).post(`/api/transactions/${created.body.id}/collect`).set(auth(w.cashier['HRE-001'])).send({});
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.payment.id).toBe(first.body.payment.id);
    expect(second.body.devPayoutCode).toBeUndefined();
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM cash_movements WHERE transaction_id = $1', [created.body.id]);
    expect(rows[0].n).toBe(1);
  });

  it('records one payment when two collects race', async () => {
    const created = await createTransfer(app, w, 'HRE-001', 'LSK-001', '41.00');
    const go = () => request(app).post(`/api/transactions/${created.body.id}/collect`).set(auth(w.cashier['HRE-001'])).send({});
    const results = await Promise.all([go(), go(), go()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM ledger_transactions WHERE transaction_id = $1', [created.body.id]);
    expect(rows[0].n).toBe(1);
  });

  it('rejects a wrong amount received and leaves nothing behind', async () => {
    const created = await createTransfer(app, w, 'HRE-001', 'LSK-001', '10.00');
    const res = await request(app).post(`/api/transactions/${created.body.id}/collect`).set(auth(w.cashier['HRE-001'])).send({ amountReceived: '10.00' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('AMOUNT_MISMATCH');
    const { rows } = await pool.query('SELECT status FROM transactions WHERE id = $1', [created.body.id]);
    expect(rows[0].status).toBe('AWAITING_PAYMENT');
    expect((await pool.query('SELECT 1 FROM cash_movements WHERE transaction_id = $1', [created.body.id])).rowCount).toBe(0);
  });

  it('refuses collection by a cashier of another branch', async () => {
    const created = await createTransfer(app, w, 'HRE-001', 'LSK-001', '10.00');
    const res = await request(app).post(`/api/transactions/${created.body.id}/collect`).set(auth(w.cashier['LSK-001'])).send({});
    expect(res.status).toBe(403);
  });

  it('cancels an unfunded transfer but not a funded one', async () => {
    const created = await createTransfer(app, w, 'HRE-001', 'LSK-001', '10.00');
    const ok = await request(app).post(`/api/transactions/${created.body.id}/cancel`).set(auth(w.cashier['HRE-001'])).send({ reason: 'Customer changed mind' });
    expect(ok.body.status).toBe('CANCELLED');
    expect((await request(app).post(`/api/transactions/${created.body.id}/collect`).set(auth(w.cashier['HRE-001'])).send({})).status).toBe(409);
    const funded = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    expect((await request(app).post(`/api/transactions/${funded.id}/cancel`).set(auth(w.cashier['HRE-001'])).send({ reason: 'too late' })).status).toBe(409);
  });
});

describe('finding a sender by name', () => {
  const find = (name: string) => request(app).get('/api/customers').query({ name }).set(auth(w.cashier['HRE-001']));
  const sendFrom = (sender: string) => request(app).post('/api/transactions').set(auth(w.cashier['HRE-001'])).set('Idempotency-Key', randomUUID())
    .send({ sendingBranchId: w.branch['HRE-001'], receivingBranchId: w.branch['LSK-001'], sendAmount: '10.00', senderCustomerId: sender,
      recipient: { fullName: 'Any Recipient', phone: nextPhone('ZM') } });

  it('matches part of the name, any word order, any case, and puts frequent senders first', async () => {
    const rare = await createCustomer(app, w.cashier['HRE-001'], 'ZW', { fullName: 'Tafadzwa Zvobgo' });
    const regular = await createCustomer(app, w.cashier['HRE-001'], 'ZW', { fullName: 'Tafara Zvobgo' });
    await sendFrom(rare);
    for (let i = 0; i < 3; i++) await sendFrom(regular);

    const res = await find('zvob TAFA');
    expect(res.status).toBe(200);
    expect(res.body.customers.map((c: { id: string }) => c.id)).toEqual([regular, rare]);
    expect(res.body.customers[0]).toMatchObject({ fullName: 'Tafara Zvobgo', sentTransfers: 3 });
    expect(res.body.customers[0].lastSentAt).toEqual(expect.any(String));
    expect((await find('Tafadzwa zvobgo')).body.customers.map((c: { id: string }) => c.id)).toEqual([rare]);
  });

  it('treats % and _ as ordinary characters and needs at least 2 letters', async () => {
    expect((await find('%%')).body.customers).toEqual([]);
    expect((await find('__')).body.customers).toEqual([]);
    const short = await find('a');
    expect(short.status).toBe(400);
  });
});

describe('saved recipients for repeat transfers', () => {
  const send = (to: BranchCode, fullName: string, phone: string, sender = w.customer['HRE-001']) =>
    request(app).post('/api/transactions').set(auth(w.cashier['HRE-001'])).set('Idempotency-Key', randomUUID()).send({
      sendingBranchId: w.branch['HRE-001'], receivingBranchId: w.branch[to], sendAmount: '20.00', senderCustomerId: sender,
      recipient: { fullName, phone },
    });

  it('saves a new recipient as a customer once, and links later transfers to them', async () => {
    const sender = await createCustomer(app, w.cashier['HRE-001'], 'ZW');
    const phone = nextPhone('ZM');
    const first = await send('LSK-001', 'Mwape Phiri', phone, sender);
    const second = await send('LSK-001', 'Mwape Phiri', phone, sender);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const saved = await pool.query<{ id: string; full_name: string }>(
      "SELECT c.id, c.full_name FROM customers c JOIN countries co ON co.id = c.country_id WHERE c.phone = $1 AND co.code = 'ZM'", [phone]);
    expect(saved.rows).toHaveLength(1);
    expect(saved.rows[0].full_name).toBe('Mwape Phiri');
    expect(first.body.recipient.customerId).toBe(saved.rows[0].id);
    expect(second.body.recipient.customerId).toBe(saved.rows[0].id);
    const audit = await pool.query("SELECT 1 FROM audit_logs WHERE action = 'customer.created' AND entity_id = $1", [saved.rows[0].id]);
    expect(audit.rowCount).toBe(1);
  });

  it("lists a sender's recipients, most recent first, with the latest name and branch, leaving out cancelled transfers", async () => {
    const sender = await createCustomer(app, w.cashier['HRE-001'], 'ZW');
    const mwape = nextPhone('ZM');
    const neema = nextPhone('TZ');
    const asha = nextPhone('TZ');
    await send('LSK-001', 'Mwape Phiri', mwape, sender);
    await send('LSK-001', 'Mwape B. Phiri', mwape, sender); // name corrected on the second transfer
    await send('DSM-001', 'Neema Mushi', neema, sender);
    const cancelled = await send('DSM-001', 'Asha Juma', asha, sender);
    await request(app).post(`/api/transactions/${cancelled.body.id}/cancel`).set(auth(w.cashier['HRE-001'])).send({ reason: 'Wrong person' });
    await send('LSK-001', 'Someone Else', nextPhone('ZM')); // another sender's recipient

    const res = await request(app).get(`/api/customers/${sender}/recipients`).set(auth(w.cashier['HRE-001']));
    expect(res.status).toBe(200);
    expect(res.body.recipients).toEqual([
      expect.objectContaining({ fullName: 'Neema Mushi', phone: neema, countryCode: 'TZ', lastBranchId: w.branch['DSM-001'], lastBranchName: 'Dar es Salaam Branch', transfers: 1 }),
      expect.objectContaining({ fullName: 'Mwape B. Phiri', phone: mwape, countryCode: 'ZM', lastBranchId: w.branch['LSK-001'], transfers: 2 }),
    ]);
    expect(res.body.recipients[0].customerId).toEqual(expect.any(String));
  });

  it('refuses an unknown customer and a signed-out request', async () => {
    expect((await request(app).get(`/api/customers/${randomUUID()}/recipients`).set(auth(w.cashier['HRE-001']))).status).toBe(404);
    expect((await request(app).get(`/api/customers/${w.customer['HRE-001']}/recipients`)).status).toBe(401);
  });
});

describe('six transfer directions end to end', () => {
  const pairs: Array<[BranchCode, BranchCode]> = [];
  for (const s of BRANCHES) for (const r of BRANCHES) if (s !== r) pairs.push([s, r]);

  for (const [from, to] of pairs) {
    it(`${from} → ${to}`, async () => {
      const amount = '250.00';
      const funded = await fundedTransfer(app, w, from, to, amount);
      expect(funded.transaction.sendCurrency).toBe('USD');
      expect(funded.transaction.payoutCurrency).toBe('USD');
      expect(funded.transaction.payoutAmount).toBe(amount);

      const incoming = await request(app).get('/api/transactions/incoming').set(auth(w.payout[to]));
      expect(incoming.body.transactions.map((t: { id: string }) => t.id)).toContain(funded.id);

      const paid = await request(app).post(`/api/transactions/${funded.id}/payout`).set(auth(w.payout[to])).send({ code: funded.code });
      expect(paid.status).toBe(201);
      expect(paid.body.transaction.status).toBe('PAID_OUT');
      expect(paid.body.payout.currency).toBe('USD');

      const ob = await pool.query('SELECT debtor_branch_id, creditor_branch_id, currency, amount::text FROM branch_obligations WHERE transaction_id = $1', [funded.id]);
      expect(ob.rows[0]).toEqual({ debtor_branch_id: w.branch[to], creditor_branch_id: w.branch[from], currency: 'USD', amount: '250.000000' });
      expect(await ledgerImbalances()).toEqual([]);
    });
  }
});

describe('ledger integrity', () => {
  it('the database refuses an unbalanced journal at commit', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const acct = await client.query<{ id: string }>("SELECT id FROM accounts WHERE code = 'CASH:HRE-001:USD'");
      const lt = await client.query<{ id: string }>("INSERT INTO ledger_transactions (reference, description) VALUES ('BAD-1', 'unbalanced') RETURNING id");
      await client.query("INSERT INTO ledger_entries (ledger_transaction_id, account_id, side, amount, currency) VALUES ($1, $2, 'DEBIT', 5, 'USD')",
        [lt.rows[0].id, acct.rows[0].id]);
      await expect(client.query('COMMIT')).rejects.toThrow(/unbalanced/);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });

  it('the database refuses an entry whose currency differs from its account', async () => {
    await pool.query("INSERT INTO currencies (code, name) VALUES ('ZMW', 'Zambian Kwacha') ON CONFLICT DO NOTHING");
    const acct = await pool.query<{ id: string }>("SELECT id FROM accounts WHERE code = 'CASH:HRE-001:USD'");
    const lt = await pool.query<{ id: string }>("SELECT id FROM ledger_transactions LIMIT 1");
    await expect(pool.query("INSERT INTO ledger_entries (ledger_transaction_id, account_id, side, amount, currency) VALUES ($1, $2, 'DEBIT', 5, 'ZMW')",
      [lt.rows[0].id, acct.rows[0].id])).rejects.toThrow(/does not match/);
  });
});
