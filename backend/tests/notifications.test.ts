import request from 'supertest';
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { MetaCloudProvider, NullProvider, ProviderError, type WhatsAppProvider, templateParamOrder } from '../src/notifications/provider.js';
import { backoffSeconds, processNotifications } from '../src/notifications/worker.js';
import { auth, closePool } from './helpers.js';
import { type World, buildWorld, fundedTransfer } from './world.js';

const app = createApp();
let w: World;
const SECRET = 'test-whatsapp-app-secret';

beforeAll(async () => { w = await buildWorld(app); });
afterAll(closePool);

async function approveTemplate() {
  const t = await request(app).get('/api/admin/notification-templates').set(auth(w.admin));
  const tpl = t.body.templates.find((x: { key: string }) => x.key === 'RECIPIENT_PAYOUT_READY');
  const res = await request(app).patch(`/api/admin/notification-templates/${tpl.id}`).set(auth(w.admin))
    .send({ providerTemplateName: 'gamchy_payout_ready_v1', approved: true, reason: 'Approved by Meta (test)' });
  expect(res.status).toBe(200);
}

async function notificationFor(txId: string) {
  const { rows } = await pool.query('SELECT * FROM notification_logs WHERE transaction_id = $1 ORDER BY created_at DESC LIMIT 1', [txId]);
  return rows[0];
}

/** Clears other pending messages so each test sees only its own. */
async function failOthers() {
  await pool.query("UPDATE notification_logs SET status = 'FAILED' WHERE status IN ('PENDING','QUEUED')");
}

describe('provider adapters', () => {
  it('extracts template parameter order from the body', () => {
    expect(templateParamOrder('Hi {{recipient_name}}, ref {{ reference }}, code {{code}}. {{code}}')).toEqual(['recipient_name', 'reference', 'code']);
  });

  it('NullProvider never reports a message as sent or delivered', async () => {
    const r = await new NullProvider().send();
    expect(r.status).toBe('NOT_SENT');
  });

  it('MetaCloudProvider sends a template and returns the message id', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ messages: [{ id: 'wamid.ABC' }] }), { status: 200 }));
    const p = new MetaCloudProvider({ apiVersion: 'v21.0', phoneNumberId: '123', accessToken: 'tok', fetchImpl: fetchImpl as unknown as typeof fetch });
    const r = await p.send({ to: '+263771234567', templateName: 'tpl', language: 'en', bodyParams: ['a', 'b'] });
    expect(r).toEqual({ status: 'ACCEPTED', providerMessageId: 'wamid.ABC' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://graph.facebook.com/v21.0/123/messages');
    const body = JSON.parse(init.body as string);
    expect(body.to).toBe('263771234567');
    expect(body.template.components[0].parameters).toEqual([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]);
  });

  it('MetaCloudProvider classifies errors as retryable or not', async () => {
    const mk = (status: number) => new MetaCloudProvider({ apiVersion: 'v21.0', phoneNumberId: '1', accessToken: 't',
      fetchImpl: (async () => new Response(JSON.stringify({ error: { message: 'x' } }), { status })) as unknown as typeof fetch });
    const msg = { to: '+1', templateName: 't', language: 'en', bodyParams: [] };
    await expect(mk(500).send(msg)).rejects.toMatchObject({ retryable: true });
    await expect(mk(429).send(msg)).rejects.toMatchObject({ retryable: true });
    await expect(mk(400).send(msg)).rejects.toMatchObject({ retryable: false });
  });

  it('backs off exponentially, capped at an hour', () => {
    expect([1, 2, 3, 10].map(backoffSeconds)).toEqual([30, 60, 120, 3600]);
  });
});

