import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { adminToken, auth, branchId, resetDatabase, staffToken } from './helpers.js';

export const BRANCHES = ['HRE-001', 'LSK-001', 'DSM-001'] as const;
export type BranchCode = (typeof BRANCHES)[number];

export const COUNTRY_OF: Record<BranchCode, string> = { 'HRE-001': 'ZW', 'LSK-001': 'ZM', 'DSM-001': 'TZ' };
export const PHONE_PREFIX: Record<string, string> = { ZW: '+26377', ZM: '+26097', TZ: '+25571' };

export interface World {
  admin: string;
  branch: Record<BranchCode, string>;
  cashier: Record<BranchCode, string>;
  payout: Record<BranchCode, string>;
  customer: Record<BranchCode, string>;
}

let phoneSeq = 1_000_000;
export const nextPhone = (country: string) => `${PHONE_PREFIX[country]}${phoneSeq++}`;

export async function buildWorld(app: Express): Promise<World> {
  await resetDatabase();
  const admin = await adminToken(app);
  const w = { admin, branch: {}, cashier: {}, payout: {}, customer: {} } as World;
  for (const code of BRANCHES) {
    const slug = code.slice(0, 3).toLowerCase();
    w.branch[code] = await branchId(code);
    w.cashier[code] = (await staffToken(app, admin, `cashier-${slug}`, ['CASHIER'], [code])).token;
    w.payout[code] = (await staffToken(app, admin, `payout-${slug}`, ['PAYOUT_OFFICER'], [code])).token;
    w.customer[code] = await createCustomer(app, w.cashier[code], COUNTRY_OF[code]);
  }
  return w;
}

export async function createCustomer(app: Express, token: string, country: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await request(app).post('/api/customers').set(auth(token))
    .send({ fullName: `Customer ${country}`, phone: nextPhone(country), countryCode: country, ...extra });
  if (res.status !== 201) throw new Error(`customer setup failed ${JSON.stringify(res.body)}`);
  return res.body.id;
}

export async function createTransfer(
  app: Express, w: World, from: BranchCode, to: BranchCode, sendAmount = '100.00', key = randomUUID(),
) {
  return request(app).post('/api/transactions').set(auth(w.cashier[from])).set('Idempotency-Key', key).send({
    sendingBranchId: w.branch[from], receivingBranchId: w.branch[to], sendAmount, senderCustomerId: w.customer[from],
    recipient: { fullName: 'Recipient Person', phone: nextPhone(COUNTRY_OF[to]) },
  });
}

/** Creates and funds a transfer; returns the transaction id and the dev payout code. */
export async function fundedTransfer(app: Express, w: World, from: BranchCode, to: BranchCode, sendAmount = '100.00') {
  const created = await createTransfer(app, w, from, to, sendAmount);
  if (created.status !== 201) throw new Error(`create failed ${JSON.stringify(created.body)}`);
  const collected = await request(app).post(`/api/transactions/${created.body.id}/collect`).set(auth(w.cashier[from])).send({});
  if (collected.status !== 201) throw new Error(`collect failed ${JSON.stringify(collected.body)}`);
  return { id: created.body.id as string, code: collected.body.devPayoutCode as string, transaction: collected.body.transaction };
}
