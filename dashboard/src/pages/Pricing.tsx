import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { PageProps } from '../App';
import {
  Badge, DECIMAL, Empty, ErrorBox, FormDialog, PageHeader, Section, countryName, fmtDate, fmtMoney, shiftDecimal, trimNum, useLoad,
} from '../ui';

interface Fee {
  id: string; name: string; routeId: string | null; sendCurrency: string | null; customerCategory: string | null;
  minAmount: string | null; maxAmount: string | null; percentage: string | null; fixedFee: string | null;
  minCommission: string | null; maxCommission: string | null; priority: number; effectiveFrom: string; effectiveTo: string | null; active: boolean;
}
interface Route { id: string; sendingCountryCode: string; receivingCountryCode: string; active: boolean }
interface Limit {
  id: string; scope: string; scopeRef: string | null; currency: string; minAmount: string | null; maxAmount: string | null;
  dailySendLimit: string | null; dailyReceiveLimit: string | null; effectiveFrom: string;
}
interface Country { code: string; name: string; active: boolean }
interface UserLite { id: string; fullName: string; username: string; active: boolean }

const usd = (v: string | null) => (v ? fmtMoney(trimNum(v)) : null);
const pctText = (fraction: string | null) => (fraction && Number(fraction) ? `${trimNum(shiftDecimal(trimNum(fraction), 2))}%` : null);

/** "3% + USD 1.00 · at least USD 2.00 · at most USD 50.00" */
function feeSentence(f: Fee) {
  const parts = [pctText(f.percentage), Number(f.fixedFee) ? usd(f.fixedFee) : null].filter(Boolean);
  const main = parts.length ? parts.join(' + ') : 'Free';
  const bounds = [f.minCommission && `at least ${usd(f.minCommission)}`, f.maxCommission && `at most ${usd(f.maxCommission)}`].filter(Boolean);
  return { main, bounds: bounds.join(' · ') };
}
const band = (min: string | null, max: string | null) =>
  !min && !max ? 'Any amount' : !max ? `${usd(min)} and up` : !min ? `Up to ${usd(max)}` : `${usd(min)} – ${usd(max)}`;