describe('notification worker', () => {
  it('refuses to send an unapproved template', async () => {
    await failOthers();
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    const sent = vi.fn();
    await processNotifications({ name: 'spy', send: sent } as unknown as WhatsAppProvider);
    expect(sent).not.toHaveBeenCalled();
    const n = await notificationFor(t.id);
    expect(n.status).toBe('FAILED');
    expect(n.last_error).toMatch(/not approved/);
    expect(n.secret_enc).toBeNull();
  });

  it('with the NullProvider, marks the message FAILED (not sent), never SENT or DELIVERED', async () => {
    await approveTemplate();
    await failOthers();
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    await processNotifications(new NullProvider());
    const n = await notificationFor(t.id);
    expect(n.status).toBe('FAILED');
    expect(n.last_error).toMatch(/NullProvider/);
  });

  it('sends the code in template order and erases the stored secret once accepted', async () => {
    await failOthers();
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001', '100.00');
    const send = vi.fn(async () => ({ status: 'ACCEPTED' as const, providerMessageId: `wamid.${t.id}` }));
    await processNotifications({ name: 'spy', send });
    expect(send).toHaveBeenCalledTimes(1);
    const msg = (send.mock.calls[0] as unknown as [{ to: string; templateName: string; bodyParams: string[] }])[0];
    expect(msg.templateName).toBe('gamchy_payout_ready_v1');
    expect(msg.bodyParams).toEqual(['Recipient Person', t.transaction.reference, 'USD 100.00', 'Lusaka Branch', t.code]);
    const n = await notificationFor(t.id);
    expect(n.status).toBe('SENT');
    expect(n.provider_message_id).toBe(`wamid.${t.id}`);
    expect(n.secret_enc).toBeNull();
  });

  it('retries transient failures with backoff and keeps the secret until final', async () => {
    await failOthers();
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    await processNotifications({ name: 'flaky', send: async () => { throw new ProviderError('503', true); } });
    let n = await notificationFor(t.id);
    expect(n.status).toBe('PENDING');
    expect(n.attempts).toBe(1);
    expect(n.secret_enc).not.toBeNull();
    expect(new Date(n.next_attempt_at).getTime()).toBeGreaterThan(Date.now() + 20_000);

    await pool.query('UPDATE notification_logs SET next_attempt_at = now() WHERE id = $1', [n.id]);
    await processNotifications({ name: 'broken', send: async () => { throw new ProviderError('400 bad number', false); } });
    n = await notificationFor(t.id);
    expect(n.status).toBe('FAILED');
    expect(n.secret_enc).toBeNull();
  });
});

describe('WhatsApp webhook', () => {
  const sign = (body: string, secret = SECRET) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  const statusBody = (id: string, status: string) => JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id, status, timestamp: '1' }] } }] }] });

  it('answers the subscription handshake only with the right verify token', async () => {
    const ok = await request(app).get('/api/webhooks/whatsapp').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'test-verify-token', 'hub.challenge': '42' });
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('42');
    const bad = await request(app).get('/api/webhooks/whatsapp').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '42' });
    expect(bad.status).toBe(403);
  });

  it('rejects unsigned and wrongly signed callbacks', async () => {
    const body = statusBody('wamid.x', 'delivered');
    expect((await request(app).post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').send(body)).status).toBe(401);
    expect((await request(app).post('/api/webhooks/whatsapp').set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(body, 'wrong-secret')).send(body)).status).toBe(401);
  });

  it('applies delivery statuses forward-only and ignores duplicates', async () => {
    await failOthers();
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    const id = `wamid.hook.${t.id}`;
    await processNotifications({ name: 'spy', send: async () => ({ status: 'ACCEPTED', providerMessageId: id }) });

    const post = (status: string) => {
      const body = statusBody(id, status);
      return request(app).post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body);
    };
    expect((await post('delivered')).body.applied).toBe(1);
    expect((await notificationFor(t.id)).status).toBe('DELIVERED');
    expect((await post('delivered')).body.applied).toBe(0); // duplicate
    await post('sent'); // late, out-of-order
    expect((await notificationFor(t.id)).status).toBe('DELIVERED');
    await post('read');
    expect((await notificationFor(t.id)).status).toBe('READ');
    await post('failed');
    expect((await notificationFor(t.id)).status).toBe('READ');
  });
});

describe('notification admin', () => {
  it('editing template text withdraws approval', async () => {
    const t = await request(app).get('/api/admin/notification-templates').set(auth(w.admin));
    const tpl = t.body.templates.find((x: { key: string }) => x.key === 'RECIPIENT_PAYOUT_READY');
    expect(tpl.approved).toBe(true);
    const res = await request(app).patch(`/api/admin/notification-templates/${tpl.id}`).set(auth(w.admin))
      .send({ body: `${tpl.body} Thank you.`, reason: 'wording' });
    expect(res.body.approved).toBe(false);
  });

  it('lists delivery logs without secrets', async () => {
    const res = await request(app).get('/api/admin/notifications').set(auth(w.admin));
    expect(res.status).toBe(200);
    expect(res.body.notifications.length).toBeGreaterThan(0);
    expect(JSON.stringify(res.body)).not.toMatch(/secret/i);
  });
});
