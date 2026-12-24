import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { auth, closePool } from './helpers.js';
import { type World, buildWorld, fundedTransfer } from './world.js';

const app = createApp();
let w: World;

beforeAll(async () => { w = await buildWorld(app); });
afterAll(closePool);

const wrongCode = (code: string) => String((Number(code) + 1) % 100000).padStart(5, '0');
const verify = (id: string, code: string, token = w.payout['LSK-001']) =>
  request(app).post(`/api/transactions/${id}/verify-payout-code`).set(auth(token)).send({ code });
const pay = (id: string, code: string, token = w.payout['LSK-001']) =>
  request(app).post(`/api/transactions/${id}/payout`).set(auth(token)).send({ code });

describe('payout code verification', () => {
  it('verifies a correct code without marking the transfer paid', async () => {
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    const res = await verify(t.id, t.code);
    expect(res.status).toBe(200);
    expect(res.body.verified).toBe(true);
    const { rows } = await pool.query('SELECT status, payout_status FROM transactions WHERE id = $1', [t.id]);
    expect(rows[0]).toEqual({ status: 'FUNDED', payout_status: 'READY' });
    expect((await pool.query('SELECT 1 FROM transaction_payouts WHERE transaction_id = $1', [t.id])).rowCount).toBe(0);
  });

  it('rejects a wrong code and counts the attempt', async () => {
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    const res = await verify(t.id, wrongCode(t.code));
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INVALID_CODE');
    expect(res.body.error.details.attemptsRemaining).toBe(2);
    const { rows } = await pool.query('SELECT attempts FROM payout_verification_codes WHERE transaction_id = $1', [t.id]);
    expect(rows[0].attempts).toBe(1);
  });

  it('locks verification after the configured number of wrong attempts, even for the right code', async () => {
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    await verify(t.id, wrongCode(t.code));
    await verify(t.id, wrongCode(t.code));
    const third = await verify(t.id, wrongCode(t.code));
    expect(third.status).toBe(423);
    expect(third.body.error.code).toBe('CODE_LOCKED');
    const right = await pay(t.id, t.code);
    expect(right.status).toBe(423);
    // A resend cannot be used to escape the lockout.
    const resend = await request(app).post(`/api/transactions/${t.id}/payout-code`).set(auth(w.payout['LSK-001'])).send({});
    expect(resend.status).toBe(423);
    // Once the lockout passes, the right code works.
    await pool.query("UPDATE payout_verification_codes SET locked_until = now() - interval '1 second' WHERE transaction_id = $1", [t.id]);
    expect((await pay(t.id, t.code)).status).toBe(201);
  });

  it('rejects an expired code', async () => {
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    await pool.query("UPDATE payout_verification_codes SET issued_at = now() - interval '2 days', expires_at = now() - interval '1 second' WHERE transaction_id = $1", [t.id]);
    const res = await pay(t.id, t.code);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('CODE_EXPIRED');
  });

  it('a resend supersedes the previous code', async () => {
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    const resend = await request(app).post(`/api/transactions/${t.id}/payout-code`).set(auth(w.cashier['HRE-001'])).send({});
    expect(resend.status).toBe(201);
    const newCode = resend.body.devPayoutCode as string;
    if (newCode !== t.code) {
      expect((await verify(t.id, t.code)).status).toBe(422);
    }
    const codes = await pool.query('SELECT superseded_by_id, revoked_at FROM payout_verification_codes WHERE transaction_id = $1 ORDER BY issued_at', [t.id]);
    expect(codes.rows[0].superseded_by_id).toBe(resend.body.codeId);
    expect((await pay(t.id, newCode)).status).toBe(201);
  });

  it('enforces the resend limit from settings', async () => {
    await request(app).put('/api/admin/settings/verification.maxResends').set(auth(w.admin)).send({ value: 1, reason: 'test' });
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    expect((await request(app).post(`/api/transactions/${t.id}/payout-code`).set(auth(w.cashier['HRE-001'])).send({})).status).toBe(201);
    const second = await request(app).post(`/api/transactions/${t.id}/payout-code`).set(auth(w.cashier['HRE-001'])).send({});
    expect(second.status).toBe(429);
    await request(app).put('/api/admin/settings/verification.maxResends').set(auth(w.admin)).send({ value: 3, reason: 'test' });
  });

  it('snapshots verification settings on the code', async () => {
    await request(app).put('/api/admin/settings/verification.maxAttempts').set(auth(w.admin)).send({ value: 5, reason: 'test' });
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    await request(app).put('/api/admin/settings/verification.maxAttempts').set(auth(w.admin)).send({ value: 3, reason: 'test' });
    const res = await verify(t.id, wrongCode(t.code));
    expect(res.body.error.details.attemptsRemaining).toBe(4);
  });
});

