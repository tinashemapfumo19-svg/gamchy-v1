import { useState } from 'react';
import { ArrowRight, CircleCheck, Coins, Hourglass, Scale, Send, Wallet } from 'lucide-react';
import { api, type Transaction } from '../api';
import type { PageProps } from '../App';
import { useLive } from '../live';
import { navigate } from '../router';
import { Badge, Empty, ErrorBox, PageHeader, Section, Segmented, ago, fmtAmount, fmtDay, fmtMoney, useLoad } from '../ui';

interface Summary {
  byStatus: Record<string, number>;
  funded: Array<{ currency: string; count: number; sendTotal: string; commissionTotal: string }>;
  paidOut: Array<{ currency: string; count: number; payoutTotal: string }>;
}
interface Daily { days: Array<{ day: string; currency: string; count: number; sendTotal: string; commissionTotal: string }> }
interface Obligation { owedByBranch: string; owedToBranch: string; currency: string; count: number; total: string }

type Period = '1' | '7' | '30' | '90';
const PERIODS = [['1', 'Today'], ['7', '7 days'], ['30', '30 days'], ['90', '90 days']] as const;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const DAY = 86_400_000;

export function Overview({ session }: PageProps) {
  const [period, setPeriod] = useState<Period>('30');
  const [branchId, setBranchId] = useState('');
  const days = Number(period);
  const today = new Date(isoDay(new Date()));
  const from = new Date(today.getTime() - (days - 1) * DAY);
  const query = { from: isoDay(from), to: isoDay(new Date(today.getTime() + DAY)), branchId: branchId || undefined };

  const { data, error, reload } = useLoad(async () => {
    const [summary, daily, obligations, waiting] = await Promise.all([
      api<Summary>('/api/reports/summary', { query }),
      api<Daily>('/api/reports/daily', { query }),
      api<{ obligations: Obligation[] }>('/api/reports/obligations', { query: { branchId: branchId || undefined } }),
      session.can('transactions.read')
        ? api<{ transactions: Transaction[] }>('/api/transactions', { query: { status: 'AWAITING_PAYMENT', branchId: branchId || undefined, limit: '200' } })
        : Promise.resolve({ transactions: [] as Transaction[] }),
    ]);
    return { summary, daily: daily.days, obligations: obligations.obligations, waiting: waiting.transactions };
  }, [period, branchId]);
  const live = useLive(() => void reload());
  const branchName = (code: string) => session.branches.find((b) => b.code === code)?.name ?? code;

  const sent = data?.summary.funded.find((f) => f.currency === 'USD');
  const paid = data?.summary.paidOut.find((f) => f.currency === 'USD');
  const oldestFirst = [...(data?.waiting ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  return (
    <>
      <PageHeader title="Overview" subtitle="Money moving through your branches, updated live."
        actions={<span className={live ? 'live on' : 'live'}>{live ? 'Live' : 'Reconnecting'}</span>} />
      <div className="filters">
        <Segmented value={period} options={PERIODS} onChange={setPeriod} />
        <select value={branchId} onChange={(e) => setBranchId(e.target.value)} aria-label="Branch">
          <option value="">{session.me.globalScope ? 'All branches' : 'All my branches'}</option>
          {session.branches.filter((b) => b.inScope).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </div>
      <ErrorBox error={error} />
      {data && (
        <>
          <div className="kpis">
            <Kpi icon={<Send size={15} />} tone="ink" label="Money sent" value={<><small>USD</small>{fmtAmount(sent?.sendTotal ?? '0')}</>}
              note={`${sent?.count ?? 0} transfer${sent?.count === 1 ? '' : 's'} paid for`} />
            <Kpi icon={<Coins size={15} />} tone="gold" label="Commission earned" value={<><small>USD</small>{fmtAmount(sent?.commissionTotal ?? '0')}</>}
              note="On transfers paid for in this period" />
            <Kpi icon={<Hourglass size={15} />} tone="orange" label="Waiting for cash" value={data.summary.byStatus.AWAITING_PAYMENT ?? 0}
              note="Created, sender hasn't paid yet" onClick={() => navigate('transactions', 'status', 'AWAITING_PAYMENT')} />
            <Kpi icon={<Wallet size={15} />} tone="gold" label="Ready to collect" value={data.summary.byStatus.FUNDED ?? 0}
              note="Paid for, recipient hasn't collected" onClick={() => navigate('transactions', 'status', 'FUNDED')} />
            <Kpi icon={<CircleCheck size={15} />} tone="green" label="Paid out" value={data.summary.byStatus.PAID_OUT ?? 0}
              note={paid ? `${fmtMoney(paid.payoutTotal)} handed over` : 'Nothing handed over yet'} />
          </div>

          <DailyChart days={data.daily} from={from} count={days} />

          <div className="grid2">
            <Section title="Waiting for cash" subtitle="Transfers created but not paid for yet, oldest first"
              actions={oldestFirst.length > 0 && <button className="link" onClick={() => navigate('transactions', 'status', 'AWAITING_PAYMENT')}>See all <ArrowRight size={14} /></button>}>
              {oldestFirst.length === 0
                ? <Empty title="Nothing waiting" icon={<CircleCheck size={30} />}>Every transfer has been paid for.</Empty>
                : (
                  <div className="list">
                    {oldestFirst.slice(0, 6).map((t) => (
                      <button key={t.id} className="list-row" onClick={() => navigate('transactions', t.id)}>
                        <div className="grow">
                          <span className="strong">{t.sender?.fullName ?? 'Unknown sender'}</span>
                          <span className="sub">{t.reference} · {t.sendingBranch.name} → {t.receivingBranch.name}</span>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <span className="num-lg">{fmtMoney(t.totalCollectAmount, t.sendCurrency)}</span>
                          <span className="sub">{ago(t.createdAt)}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
            </Section>

            <Section title="Settlements between branches" subtitle="Cash one branch collected that another branch paid out">
              {data.obligations.length === 0
                ? <Empty title="All square" icon={<Scale size={30} />}>No branch owes another branch money.</Empty>
                : (
                  <div className="list">
                    {data.obligations.map((o, i) => (
                      <div key={i} className="list-row">
                        <div className="grow">
                          <span className="strong">{branchName(o.owedByBranch)}</span> owes <span className="strong">{branchName(o.owedToBranch)}</span>
                          <span className="sub">{o.count} transfer{o.count === 1 ? '' : 's'} paid out by {branchName(o.owedToBranch)}</span>
                        </div>
                        <span className="num-lg">{fmtMoney(o.total, o.currency)}</span>
                      </div>
                    ))}
                  </div>
                )}
            </Section>
          </div>
        </>
      )}
    </>
  );
}

function Kpi({ icon, tone, label, value, note, onClick }: {
  icon: React.ReactNode; tone: 'ink' | 'gold' | 'orange' | 'green'; label: string; value: React.ReactNode; note: string; onClick?: () => void;
}) {
  const bg = { ink: 'var(--ink)', gold: 'var(--gold)', orange: 'var(--orange)', green: 'var(--green)' }[tone];
  const fg = tone === 'ink' ? 'var(--gold-light)' : tone === 'gold' ? 'var(--ink)' : '#fff';
  const body = (
    <>
      <div className="kpi-top"><span className="stat-icon" style={{ background: bg, color: fg }}>{icon}</span>{label}</div>
      <div className="kpi-value">{value}</div>
      <div className="kpi-note">{note}</div>
    </>
  );
  return onClick ? <button className="kpi" onClick={onClick} title="Show these transfers">{body}</button> : <div className="kpi">{body}</div>;
}

/** Rounds a maximum up to 1, 2, 2.5 or 5 × a power of ten, so gridlines land on readable numbers. */
function niceMax(v: number) {
  if (v <= 0) return 100;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 2.5, 5, 10].find((m) => m * p >= v) ?? 10) * p;
}

/** Single series (US dollars sent per day): one colour, no legend; hover a bar for its numbers; a table view for exact values. */
function DailyChart({ days, from, count }: { days: Daily['days']; from: Date; count: number }) {
  const [view, setView] = useState<'chart' | 'table'>('chart');
  if (count === 1) return null;
  const byDay = new Map(days.filter((d) => d.currency === 'USD').map((d) => [d.day.slice(0, 10), d]));
  const series = Array.from({ length: count }, (_, i) => {
    const day = isoDay(new Date(from.getTime() + i * DAY));
    const d = byDay.get(day);
    return { day, amount: Number(d?.sendTotal ?? 0), count: d?.count ?? 0, commission: d?.commissionTotal ?? '0', raw: d?.sendTotal ?? '0' };
  });
  const max = niceMax(Math.max(...series.map((s) => s.amount)));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const labelEvery = Math.ceil(count / 7);
  const total = series.reduce((a, s) => a + s.amount, 0);

  return (
    <Section title="Money sent per day" subtitle={`US dollars paid for by senders · ${fmtDay(series[0].day)} – ${fmtDay(series[series.length - 1].day)}`}
      actions={<Segmented value={view} options={[['chart', 'Chart'], ['table', 'Table']] as const} onChange={setView} />}>
      {total === 0 && view === 'chart' ? <Empty title="No money sent in this period" /> : view === 'chart' ? (
        <>
          <div className="chart" role="img" aria-label={`Bar chart of US dollars sent per day, ${count} days`}>
            <div className="chart-grid">
              {ticks.map((t) => (
                <div key={t} style={{ bottom: `${(t / max) * 100}%` }}><span>{t >= 1000 ? `${trimK(t / 1000)}k` : t}</span></div>
              ))}
            </div>
            <div className="chart-bars">
              {series.map((s) => (
                <div key={s.day} className="bar-col">
                  <div className={s.amount ? 'bar' : 'bar zero'} style={{ height: `${(s.amount / max) * 100}%` }} />
                  <div className="tip">
                    <b>{new Date(s.day).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</b><br />
                    {fmtMoney(s.raw)} sent · {s.count} transfer{s.count === 1 ? '' : 's'}<br />
                    {fmtMoney(s.commission)} commission
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="chart-x" aria-hidden>
            {series.map((s, i) => <span key={s.day}>{i % labelEvery === 0 ? fmtDay(s.day) : ''}</span>)}
          </div>
        </>
      ) : (
        <table>
          <thead><tr><th>Day</th><th className="num">Transfers</th><th className="num">Sent</th><th className="num">Commission</th></tr></thead>
          <tbody>
            {series.filter((s) => s.count > 0).reverse().map((s) => (
              <tr key={s.day}><td>{new Date(s.day).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</td>
                <td className="num">{s.count}</td><td className="num">{fmtMoney(s.raw)}</td><td className="num">{fmtMoney(s.commission)}</td></tr>
            ))}
            {series.every((s) => s.count === 0) && <tr><td colSpan={4} className="muted">No money sent in this period.</td></tr>}
          </tbody>
        </table>
      )}
      {view === 'chart' && total > 0 && <Badge>Total {fmtMoney(total.toFixed(2))}</Badge>}
    </Section>
  );
}
const trimK = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
