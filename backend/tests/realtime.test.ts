import request from 'supertest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { Hub } from '../src/realtime/hub.js';
import { relayOnce } from '../src/realtime/relay.js';
import { attachWebSocket } from '../src/realtime/ws.js';
import { auth, closePool } from './helpers.js';
import { type World, buildWorld, fundedTransfer } from './world.js';

const app = createApp();
const hub = new Hub();
let server: Server;
let base: string;
let w: World;

interface Msg { type: string; seq?: string; topic?: string; eventType?: string; payload?: Record<string, unknown>; all?: boolean; topics?: string[] }

/** Connects and collects messages; resolves once the first "ready" arrives. */
function connect(token: string | null, via: 'header' | 'query' = 'header') {
  const url = via === 'query' && token ? `${base}/ws?token=${encodeURIComponent(token)}` : `${base}/ws`;
  const ws = new WebSocket(url, token && via === 'header' ? { headers: { Authorization: `Bearer ${token}` } } : {});
  const messages: Msg[] = [];
  const opened = new Promise<void>((resolve, reject) => {
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString()) as Msg;
      messages.push(m);
      if (m.type === 'ready') resolve();
    });
    ws.on('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.on('error', reject);
  });
  return { ws, messages, opened };
}

async function waitFor(pred: () => boolean, ms = 3000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function drain() {
  while ((await relayOnce(hub)) > 0) { /* drain */ }
}

beforeAll(async () => {
  w = await buildWorld(app);
  server = createServer(app);
  attachWebSocket(server, hub);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await drain(); // publish setup events so tests start from a clean outbox
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await closePool();
});

describe('websocket', () => {
  it('refuses connections without a valid token', async () => {
    await expect(connect(null).opened).rejects.toThrow(/401/);
    await expect(connect('not-a-real-token').opened).rejects.toThrow(/401/);
  });

  it('pushes ready-for-payout to the receiving branch only', async () => {
    const lsk = connect(w.payout['LSK-001']);
    const dsm = connect(w.payout['DSM-001'], 'query');
    await Promise.all([lsk.opened, dsm.opened]);
    expect(lsk.messages[0].topics).toEqual([`branch:${w.branch['LSK-001']}`]);

    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    await drain();
    await waitFor(() => lsk.messages.some((m) => m.eventType === 'transaction.ready_for_payout'));
    const ev = lsk.messages.find((m) => m.eventType === 'transaction.ready_for_payout')!;
    expect(ev.payload!.transactionId).toBe(t.id);
    expect(JSON.stringify(ev.payload)).not.toMatch(/Recipient Person|\+260/); // no personal data in events
    await new Promise((r) => setTimeout(r, 100));
    expect(dsm.messages.filter((m) => m.type === 'event')).toHaveLength(0);
    lsk.ws.close();
    dsm.ws.close();
  });

  it('marks relayed events as published', async () => {
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM outbox_events WHERE published_at IS NULL');
    expect(rows[0].n).toBe(0);
  });

  it('ignores subscription requests for branches outside the user scope', async () => {
    const c = connect(w.payout['LSK-001']);
    await c.opened;
    c.ws.send(JSON.stringify({ type: 'subscribe', branchIds: [w.branch['DSM-001']] }));
    await waitFor(() => c.messages.filter((m) => m.type === 'ready').length === 2);
    expect(c.messages.at(-1)!.topics).toEqual([]);
    c.ws.close();
  });

  it('replays missed events on subscribe with afterSeq, without duplicates', async () => {
    const before = (await pool.query<{ s: string }>('SELECT COALESCE(max(seq), 0)::text AS s FROM outbox_events')).rows[0].s;
    const t = await fundedTransfer(app, w, 'HRE-001', 'LSK-001');
    await drain(); // published while the client was offline

    const c = connect(w.payout['LSK-001']);
    await c.opened;
    c.ws.send(JSON.stringify({ type: 'subscribe', afterSeq: before }));
    await waitFor(() => c.messages.filter((m) => m.type === 'ready').length === 2);
    const replayed = c.messages.filter((m) => m.type === 'event');
    expect(replayed.map((m) => m.eventType)).toEqual(['transaction.ready_for_payout']);
    expect(replayed[0].payload!.transactionId).toBe(t.id);
    c.ws.close();
  });

  it('gives global users every branch', async () => {
    const c = connect(w.admin);
    await c.opened;
    expect(c.messages[0].all).toBe(true);
    await fundedTransfer(app, w, 'DSM-001', 'HRE-001');
    await drain();
    await waitFor(() => c.messages.filter((m) => m.type === 'event').length >= 3);
    c.ws.close();
  });
});

describe('event replay endpoint', () => {
  it('returns events after a seq, scoped to the user branches', async () => {
    const lsk = await request(app).get('/api/events?afterSeq=0&limit=500').set(auth(w.payout['LSK-001']));
    expect(lsk.status).toBe(200);
    const topics = new Set(lsk.body.events.map((e: { topic: string }) => e.topic));
    expect([...topics]).toEqual([`branch:${w.branch['LSK-001']}`]);

    const seqs = lsk.body.events.map((e: { seq: string }) => Number(e.seq));
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));

    const page = await request(app).get(`/api/events?afterSeq=${lsk.body.events[0].seq}&limit=1`).set(auth(w.payout['LSK-001']));
    expect(page.body.events[0].seq).toBe(lsk.body.events[1].seq);
    expect(page.body.hasMore).toBe(true);
  });

  it('refuses a branch outside scope', async () => {
    const res = await request(app).get(`/api/events?branchId=${w.branch['DSM-001']}`).set(auth(w.payout['LSK-001']));
    expect(res.status).toBe(403);
  });
});
