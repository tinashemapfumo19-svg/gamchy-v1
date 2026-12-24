import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { adminToken, auth, closePool, resetDatabase, staffToken } from './helpers.js';

const app = createApp();
let admin: string;

beforeAll(async () => {
  await resetDatabase();
  admin = await adminToken(app);
});
afterAll(closePool);

describe('fee administration', () => {
  it('lists the seeded default commission', async () => {
    const res = await request(app).get('/api/admin/fees').set(auth(admin));
    expect(res.status).toBe(200);
    expect(res.body.fees.map((f: { name: string }) => f.name)).toContain('Default commission');
  });

  it('requires a reason for every change', async () => {
    const res = await request(app).post('/api/admin/fees').set(auth(admin)).send({ name: 'No reason', percentage: '0.02' });
    expect(res.status).toBe(400);
  });

  it('rejects percentages given as whole numbers', async () => {
    const res = await request(app).post('/api/admin/fees').set(auth(admin)).send({ name: 'Oops', percentage: '3', reason: 'testing' });
    expect(res.status).toBe(400);
  });

  it('PATCH never edits a rule in place: it closes the old row and inserts a new one', async () => {
    const list = await request(app).get('/api/admin/fees').set(auth(admin));
    const def = list.body.fees.find((f: { name: string }) => f.name === 'Default commission');

    const res = await request(app).patch(`/api/admin/fees/${def.id}`).set(auth(admin))
      .send({ percentage: '0.025000', reason: 'Commercial decision CR-12' });
    expect(res.status).toBe(200);
    expect(res.body.previous.id).toBe(def.id);
    expect(res.body.previous.effectiveTo).not.toBeNull();
    expect(res.body.previous.percentage).toBe('0.030000');
    expect(res.body.current.id).not.toBe(def.id);
    expect(res.body.current.percentage).toBe('0.025000');

    const { rows } = await pool.query("SELECT count(*)::int AS n FROM fee_rules WHERE name = 'Default commission'");
    expect(rows[0].n).toBe(2);

    const history = await pool.query("SELECT reason FROM configuration_versions WHERE entity_type = 'fee_rule'");
    expect(history.rows.map((r) => r.reason)).toContain('Commercial decision CR-12');
    const audit = await pool.query("SELECT 1 FROM audit_logs WHERE action = 'config.fee_changed'");
    expect(audit.rowCount).toBe(1);
  });

  it('refuses to change a rule that is no longer in effect', async () => {
    const { rows } = await pool.query("SELECT id FROM fee_rules WHERE effective_to IS NOT NULL LIMIT 1");
    const res = await request(app).patch(`/api/admin/fees/${rows[0].id}`).set(auth(admin)).send({ percentage: '0.01', reason: 'late edit' });
    expect(res.status).toBe(409);
  });

  it('shows closed rows only when history=true', async () => {
    const current = await request(app).get('/api/admin/fees').set(auth(admin));
    const all = await request(app).get('/api/admin/fees?history=true').set(auth(admin));
    expect(all.body.fees.length).toBe(current.body.fees.length + 1);
  });

  it('refuses configuration changes from staff without config.manage', async () => {
    const { token } = await staffToken(app, admin, 'cashier-cfg', ['CASHIER'], ['HRE-001']);
    const res = await request(app).post('/api/admin/fees').set(auth(token)).send({ name: 'x', percentage: '0.01', reason: 'nope' });
    expect(res.status).toBe(403);
  });
});

describe('exchange rates', () => {
  it('are gone: transfers are in US dollars only', async () => {
    expect((await request(app).get('/api/admin/exchange-rates').set(auth(admin))).status).toBe(404);
    expect((await request(app).post('/api/admin/exchange-rates').set(auth(admin))
      .send({ fromCurrency: 'USD', toCurrency: 'ZMW', rate: '26.5', reason: 'x x' })).status).toBe(404);
  });
});

