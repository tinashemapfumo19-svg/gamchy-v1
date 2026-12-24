import { useState } from 'react';
import { ArrowRight, Clock, MapPin, Pause, Pencil, Phone, Play, Plus, Power } from 'lucide-react';
import { api } from '../api';
import type { PageProps } from '../App';
import { Badge, Empty, ErrorBox, FormDialog, PageHeader, Section, countryName, useLoad } from '../ui';

interface BranchRow {
  id: string; code: string; name: string; countryCode: string; currency: string; timezone: string;
  address: string | null; contactPhone: string | null; active: boolean;
}
interface Country { id: string; code: string; name: string; active: boolean }
interface Route { id: string; sendingCountryCode: string; receivingCountryCode: string; active: boolean }

const TIMEZONES = ['Africa/Harare', 'Africa/Lusaka', 'Africa/Johannesburg', 'Africa/Gaborone', 'Africa/Blantyre', 'Africa/Maputo', 'Africa/Dar_es_Salaam', 'Africa/Nairobi'];

type Dialog =
  | { kind: 'add-branch' } | { kind: 'edit-branch'; branch: BranchRow } | { kind: 'toggle-branch'; branch: BranchRow }
  | { kind: 'add-route' } | { kind: 'toggle-route'; route: Route };

export function Branches({ session }: PageProps) {
  const canManageBranches = session.can('branches.manage');
  const canManageRoutes = session.can('config.manage');
  const { data, error, reload } = useLoad(async () => {
    const [branches, countries, routes] = await Promise.all([
      api<{ branches: BranchRow[] }>('/api/branches'),
      api<{ countries: Country[] }>('/api/admin/countries'),
      api<{ routes: Route[] }>('/api/admin/routes'),
    ]);
    return { branches: branches.branches, countries: countries.countries, routes: routes.routes };
  }, []);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const names = Object.fromEntries((data?.countries ?? []).map((c) => [c.code, c.name]));
  const country = (code: string) => countryName(code, names);
  const branches = [...(data?.branches ?? [])].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));

  return (
    <>
      <PageHeader title="Branches" subtitle="Where money is sent from and paid out. Every branch works in US dollars."
        actions={canManageBranches && data && <button className="primary" onClick={() => setDialog({ kind: 'add-branch' })}><Plus size={16} />Add branch</button>} />
      <ErrorBox error={error} />

      {data && (
        <div className="tiles">
          {branches.map((b) => (
            <article key={b.id} className={b.active ? 'tile' : 'tile off'}>
              <div className="tile-head">
                <div><h2>{b.name}</h2><span className="sub">{b.code}</span></div>
                <Badge tone={b.active ? 'green' : 'neutral'}>{b.active ? 'Open' : 'Closed'}</Badge>
              </div>
              <div className="meta">
                <span><MapPin size={14} />{b.address ? `${b.address}, ${country(b.countryCode)}` : country(b.countryCode)}</span>
                {b.contactPhone && <span><Phone size={14} />{b.contactPhone}</span>}
                <span><Clock size={14} />{b.timezone.replace('Africa/', '').replaceAll('_', ' ')} time</span>
              </div>
              {canManageBranches && (
                <div className="tile-foot">
                  <button className="row-btn" onClick={() => setDialog({ kind: 'edit-branch', branch: b })}><Pencil size={14} />Edit</button>
                  <button className={b.active ? 'row-btn danger' : 'row-btn'} onClick={() => setDialog({ kind: 'toggle-branch', branch: b })}>
                    <Power size={14} />{b.active ? 'Close branch' : 'Reopen'}
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      {data && (
        <Section title="Where money can go" subtitle="A transfer is only allowed between countries with an open route."
          actions={canManageRoutes && <button onClick={() => setDialog({ kind: 'add-route' })}><Plus size={15} />Add route</button>}>
          {data.routes.length === 0 ? <Empty title="No routes yet">Add a route so branches can send money to each other.</Empty> : (
            <div className="list">
              {data.routes.map((r) => (
                <div key={r.id} className="list-row">
                  <div className="grow">
                    <span className="strong">{country(r.sendingCountryCode)}</span>
                    <ArrowRight size={14} style={{ verticalAlign: -2, margin: '0 8px', color: 'var(--gray)' }} />
                    <span className="strong">{country(r.receivingCountryCode)}</span>
                  </div>
                  <Badge tone={r.active ? 'green' : 'orange'}>{r.active ? 'Open' : 'Paused'}</Badge>
                  {canManageRoutes && (
                    <button className="row-btn" onClick={() => setDialog({ kind: 'toggle-route', route: r })}>
                      {r.active ? <><Pause size={14} />Pause</> : <><Play size={14} />Resume</>}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </Section>
      )}

      {data && dialog?.kind === 'add-branch' && <BranchForm countries={data.countries} onClose={() => setDialog(null)} onSaved={reload} />}
      {data && dialog?.kind === 'edit-branch' && <BranchForm branch={dialog.branch} countries={data.countries} onClose={() => setDialog(null)} onSaved={reload} />}
      {dialog?.kind === 'toggle-branch' && (
        <FormDialog narrow reason danger={dialog.branch.active} onClose={() => setDialog(null)}
          title={dialog.branch.active ? `Close ${dialog.branch.name}?` : `Reopen ${dialog.branch.name}?`}
          submitLabel={dialog.branch.active ? 'Close branch' : 'Reopen branch'}
          description={dialog.branch.active
            ? 'No new transfers can be sent from or paid out at this branch. Existing transfers and history are kept.'
            : 'The branch can send and pay out transfers again.'}
          onSubmit={async (reason) => {
            await api(`/api/admin/branches/${dialog.branch.id}`, { method: 'PATCH', body: { active: !dialog.branch.active, reason } });
            await reload();
          }} />
      )}
      {data && dialog?.kind === 'add-route' && <RouteForm countries={data.countries} routes={data.routes} onClose={() => setDialog(null)} onSaved={reload} />}
      {dialog?.kind === 'toggle-route' && (
        <FormDialog narrow reason danger={dialog.route.active} onClose={() => setDialog(null)}
          title={`${dialog.route.active ? 'Pause' : 'Resume'} ${country(dialog.route.sendingCountryCode)} → ${country(dialog.route.receivingCountryCode)}?`}
          submitLabel={dialog.route.active ? 'Pause route' : 'Resume route'}
          description={dialog.route.active ? 'New transfers on this route are refused. Transfers already created can still be paid out.' : 'New transfers on this route are allowed again.'}
          onSubmit={async (reason) => {
            await api(`/api/admin/routes/${dialog.route.id}`, { method: 'PATCH', body: { active: !dialog.route.active, reason } });
            await reload();
          }} />
      )}
    </>
  );
}

function BranchForm({ branch, countries, onClose, onSaved }: { branch?: BranchRow; countries: Country[]; onClose(): void; onSaved(): Promise<void> }) {
  const [f, setF] = useState({
    code: branch?.code ?? '', name: branch?.name ?? '', countryCode: branch?.countryCode ?? countries.find((c) => c.active)?.code ?? '',
    timezone: branch?.timezone ?? 'Africa/Harare', address: branch?.address ?? '', contactPhone: branch?.contactPhone ?? '',
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const zones = TIMEZONES.includes(f.timezone) ? TIMEZONES : [f.timezone, ...TIMEZONES];
  return (
    <FormDialog reason title={branch ? `Edit ${branch.name}` : 'Add branch'} submitLabel={branch ? 'Save changes' : 'Add branch'} onClose={onClose}
      description={branch ? undefined : 'The branch works in US dollars, like every other branch.'}
      onSubmit={async (reason) => {
        const details = { name: f.name.trim(), timezone: f.timezone, address: f.address.trim() || null, contactPhone: f.contactPhone.trim() || null, reason };
        if (branch) await api(`/api/admin/branches/${branch.id}`, { method: 'PATCH', body: details });
        else await api('/api/admin/branches', { body: { ...details, code: f.code.trim().toUpperCase(), countryCode: f.countryCode } });
        await onSaved();
      }}>
      <div className="form-grid">
        <label className="full">Branch name<input value={f.name} onChange={set('name')} required autoFocus placeholder="e.g. Bulawayo Main" /></label>
        <label>Branch code
          <input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} required disabled={!!branch} placeholder="e.g. BYO-001" />
          <span className="hint">{branch ? "Codes can't change." : 'Short ID used on receipts. Letters, digits, dashes.'}</span>
        </label>
        <label>Country
          <select value={f.countryCode} onChange={set('countryCode')} disabled={!!branch} required>
            {countries.filter((c) => c.active || c.code === f.countryCode).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </label>
        <label className="full"><span>Street address <span className="opt">optional</span></span><input value={f.address} onChange={set('address')} /></label>
        <label><span>Phone <span className="opt">optional</span></span><input value={f.contactPhone} onChange={set('contactPhone')} placeholder="+263…" /></label>
        <label>Time zone
          <select value={f.timezone} onChange={set('timezone')}>{zones.map((z) => <option key={z} value={z}>{z.replace('Africa/', '').replaceAll('_', ' ')}</option>)}</select>
        </label>
      </div>
    </FormDialog>
  );
}

function RouteForm({ countries, routes, onClose, onSaved }: { countries: Country[]; routes: Route[]; onClose(): void; onSaved(): Promise<void> }) {
  const active = countries.filter((c) => c.active);
  const [from, setFrom] = useState(active[0]?.code ?? '');
  const [to, setTo] = useState(active[1]?.code ?? active[0]?.code ?? '');
  const exists = routes.some((r) => r.sendingCountryCode === from && r.receivingCountryCode === to);
  return (
    <FormDialog narrow reason title="Add route" submitLabel="Add route" onClose={onClose}
      description="Allow transfers from one country to another. Add the reverse route separately if money should flow both ways."
      onSubmit={async (reason) => { await api('/api/admin/routes', { body: { sendingCountryCode: from, receivingCountryCode: to, reason } }); await onSaved(); }}>
      <div className="form-grid">
        <label>From<select value={from} onChange={(e) => setFrom(e.target.value)}>{active.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
        <label>To<select value={to} onChange={(e) => setTo(e.target.value)}>{active.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
      </div>
      {exists && <p className="hint" style={{ margin: 0 }}>This route already exists. Resume it from the list instead.</p>}
    </FormDialog>
  );
}