describe('payout', () => {
  it('pays out with a valid code, writing cash, ledger, obligation, events and outbox', async () => {
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001', '100.00');
    const res = await pay(t.id, t.code);
    expect(res.status).toBe(201);
    expect(res.body.transaction.status).toBe('PAID_OUT');
    expect(res.body.transaction.payoutStatus).toBe('PAID');
    expect(res.body.payout.amount).toBe('100.00');

    const cm = await pool.query("SELECT direction, amount::text, currency FROM cash_movements WHERE transaction_id = $1 AND type = 'PAYOUT'", [t.id]);
    expect(cm.rows).toEqual([{ direction: 'OUT', amount: '100.000000', currency: 'USD' }]);
    const code = await pool.query('SELECT used_at FROM payout_verification_codes WHERE transaction_id = $1', [t.id]);
    expect(code.rows[0].used_at).not.toBeNull();
    const events = await pool.query('SELECT type FROM transaction_events WHERE transaction_id = $1 ORDER BY seq', [t.id]);
    expect(events.rows.map((r) => r.type)).toEqual(['CREATED', 'FUNDED', 'PAYOUT_CODE_ISSUED', 'PAID_OUT']);
    const outbox = await pool.query("SELECT count(*)::int AS n FROM outbox_events WHERE event_type = 'transaction.paid_out' AND payload->>'transactionId' = $1", [t.id]);
    expect(outbox.rows[0].n).toBe(2);
  });

  it('refuses a reused code: the transfer is already paid', async () => {
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    expect((await pay(t.id, t.code)).status).toBe(201);
    const again = await pay(t.id, t.code);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_PAID');
  });

  it('a wrong code at payout counts as an attempt and pays nothing', async () => {
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    const res = await pay(t.id, wrongCode(t.code));
    expect(res.status).toBe(422);
    expect((await pool.query('SELECT 1 FROM transaction_payouts WHERE transaction_id = $1', [t.id])).rowCount).toBe(0);
    const { rows } = await pool.query('SELECT attempts FROM payout_verification_codes WHERE transaction_id = $1', [t.id]);
    expect(rows[0].attempts).toBe(1);
  });

  it('exactly one of several concurrent payouts succeeds', async () => {
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    const results = await Promise.all(Array.from({ length: 5 }, () => pay(t.id, t.code)));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409]);
    const p = await pool.query('SELECT count(*)::int AS n FROM transaction_payouts WHERE transaction_id = $1', [t.id]);
    expect(p.rows[0].n).toBe(1);
    const cm = await pool.query("SELECT count(*)::int AS n FROM cash_movements WHERE transaction_id = $1 AND direction = 'OUT'", [t.id]);
    expect(cm.rows[0].n).toBe(1);
  });

  it('refuses payout by an officer of another branch, and by a cashier', async () => {
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    expect((await pay(t.id, t.code, w.payout['DSM-001'])).status).toBe(403);
    expect((await pay(t.id, t.code, w.cashier['LSK-001'])).status).toBe(403);
  });

  it('refuses payout of an unfunded transfer', async () => {
    const created = await request(app).post('/api/transactions').set(auth(w.cashier['HRE-001'])).set('Idempotency-Key', crypto.randomUUID()).send({
      sendingBranchId: w.branch['HRE-001'], receivingBranchId: w.branch['LSK-001'], sendAmount: '5.00',
      senderCustomerId: w.customer['HRE-001'], recipient: { fullName: 'R P', phone: '+260971234567' },
    });
    const res = await pay(created.body.id, '12345');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NOT_READY_FOR_PAYOUT');
  });

  it('shows the full history on the transaction detail without exposing code hashes', async () => {
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    await pay(t.id, t.code);
    const res = await request(app).get(`/api/transactions/${t.id}`).set(auth(w.payout['LSK-001']));
    expect(res.status).toBe(200);
    expect(res.body.payout.amount).toBe('100.000000');
    expect(res.body.payoutCodes[0].usedAt).not.toBeNull();
    expect(JSON.stringify(res.body)).not.toContain('code_hash');
    // A branch with no part in the transfer cannot see it.
    expect((await request(app).get(`/api/transactions/${t.id}`).set(auth(w.payout['DSM-001']))).status).toBe(403);
  });
});
