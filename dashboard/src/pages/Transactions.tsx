import { useState } from 'react';
import { ArrowRight, MessageCircle } from 'lucide-react';
import { api, type Transaction } from '../api';
import type { PageProps } from '../App';
import { useLive } from '../live';
import { navigate } from '../router';
import {
  Drawer, Empty, ErrorBox, PageHeader, RowItem, Rows, SearchBox, Section, Segmented, Status, ago, fmtAmount, fmtDate, fmtMoney,
  shiftDecimal, trimNum, useLoad,
} from '../ui';

interface Detail extends Transaction {
  events: Array<{ seq: string; type: string; createdAt: string; payload: Record<string, unknown> }>;
  payoutCodes: Array<{ id: string; issuedAt: string; expiresAt: string; attempts: number; lockedUntil: string | null; usedAt: string | null; revokedAt: string | null }>;
}
interface Notification { id: string; templateKey: string; toPhone: string; status: string; attempts: number; lastError: string | null; createdAt: string }

const STATUSES = [['', 'All'], ['AWAITING_PAYMENT', 'Waiting for cash'], ['FUNDED', 'Ready to collect'], ['PAID_OUT', 'Paid out'], ['CANCELLED', 'Cancelled']] as const;
type StatusFilter = (typeof STATUSES)[number][0];