describe('limits', () => {
  it('creates and versions a limit', async () => {
    const created = await request(app).post('/api/admin/limits').set(auth(admin))
      .send({ scope: 'GLOBAL', currency: 'USD', maxAmount: '5000', reason: 'Initial cap' });
    expect(created.status).toBe(201);
    const changed = await request(app).patch(`/api/admin/limits/${created.body.id}`).set(auth(admin))
      .send({ maxAmount: '3000', reason: 'Tighter cap' });
    expect(changed.status).toBe(200);
    expect(changed.body.previous.effectiveTo).not.toBeNull();
    expect(changed.body.current.maxAmount).toBe('3000.000000');
  });

  it('validates scope references', async () => {
    const noRef = await request(app).post('/api/admin/limits').set(auth(admin)).send({ scope: 'BRANCH', currency: 'USD', maxAmount: '1', reason: 'x x' });
    expect(noRef.status).toBe(400);
    const badRef = await request(app).post('/api/admin/limits').set(auth(admin)).send({ scope: 'BRANCH', scopeRef: 'NOPE-1', currency: 'USD', maxAmount: '1', reason: 'x x' });
    expect(badRef.status).toBe(400);
  });
});

describe('organisation configuration', () => {
  it('creates a currency, a country, a route and a branch', async () => {
    expect((await request(app).post('/api/admin/currencies').set(auth(admin))
      .send({ code: 'MWK', name: 'Malawian Kwacha', decimalPlaces: 2, reason: 'Expansion' })).status).toBe(201);
    expect((await request(app).post('/api/admin/countries').set(auth(admin))
      .send({ code: 'MW', name: 'Malawi', reason: 'Expansion' })).status).toBe(201);
    expect((await request(app).post('/api/admin/routes').set(auth(admin))
      .send({ sendingCountryCode: 'ZW', receivingCountryCode: 'MW', reason: 'Expansion' })).status).toBe(201);
    // Branches work in US dollars only, whatever local currencies exist.
    const kwacha = await request(app).post('/api/admin/branches').set(auth(admin)).send({
      code: 'LLW-001', name: 'Lilongwe Branch', countryCode: 'MW', currency: 'MWK', timezone: 'Africa/Blantyre', reason: 'Expansion',
    });
    expect(kwacha.status).toBe(400);
    const branch = await request(app).post('/api/admin/branches').set(auth(admin)).send({
      code: 'LLW-001', name: 'Lilongwe Branch', countryCode: 'MW', timezone: 'Africa/Blantyre', reason: 'Expansion',
    });
    expect(branch.status).toBe(201);
    expect(branch.body.currency).toBe('USD');

    const dup = await request(app).post('/api/admin/routes').set(auth(admin)).send({ sendingCountryCode: 'ZW', receivingCountryCode: 'MW', reason: 'again' });
    expect(dup.status).toBe(409);
  });

  it('deactivates a route with an audit trail', async () => {
    const routes = await request(app).get('/api/admin/routes').set(auth(admin));
    const r = routes.body.routes.find((x: { sendingCountryCode: string; receivingCountryCode: string }) =>
      x.sendingCountryCode === 'ZW' && x.receivingCountryCode === 'MW');
    const res = await request(app).patch(`/api/admin/routes/${r.id}`).set(auth(admin)).send({ active: false, reason: 'Paused' });
    expect(res.body.active).toBe(false);
    const hist = await request(app).get(`/api/admin/config-history?entityType=transfer_route&entityId=${r.id}`).set(auth(admin));
    expect(hist.body.history.map((h: { reason: string }) => h.reason)).toEqual(['Paused', 'Expansion']);
  });
});

describe('system settings', () => {
  it('updates a known setting with validation', async () => {
    const ok = await request(app).put('/api/admin/settings/verification.maxAttempts').set(auth(admin)).send({ value: 4, reason: 'Ops request' });
    expect(ok.status).toBe(200);
    expect(ok.body.value).toBe(4);
    const bad = await request(app).put('/api/admin/settings/verification.maxAttempts').set(auth(admin)).send({ value: 0, reason: 'Ops request' });
    expect(bad.status).toBe(400);
    const unknown = await request(app).put('/api/admin/settings/verification.typo').set(auth(admin)).send({ value: 1, reason: 'Ops request' });
    expect(unknown.status).toBe(400);
  });

  it('exposes the audit log to holders of audit.read', async () => {
    const res = await request(app).get('/api/admin/audit-logs?action=config.setting_changed').set(auth(admin));
    expect(res.status).toBe(200);
    expect(res.body.auditLogs[0].reason).toBe('Ops request');
  });
});