export function Pricing({ session }: PageProps) {
  const canManage = session.can('config.manage');
  const [history, setHistory] = useState(false);
  const { data, error, reload } = useLoad(async () => {
    const [fees, routes, limits, countries, users] = await Promise.all([
      api<{ fees: Fee[] }>('/api/admin/fees', { query: { history: String(history) } }),
      api<{ routes: Route[] }>('/api/admin/routes'),
      api<{ limits: Limit[] }>('/api/admin/limits'),
      api<{ countries: Country[] }>('/api/admin/countries'),
      session.can('users.read') ? api<{ users: UserLite[] }>('/api/users') : Promise.resolve({ users: [] as UserLite[] }),
    ]);
    return { fees: fees.fees, routes: routes.routes, limits: limits.limits, countries: countries.countries, users: users.users };
  }, [history]);
  const [dialog, setDialog] = useState<
    { kind: 'fee'; fee?: Fee } | { kind: 'remove-fee'; fee: Fee } | { kind: 'limit' } | { kind: 'remove-limit'; limit: Limit } | null
  >(null);

  const names = Object.fromEntries((data?.countries ?? []).map((c) => [c.code, c.name]));
  const routeName = (id: string | null) => {
    const r = data?.routes.find((x) => x.id === id);
    return r ? `${countryName(r.sendingCountryCode, names)} → ${countryName(r.receivingCountryCode, names)}` : 'Every route';
  };
  const scopeName = (l: Limit) => {
    switch (l.scope) {
      case 'GLOBAL': return ['Everyone', null];
      case 'CURRENCY': return [`All ${l.currency} transfers`, null];
      case 'COUNTRY': return [countryName(l.scopeRef ?? '', names), 'Country'];
      case 'BRANCH': return [session.branches.find((b) => b.code === l.scopeRef)?.name ?? l.scopeRef, 'Branch'];
      case 'EMPLOYEE': return [data?.users.find((u) => u.id === l.scopeRef)?.fullName ?? 'A staff member', 'Staff member'];
      case 'CUSTOMER': return ['One customer', `Customer ${l.scopeRef?.slice(0, 8)}`];
      default: return [l.scope, l.scopeRef];
    }
  };
  const fees = data?.fees ?? [];

  return (
    <>
      <PageHeader title="Fees & limits" subtitle="What senders pay on top of the amount they send, and how much can move." />
      <ErrorBox error={error} />

      <Section title="Fees" subtitle="When more than one fee could apply, the lowest priority number wins."
        actions={<>
          <label className="check-row" style={{ padding: '4px 8px' }}><input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} />Show past versions</label>
          {canManage && <button className="primary" onClick={() => setDialog({ kind: 'fee' })}><Plus size={15} />Add fee</button>}
        </>}>
        {data && fees.length === 0 ? <Empty title="No fees set">Transfers can't be created until at least one fee applies.</Empty> : (
          <table>
            <thead><tr><th>Fee</th><th>Charge</th><th>Applies to</th><th className="num">Priority</th><th /></tr></thead>
            <tbody>
              {fees.map((f) => {
                const s = feeSentence(f);
                const closed = !!f.effectiveTo || !f.active;
                return (
                  <tr key={f.id} className={closed ? 'closed' : ''}>
                    <td><span className="strong">{f.name}</span><span className="sub">{closed ? `Ended ${fmtDate(f.effectiveTo)}` : `Since ${fmtDate(f.effectiveFrom)}`}</span></td>
                    <td><span className="num-lg">{s.main}</span>{s.bounds && <span className="sub">{s.bounds}</span>}</td>
                    <td>{routeName(f.routeId)}<span className="sub">{band(f.minAmount, f.maxAmount)}{f.customerCategory && ` · ${f.customerCategory} customers`}</span></td>
                    <td className="num">{f.priority}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {closed ? <Badge>Past version</Badge> : canManage && (
                        <>
                          <button className="row-btn" onClick={() => setDialog({ kind: 'fee', fee: f })}><Pencil size={14} />Edit</button>
                          <button className="row-btn danger" onClick={() => setDialog({ kind: 'remove-fee', fee: f })}><Trash2 size={14} />Remove</button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="hint" style={{ margin: '12px 0 0' }}>Changing a fee starts a new version. Transfers already created keep the fee they were quoted.</p>
      </Section>

      <Section title="Limits" subtitle="Caps on single transfers and on what one sender or recipient can move per day, in US dollars."
        actions={canManage && <button className="primary" onClick={() => setDialog({ kind: 'limit' })}><Plus size={15} />Add limit</button>}>
        {data && data.limits.length === 0 ? <Empty title="No limits">Any amount can be sent.</Empty> : (
          <table>
            <thead><tr><th>Who</th><th>Per transfer</th><th className="num">Sent per day</th><th className="num">Received per day</th><th /></tr></thead>
            <tbody>
              {data?.limits.map((l) => {
                const [who, kind] = scopeName(l);
                return (
                  <tr key={l.id}>
                    <td><span className="strong">{who}</span>{kind && <span className="sub">{kind}</span>}</td>
                    <td>{band(l.minAmount, l.maxAmount)}</td>
                    <td className="num">{usd(l.dailySendLimit) ?? <span className="muted">No cap</span>}</td>
                    <td className="num">{usd(l.dailyReceiveLimit) ?? <span className="muted">No cap</span>}</td>
                    <td style={{ textAlign: 'right' }}>{canManage && <button className="row-btn danger" onClick={() => setDialog({ kind: 'remove-limit', limit: l })}><Trash2 size={14} />Remove</button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="hint" style={{ margin: '12px 0 0' }}>When several limits apply to a transfer, the strictest one counts.</p>
      </Section>

      {data && dialog?.kind === 'fee' && <FeeForm fee={dialog.fee} routes={data.routes} routeName={routeName} onClose={() => setDialog(null)} onSaved={reload} />}
      {dialog?.kind === 'remove-fee' && (
        <FormDialog narrow danger reason title={`Remove "${dialog.fee.name}"?`} submitLabel="Remove fee" onClose={() => setDialog(null)}
          description="New transfers stop using this fee. If no other fee applies to a route, transfers on it are refused."
          onSubmit={async (reason) => { await api(`/api/admin/fees/${dialog.fee.id}/deactivate`, { body: { reason } }); await reload(); }} />
      )}
      {data && dialog?.kind === 'limit' && (
        <LimitForm countries={data.countries} users={data.users} branches={session.branches} onClose={() => setDialog(null)} onSaved={reload} />
      )}
      {dialog?.kind === 'remove-limit' && (
        <FormDialog narrow danger reason title="Remove this limit?" submitLabel="Remove limit" onClose={() => setDialog(null)}
          description="Transfers are no longer checked against it."
          onSubmit={async (reason) => { await api(`/api/admin/limits/${dialog.limit.id}/deactivate`, { body: { reason } }); await reload(); }} />
      )}
    </>
  );
}

function Money({ label, value, onChange, hint, optional = true }: { label: string; value: string; onChange(v: string): void; hint?: string; optional?: boolean }) {
  return (
    <label>{label}
      <div className="affix pre"><span>USD</span><input value={value} onChange={(e) => onChange(e.target.value)} inputMode="decimal" placeholder={optional ? 'Optional' : ''} pattern="\d+(\.\d{1,2})?" /></div>
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

function FeeForm({ fee, routes, routeName, onClose, onSaved }: {
  fee?: Fee; routes: Route[]; routeName(id: string | null): string; onClose(): void; onSaved(): Promise<void>;
}) {
  const clean = (v: string | null) => (v ? trimNum(v) : '');
  const [f, setF] = useState({
    name: fee?.name ?? '', routeId: fee?.routeId ?? '', customerCategory: fee?.customerCategory ?? '',
    minAmount: clean(fee?.minAmount ?? null), maxAmount: clean(fee?.maxAmount ?? null),
    percent: fee?.percentage ? trimNum(shiftDecimal(trimNum(fee.percentage), 2)) : '', fixedFee: clean(fee?.fixedFee ?? null),
    minCommission: clean(fee?.minCommission ?? null), maxCommission: clean(fee?.maxCommission ?? null), priority: String(fee?.priority ?? 100),
  });
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const opt = (v: string) => (v.trim() === '' ? null : v.trim());
  const example = (() => {
    const amount = 100;
    let c = (f.percent && DECIMAL.test(f.percent) ? amount * Number(f.percent) / 100 : 0) + (DECIMAL.test(f.fixedFee) ? Number(f.fixedFee) : 0);
    if (DECIMAL.test(f.minCommission)) c = Math.max(c, Number(f.minCommission));
    if (DECIMAL.test(f.maxCommission)) c = Math.min(c, Number(f.maxCommission));
    return `Sending USD 100.00 costs the sender ${fmtMoney((amount + c).toFixed(2))} (USD ${c.toFixed(2)} fee).`;
  })();

  return (
    <FormDialog reason title={fee ? `Change "${fee.name}"` : 'Add fee'} submitLabel={fee ? 'Save new version' : 'Add fee'} onClose={onClose}
      description={fee ? 'Saving starts a new version from now. Transfers already created keep the old fee.' : undefined}
      onSubmit={async (reason) => {
        if (f.percent && !DECIMAL.test(f.percent)) throw new Error('Percentage must be a number, like 3 or 2.5');
        const body = {
          name: f.name.trim(), routeId: opt(f.routeId), sendCurrency: null, customerCategory: opt(f.customerCategory),
          minAmount: opt(f.minAmount), maxAmount: opt(f.maxAmount), percentage: f.percent.trim() ? shiftDecimal(f.percent, -2) : null,
          fixedFee: opt(f.fixedFee), minCommission: opt(f.minCommission), maxCommission: opt(f.maxCommission), priority: Number(f.priority), reason,
        };
        if (fee) await api(`/api/admin/fees/${fee.id}`, { method: 'PATCH', body });
        else await api('/api/admin/fees', { body });
        await onSaved();
      }}>
      <div className="form-grid">
        <label className="full">Name<input value={f.name} onChange={(e) => set('name')(e.target.value)} required autoFocus={!fee} placeholder="e.g. Standard fee" /></label>
        <div className="fieldset-title full">What the sender pays</div>
        <label>Percentage of amount
          <div className="affix post"><input value={f.percent} onChange={(e) => set('percent')(e.target.value)} inputMode="decimal" placeholder="0" /><span>%</span></div>
        </label>
        <Money label="Plus a fixed fee" value={f.fixedFee} onChange={set('fixedFee')} />
        <Money label="Minimum fee" value={f.minCommission} onChange={set('minCommission')} />
        <Money label="Maximum fee" value={f.maxCommission} onChange={set('maxCommission')} />
        <p className="hint full" style={{ margin: 0 }}>{example}</p>
        <div className="fieldset-title full">When it applies</div>
        <label>Route
          <select value={f.routeId} onChange={(e) => set('routeId')(e.target.value)}>
            <option value="">Every route</option>
            {routes.map((r) => <option key={r.id} value={r.id}>{routeName(r.id)}</option>)}
          </select>
        </label>
        <label><span>Customer category <span className="opt">optional</span></span>
          <input value={f.customerCategory} onChange={(e) => set('customerCategory')(e.target.value)} placeholder="Everyone" />
        </label>
        <Money label="Amounts from" value={f.minAmount} onChange={set('minAmount')} />
        <Money label="Amounts up to" value={f.maxAmount} onChange={set('maxAmount')} />
        <label>Priority<input type="number" min={0} value={f.priority} onChange={(e) => set('priority')(e.target.value)} required />
          <span className="hint">Lower wins when fees overlap.</span></label>
      </div>
    </FormDialog>
  );
}

type Scope = 'GLOBAL' | 'COUNTRY' | 'BRANCH' | 'EMPLOYEE' | 'CUSTOMER';

function LimitForm({ countries, users, branches, onClose, onSaved }: {
  countries: Country[]; users: UserLite[]; branches: PageProps['session']['branches']; onClose(): void; onSaved(): Promise<void>;
}) {
  const [scope, setScope] = useState<Scope>('GLOBAL');
  const [ref, setRef] = useState('');
  const [f, setF] = useState({ minAmount: '', maxAmount: '', dailySendLimit: '', dailyReceiveLimit: '' });
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const opt = (v: string) => (v.trim() === '' ? null : v.trim());
  const choose = (s: Scope) => { setScope(s); setRef(''); };

  return (
    <FormDialog reason title="Add limit" submitLabel="Add limit" onClose={onClose}
      onSubmit={async (reason) => {
        if (!Object.values(f).some((v) => v.trim())) throw new Error('Enter at least one amount.');
        await api('/api/admin/limits', { body: {
          scope, scopeRef: scope === 'GLOBAL' ? null : ref.trim(), currency: 'USD',
          minAmount: opt(f.minAmount), maxAmount: opt(f.maxAmount), dailySendLimit: opt(f.dailySendLimit), dailyReceiveLimit: opt(f.dailyReceiveLimit), reason,
        } });
        await onSaved();
      }}>
      <div className="form-grid">
        <label>Applies to
          <select value={scope} onChange={(e) => choose(e.target.value as Scope)}>
            <option value="GLOBAL">Everyone</option><option value="COUNTRY">A country</option><option value="BRANCH">A branch</option>
            {users.length > 0 && <option value="EMPLOYEE">A staff member</option>}<option value="CUSTOMER">One customer</option>
          </select>
        </label>
        {scope === 'COUNTRY' && <label>Country<select value={ref} onChange={(e) => setRef(e.target.value)} required><option value="">Choose…</option>
          {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>}
        {scope === 'BRANCH' && <label>Branch<select value={ref} onChange={(e) => setRef(e.target.value)} required><option value="">Choose…</option>
          {branches.map((b) => <option key={b.id} value={b.code}>{b.name}</option>)}</select></label>}
        {scope === 'EMPLOYEE' && <label>Staff member<select value={ref} onChange={(e) => setRef(e.target.value)} required><option value="">Choose…</option>
          {users.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}</select></label>}
        {scope === 'CUSTOMER' && <label>Customer ID<input value={ref} onChange={(e) => setRef(e.target.value)} required placeholder="From the customer's record" /></label>}
        {scope === 'GLOBAL' && <div />}
        <div className="fieldset-title full">Each transfer</div>
        <Money label="At least" value={f.minAmount} onChange={set('minAmount')} />
        <Money label="At most" value={f.maxAmount} onChange={set('maxAmount')} />
        <div className="fieldset-title full">Per day</div>
        <Money label="Sent at most" value={f.dailySendLimit} onChange={set('dailySendLimit')} />
        <Money label="Received at most" value={f.dailyReceiveLimit} onChange={set('dailyReceiveLimit')} />
      </div>
    </FormDialog>
  );
}