export function Transactions({ session, params }: PageProps) {
  // #/transactions/status/FUNDED opens the list filtered; #/transactions/<id> opens one transfer.
  const fromUrl = params[0] === 'status' ? (params[1] as StatusFilter) : '';
  const [status, setStatus] = useState<StatusFilter>(fromUrl);
  const [branchId, setBranchId] = useState('');
  const [direction, setDirection] = useState('all');
  const [reference, setReference] = useState('');
  const selected = params[0] && params[0] !== 'status' ? params[0] : null;

  const list = useLoad(() => api<{ transactions: Transaction[] }>('/api/transactions', {
    query: { branchId: branchId || undefined, direction, status: status || undefined, reference: reference.trim() || undefined, limit: '200' },
  }), [branchId, direction, status, reference]);
  useLive(() => void list.reload());
  const rows = list.data?.transactions ?? [];

  return (
    <>
      <PageHeader title="Transactions" subtitle="Every transfer in your branches. Click one to see who, how much and what happened." />
      <div className="filters">
        <SearchBox value={reference} onChange={setReference} placeholder="Find by reference, e.g. GAM-20261215-0001" />
        <Segmented value={status} options={STATUSES} onChange={setStatus} />
        <span className="spacer" />
        <select value={branchId} onChange={(e) => setBranchId(e.target.value)} aria-label="Branch">
          <option value="">{session.me.globalScope ? 'All branches' : 'All my branches'}</option>
          {session.branches.filter((b) => b.inScope).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        {branchId && (
          <select value={direction} onChange={(e) => setDirection(e.target.value)} aria-label="Direction">
            <option value="all">Sent or received</option><option value="outgoing">Sent from this branch</option><option value="incoming">Paid out by this branch</option>
          </select>
        )}
      </div>
      <ErrorBox error={list.error} />
      <Section flush title={list.data ? `${rows.length}${rows.length === 200 ? '+' : ''} transfer${rows.length === 1 ? '' : 's'}` : 'Loading…'}>
        {list.data && rows.length === 0 ? <Empty title="No transfers match">Try another status or branch.</Empty> : (
          <table className="clickable">
            <thead><tr><th>Transfer</th><th>From → to</th><th>People</th><th className="num">Amount</th><th>Status</th></tr></thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id} className={t.id === selected ? 'selected' : ''} onClick={() => navigate('transactions', t.id)}>
                  <td><span className="strong">{t.reference}</span><span className="sub">{fmtDate(t.createdAt)}</span></td>
                  <td>{t.sendingBranch.name} <ArrowRight size={12} style={{ verticalAlign: -1, color: 'var(--gray)' }} /> {t.receivingBranch.name}</td>
                  <td>{t.sender?.fullName ?? '—'}<span className="sub">to {t.recipient?.fullName ?? '—'}</span></td>
                  <td className="num"><span className="num-lg">{fmtMoney(t.payoutAmount, t.payoutCurrency)}</span><span className="sub">+ {fmtAmount(t.commissionAmount)} fee</span></td>
                  <td><Status value={t.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      {selected && <TransferDrawer key={selected} id={selected} canSeeMessages={session.can('reports.read')} onClose={() => navigate('transactions')} />}
    </>
  );
}

const EVENTS: Record<string, [string, 'good' | 'gold' | 'bad' | '']> = {
  CREATED: ['Transfer created', ''],
  FUNDED: ['Cash received from sender', 'gold'],
  PAYOUT_CODE_ISSUED: ['Payout code sent to recipient', 'gold'],
  PAYOUT_CODE_RESENT: ['Payout code sent again', 'gold'],
  PAYOUT_CODE_REJECTED: ['Wrong payout code entered', 'bad'],
  PAYOUT_CODE_LOCKED: ['Payout code locked after too many tries', 'bad'],
  PAYOUT_CODE_VERIFIED: ['Payout code checked', 'good'],
  PAID_OUT: ['Paid out to recipient', 'good'],
  CANCELLED: ['Transfer cancelled', 'bad'],
};
const eventLabel = (t: string) => EVENTS[t]?.[0] ?? t.replaceAll('_', ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

function codeState(c: Detail['payoutCodes'][number]) {
  if (c.usedAt) return 'Used to pay out';
  if (c.revokedAt) return 'Replaced by a newer code';
  if (c.lockedUntil && new Date(c.lockedUntil) > new Date()) return `Locked until ${fmtDate(c.lockedUntil)}`;
  if (new Date(c.expiresAt) < new Date()) return 'Expired';
  return `Valid until ${fmtDate(c.expiresAt)}`;
}

function TransferDrawer({ id, canSeeMessages, onClose }: { id: string; canSeeMessages: boolean; onClose(): void }) {
  const { data: t, error, reload } = useLoad(async () => {
    const [detail, messages] = await Promise.all([
      api<Detail>(`/api/transactions/${id}`),
      canSeeMessages ? api<{ notifications: Notification[] }>('/api/admin/notifications', { query: { transactionId: id } }) : Promise.resolve(null),
    ]);
    return { ...detail, messages: messages?.notifications ?? null };
  }, [id]);
  useLive(() => void reload());
  const fee = t?.feeSnapshot ?? {};
  const pct = typeof fee.percentage === 'string' && fee.percentage ? `${trimNum(shiftDecimal(fee.percentage, 2))}%` : null;
  const fixed = typeof fee.fixedFee === 'string' && Number(fee.fixedFee) ? fmtMoney(fee.fixedFee, t?.sendCurrency) : null;

  return (
    <Drawer title={t?.reference ?? 'Transfer'} onClose={onClose}>
      <ErrorBox error={error} />
      {t && (
        <>
          <div className="hero">
            <Status value={t.status} />
            <div className="hero-amount"><small>{t.payoutCurrency}</small>{fmtAmount(t.payoutAmount)}</div>
            <span className="muted">{t.sendingBranch.name} → {t.receivingBranch.name} · {ago(t.createdAt)}</span>
          </div>

          <Section title="People">
            <Rows>
              <RowItem label="Sender">{t.sender?.fullName ?? '—'}<span className="sub">{t.sender?.phone}{t.sender?.idNumberMasked && ` · ID ${t.sender.idNumberMasked}`}</span></RowItem>
              <RowItem label="Recipient">{t.recipient?.fullName ?? '—'}<span className="sub">{t.recipient?.phone}</span></RowItem>
            </Rows>
          </Section>

          <Section title="Money">
            <Rows>
              <RowItem label="Amount sent">{fmtMoney(t.sendAmount, t.sendCurrency)}</RowItem>
              <RowItem label={<>Commission{(pct || fixed) && <span className="sub">{[pct, fixed].filter(Boolean).join(' + ')} · {String(fee.name ?? 'fee rule')}</span>}</>}>
                {fmtMoney(t.commissionAmount, t.sendCurrency)}
              </RowItem>
              <RowItem label="Sender paid" total>{fmtMoney(t.totalCollectAmount, t.sendCurrency)}</RowItem>
              {t.sendCurrency !== t.payoutCurrency && <RowItem label="Exchange rate">{trimNum(t.exchangeRate)}</RowItem>}
              <RowItem label="Recipient receives" total>{fmtMoney(t.payoutAmount, t.payoutCurrency)}</RowItem>
            </Rows>
            <p className="hint" style={{ marginBottom: 0 }}>The fee is fixed when the transfer is created; later fee changes don't affect it.</p>
          </Section>

          <Section title="What happened">
            <ul className="timeline">
              {t.events.map((e) => (
                <li key={e.seq} className={EVENTS[e.type]?.[1] ?? ''}>{eventLabel(e.type)}<span className="when">{fmtDate(e.createdAt)}</span></li>
              ))}
            </ul>
          </Section>

          {t.payoutCodes.length > 0 && (
            <Section title="Payout codes" subtitle="The code itself is never shown here: only the recipient receives it.">
              <Rows>
                {t.payoutCodes.map((c, i) => (
                  <RowItem key={c.id} label={`Code ${t.payoutCodes.length - i}`}>
                    {codeState(c)}<span className="sub">sent {fmtDate(c.issuedAt)} · {c.attempts} wrong {c.attempts === 1 ? 'try' : 'tries'}</span>
                  </RowItem>
                ))}
              </Rows>
            </Section>
          )}

          {t.messages && (
            <Section title="WhatsApp messages">
              {t.messages.length === 0 ? <p className="muted" style={{ margin: 0 }}>No messages for this transfer yet.</p> : (
                <div className="list">
                  {t.messages.map((m) => (
                    <div key={m.id} className="list-row">
                      <MessageCircle size={16} color="var(--secondary)" />
                      <div className="grow">To {m.toPhone}<span className="sub">{fmtDate(m.createdAt)}{m.lastError && ` · ${m.lastError}`}</span></div>
                      <Status value={m.status} />
                    </div>
                  ))}
                </div>
              )}
            </Section>
          )}
        </>
      )}
    </Drawer>
  );
}
