import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { assertBalanced, UnbalancedJournalError } from '../src/ledger/ledger.js';
import { auth, closePool } from './helpers.js';
import { type World, buildWorld, fundedTransfer } from './world.js';

const app = createApp();
let w: World;

beforeAll(async () => { w = await buildWorld(app); });
afterAll(closePool);

describe('assertBalanced', () => {
  const line = (side: 'DEBIT' | 'CREDIT', amount: string, currency = 'USD') => ({ accountId: 'a', side, amount, currency });
  it('accepts a balanced journal', () => expect(() => assertBalanced([line('DEBIT', '10.50'), line('CREDIT', '10.5')])).not.toThrow());
  it('rejects an unbalanced journal', () => expect(() => assertBalanced([line('DEBIT', '10'), line('CREDIT', '9.99')])).toThrow(UnbalancedJournalError));
  it('never nets across currencies', () => expect(() => assertBalanced([line('DEBIT', '10', 'USD'), line('CREDIT', '10', 'ZMW')])).toThrow(UnbalancedJournalError));
  it('rejects single-line, zero and negative entries', () => {
    expect(() => assertBalanced([line('DEBIT', '0')])).toThrow();
    expect(() => assertBalanced([line('DEBIT', '0'), line('CREDIT', '0')])).toThrow(/positive/);
    expect(() => assertBalanced([line('DEBIT', '-5'), line('CREDIT', '-5')])).toThrow(/positive/);
  });
});

describe('cash and reports', () => {
  it('tracks branch cash from collections, payouts and float', async () => {
    const float = await request(app).post('/api/cash/float').set(auth(w.admin)).set('Idempotency-Key', randomUUID())
      .send({ branchId: w.branch['LSK-001'], currency: 'USD', amount: '5000.00', direction: 'IN', reason: 'Opening float' });
    expect(float.status).toBe(201);
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001', '100.00');
    await request(app).post(`/api/transactions/${t.id}/payout`).set(auth(w.payout['LSK-001'])).send({ code: t.code });

    const lsk = await request(app).get(`/api/cash/position?branchId=${w.branch['LSK-001']}`).set(auth(w.payout['LSK-001']));
    expect(lsk.body.positions).toEqual([{ currency: 'USD', cashIn: '5000.000000', cashOut: '100.000000', balance: '4900', movements: 2 }]);
    const hre = await request(app).get(`/api/cash/position?branchId=${w.branch['HRE-001']}`).set(auth(w.cashier['HRE-001']));
    expect(hre.body.positions[0].balance).toBe('103');
    const other = await request(app).get(`/api/cash/position?branchId=${w.branch['HRE-001']}`).set(auth(w.payout['LSK-001']));
    expect(other.status).toBe(403);
  });

  it('summarises activity and obligations and the trial balance nets to zero', async () => {
    const summary = await request(app).get('/api/reports/summary').set(auth(w.admin));
    expect(summary.status).toBe(200);
    expect(summary.body.byStatus.PAID_OUT).toBe(1);
    expect(summary.body.funded).toEqual([{ currency: 'USD', count: 1, sendTotal: '100.000000', commissionTotal: '3.000000' }]);

    const ob = await request(app).get('/api/reports/obligations').set(auth(w.admin));
    expect(ob.body.obligations).toEqual([expect.objectContaining({ owedByBranch: 'HRE-001', owedToBranch: 'LSK-001', currency: 'USD', total: '100.000000' })]);

    const tb = await request(app).get('/api/reports/trial-balance').set(auth(w.admin));
    const net: Record<string, number> = {};
    for (const a of tb.body.accounts) net[a.currency] = (net[a.currency] ?? 0) + Number(a.debit) - Number(a.credit);
    for (const v of Object.values(net)) expect(Math.abs(v)).toBeLessThan(1e-9);

    expect((await request(app).get('/api/reports/summary').set(auth(w.cashier['HRE-001']))).status).toBe(403);
  });
});
