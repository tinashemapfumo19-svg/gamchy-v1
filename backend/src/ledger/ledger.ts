import type { Queryable } from '../db/pool.js';
import { Decimal, money, type MoneyInput } from '../lib/money.js';

export type AccountType = 'ASSET' | 'LIABILITY' | 'REVENUE' | 'EXPENSE' | 'EQUITY';
export type EntrySide = 'DEBIT' | 'CREDIT';

export interface JournalLine {
  accountId: string;
  side: EntrySide;
  amount: MoneyInput;
  currency: string;
}

export class UnbalancedJournalError extends Error {
  constructor(public readonly currency: string, public readonly debits: string, public readonly credits: string) {
    super(`Journal is unbalanced in ${currency}: debits ${debits} ≠ credits ${credits}`);
    this.name = 'UnbalancedJournalError';
  }
}

/**
 * Rejects any journal that does not balance per currency, has fewer than two lines,
 * or has a non-positive amount. Debits and credits are never netted across currencies.
 */
export function assertBalanced(lines: readonly JournalLine[]): void {
  if (lines.length < 2) throw new Error('A journal needs at least two lines');
  const totals = new Map<string, { debit: Decimal; credit: Decimal }>();
  for (const l of lines) {
    const amount = money(l.amount);
    if (!amount.greaterThan(0)) throw new Error(`Ledger amounts must be positive (got ${amount.toString()})`);
    const t = totals.get(l.currency) ?? { debit: money(0), credit: money(0) };
    if (l.side === 'DEBIT') t.debit = t.debit.plus(amount);
    else t.credit = t.credit.plus(amount);
    totals.set(l.currency, t);
  }
  for (const [currency, t] of totals) {
    if (!t.debit.equals(t.credit)) throw new UnbalancedJournalError(currency, t.debit.toString(), t.credit.toString());
  }
}

export interface JournalInput {
  reference: string;
  description: string;
  transactionId?: string | null;
  createdById?: string | null;
  idempotencyKey?: string | null;
  lines: JournalLine[];
}

/** Posts a balanced journal. A deferred database trigger re-checks the balance at COMMIT. */
export async function postJournal(db: Queryable, j: JournalInput): Promise<string> {
  assertBalanced(j.lines);
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO ledger_transactions (reference, description, transaction_id, created_by_id, idempotency_key)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [j.reference, j.description, j.transactionId ?? null, j.createdById ?? null, j.idempotencyKey ?? null]);
  const id = rows[0].id;
  for (const l of j.lines) {
    await db.query(
      'INSERT INTO ledger_entries (ledger_transaction_id, account_id, side, amount, currency) VALUES ($1, $2, $3, $4, $5)',
      [id, l.accountId, l.side, money(l.amount).toFixed(), l.currency]);
  }
  return id;
}

/**
 * Branch accounts used by the transfer flow (one per branch and currency, created on first use):
 *   CASH                    ASSET      cash on hand at the branch
 *   COMMISSION              REVENUE    commission earned by the sending branch
 *   TRANSFERS_PAYABLE       LIABILITY  money collected for transfers not yet paid out
 *   INTERBRANCH_PAYABLE     LIABILITY  owed to another branch that paid out our transfer
 *   INTERBRANCH_RECEIVABLE  ASSET      owed to us by a branch whose transfer we paid out
 *   OPENING_FLOAT           EQUITY     cash float placed into the branch
 */
export const ACCOUNT_KINDS = {
  CASH: { type: 'ASSET', name: 'Cash on hand' },
  COMMISSION: { type: 'REVENUE', name: 'Commission income' },
  TRANSFERS_PAYABLE: { type: 'LIABILITY', name: 'Transfers awaiting payout' },
  INTERBRANCH_PAYABLE: { type: 'LIABILITY', name: 'Due to other branches' },
  INTERBRANCH_RECEIVABLE: { type: 'ASSET', name: 'Due from other branches' },
  OPENING_FLOAT: { type: 'EQUITY', name: 'Branch cash float' },
} as const satisfies Record<string, { type: AccountType; name: string }>;

export type AccountKind = keyof typeof ACCOUNT_KINDS;

/** Returns the account id for (kind, branch, currency), creating the account on first use. */
export async function branchAccount(
  db: Queryable, kind: AccountKind, branch: { id: string; code: string }, currency: string,
): Promise<string> {
  const code = `${kind}:${branch.code}:${currency}`;
  const def = ACCOUNT_KINDS[kind];
  await db.query(
    `INSERT INTO accounts (code, name, type, currency, branch_id) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (code) DO NOTHING`,
    [code, `${def.name} — ${branch.code} ${currency}`, def.type, currency, branch.id]);
  const { rows } = await db.query<{ id: string }>('SELECT id FROM accounts WHERE code = $1', [code]);
  return rows[0].id;
}
