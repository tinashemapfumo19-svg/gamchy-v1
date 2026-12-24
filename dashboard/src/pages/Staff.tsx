import { useState } from 'react';
import { KeyRound, LogOut, Plus, RefreshCw, UserCheck, UserX } from 'lucide-react';
import { api } from '../api';
import type { PageProps, Session } from '../App';
import { navigate } from '../router';
import {
  Avatar, Badge, Drawer, Empty, ErrorBox, FormDialog, PageHeader, RowItem, Rows, SearchBox, Section, Segmented, ago, fmtDate,
  generatePassword, roleName, useAction, useLoad, type Tone,
} from '../ui';

interface User {
  id: string; username: string; fullName: string; email: string | null; active: boolean; mustChangePassword: boolean;
  lockedUntil: string | null; roles: string[]; branchIds: string[]; createdAt: string; lastLoginAt?: string | null;
}
interface Role { key: string; name: string; permissions: string[] }

const ROLE_HELP: Record<string, string> = {
  ADMINISTRATOR: 'Everything, in every branch',
  BRANCH_MANAGER: 'Reports and transfers for their branches',
  CASHIER: 'Creates transfers and takes cash',
  PAYOUT_OFFICER: 'Pays out cash to recipients',
};

function accountState(u: User): [string, Tone] {
  if (!u.active) return ['Deactivated', 'neutral'];
  if (u.lockedUntil && new Date(u.lockedUntil) > new Date()) return ['Locked', 'red'];
  if (u.mustChangePassword) return ['Must set password', 'orange'];
  return ['Active', 'green'];
}

type Filter = 'active' | 'all' | 'inactive';

export function Staff({ session, params }: PageProps) {
  const canManage = session.can('users.manage');
  const { data, error, reload } = useLoad(async () => {
    const [users, roles] = await Promise.all([api<{ users: User[] }>('/api/users'), api<{ roles: Role[] }>('/api/roles')]);
    return { users: users.users, roles: roles.roles };
  }, []);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('active');
  const [adding, setAdding] = useState(false);
  const branchName = (id: string) => session.branches.find((b) => b.id === id)?.name ?? 'Unknown branch';

  const q = query.trim().toLowerCase();
  const users = (data?.users ?? [])
    .filter((u) => (filter === 'all' ? true : filter === 'active' ? u.active : !u.active))
    .filter((u) => !q || `${u.fullName} ${u.username} ${u.email ?? ''}`.toLowerCase().includes(q))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));
  const selected = data?.users.find((u) => u.id === params[0]);

  return (
    <>
      <PageHeader title="Staff" subtitle="Who can sign in, what they can do, and which branches they work at."
        actions={canManage && data && <button className="primary" onClick={() => setAdding(true)}><Plus size={16} />Add staff member</button>} />
      <div className="filters">
        <SearchBox value={query} onChange={setQuery} placeholder="Search by name or username" />
        <Segmented value={filter} options={[['active', 'Active'], ['inactive', 'Deactivated'], ['all', 'Everyone']] as const} onChange={setFilter} />
      </div>
      <ErrorBox error={error} />
      <Section flush title={data ? `${users.length} ${users.length === 1 ? 'person' : 'people'}` : 'Loading…'}>
        {data && users.length === 0 ? <Empty title="Nobody matches">Try another search or filter.</Empty> : (
          <table className="clickable">
            <thead><tr><th>Name</th><th>Role</th><th>Branches</th><th>Status</th></tr></thead>
            <tbody>
              {users.map((u) => {
                const [label, tone] = accountState(u);
                return (
                  <tr key={u.id} className={u.id === params[0] ? 'selected' : ''} onClick={() => navigate('staff', u.id)}>
                    <td><div className="person"><Avatar name={u.fullName} size="sm" /><div>
                      <span className="strong">{u.fullName}</span>{u.id === session.me.id && <> <Badge tone="gold">You</Badge></>}
                      <span className="sub">{u.username}</span></div></div></td>
                    <td><div className="badges">{u.roles.map((r) => <Badge key={r} tone={r === 'ADMINISTRATOR' ? 'ink' : 'neutral'}>{roleName(r)}</Badge>)}</div></td>
                    <td>{u.roles.includes('ADMINISTRATOR') && u.branchIds.length === 0 ? <span className="muted">All branches</span>
                      : u.branchIds.map(branchName).join(', ') || <span className="muted">None yet</span>}</td>
                    <td><Badge tone={tone}>{label}</Badge></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Section>
      {selected && data && (
        <StaffDrawer key={selected.id} user={selected} roles={data.roles} session={session} canManage={canManage}
          onChanged={reload} onClose={() => navigate('staff')} />
      )}
      {adding && data && <AddStaff roles={data.roles} session={session} onClose={() => setAdding(false)} onCreated={reload} />}
    </>
  );
}

const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

function StaffDrawer({ user, roles, session, canManage, onChanged, onClose }: {
  user: User; roles: Role[]; session: Session; canManage: boolean; onChanged(): Promise<void>; onClose(): void;
}) {
  const [roleKeys, setRoleKeys] = useState(user.roles);
  const [branchIds, setBranchIds] = useState(user.branchIds);
  const [dialog, setDialog] = useState<'reset' | 'deactivate' | 'activate' | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const [label, tone] = accountState(user);
  const isMe = user.id === session.me.id;

  const save = (what: string, fn: () => Promise<unknown>) => void run(async () => {
    await fn();
    await onChanged();
    setSaved(what);
  });

  return (
    <Drawer title="Staff member" onClose={onClose}>
      <div className="hero">
        <div style={{ display: 'flex', justifyContent: 'center' }}><Avatar name={user.fullName} size="lg" /></div>
        <h2 style={{ marginTop: 10, fontSize: 20 }}>{user.fullName}</h2>
        <span className="muted">{user.username}{user.email && ` · ${user.email}`}</span>
        <div style={{ marginTop: 8 }}><Badge tone={tone}>{label}</Badge></div>
      </div>
      <ErrorBox error={error} />
      {saved && <p className="hint" role="status" style={{ textAlign: 'center' }}>{saved} saved.</p>}

      <Section title="Account">
        <Rows>
          <RowItem label="Added">{fmtDate(user.createdAt)}</RowItem>
          {user.lastLoginAt !== undefined && <RowItem label="Last signed in">{user.lastLoginAt ? ago(user.lastLoginAt) : 'Never'}</RowItem>}
          {user.lockedUntil && new Date(user.lockedUntil) > new Date() && <RowItem label="Locked until">{fmtDate(user.lockedUntil)}</RowItem>}
        </Rows>
      </Section>

      <Section title="Role" subtitle="What this person can do"
        actions={canManage && !sameSet(roleKeys, user.roles) && (
          <button className="primary" disabled={busy || roleKeys.length === 0}
            onClick={() => save('Role', () => api(`/api/users/${user.id}/roles`, { body: { roles: roleKeys } }))}>Save</button>
        )}>
        <div className="check-list">
          {roles.map((r) => (
            <label key={r.key} className="check-row">
              <input type="checkbox" checked={roleKeys.includes(r.key)} disabled={!canManage} onChange={() => setRoleKeys(toggle(roleKeys, r.key))} />
              <span>{r.name}<span className="sub">{ROLE_HELP[r.key] ?? `${r.permissions.length} permissions`}</span></span>
            </label>
          ))}
        </div>
      </Section>

      <Section title="Branches" subtitle={roleKeys.includes('ADMINISTRATOR') ? 'Administrators see every branch regardless' : 'Where this person works'}
        actions={canManage && !sameSet(branchIds, user.branchIds) && (
          <button className="primary" disabled={busy}
            onClick={() => save('Branches', () => api(`/api/users/${user.id}/branches`, { body: { branchIds } }))}>Save</button>
        )}>
        <div className="check-list">
          {session.branches.map((b) => (
            <label key={b.id} className="check-row">
              <input type="checkbox" checked={branchIds.includes(b.id)} disabled={!canManage} onChange={() => setBranchIds(toggle(branchIds, b.id))} />
              <span>{b.name}<span className="sub">{b.code}{!b.active && ' · closed'}</span></span>
            </label>
          ))}
        </div>
      </Section>

      {canManage && (
        <Section title="Security">
          <div className="drawer-actions">
            <button onClick={() => setDialog('reset')}><KeyRound size={15} />Reset password</button>
            <button disabled={busy} onClick={() => save('Sign-out', () => api(`/api/users/${user.id}/revoke-sessions`, { method: 'POST' }))}>
              <LogOut size={15} />Sign out everywhere
            </button>
            {user.active
              ? <button className="danger" disabled={isMe} title={isMe ? "You can't deactivate yourself" : undefined} onClick={() => setDialog('deactivate')}><UserX size={15} />Deactivate</button>
              : <button onClick={() => setDialog('activate')}><UserCheck size={15} />Reactivate</button>}
          </div>
        </Section>
      )}

      {dialog === 'reset' && <ResetPassword user={user} onClose={() => setDialog(null)} onDone={() => { setSaved('New password'); return onChanged(); }} />}
      {dialog === 'deactivate' && (
        <FormDialog narrow danger reason title={`Deactivate ${user.fullName}?`} submitLabel="Deactivate"
          description="They are signed out at once and can't sign in again until reactivated. Their history stays."
          onClose={() => setDialog(null)} onSubmit={async (reason) => { await api(`/api/users/${user.id}/deactivate`, { body: { reason } }); await onChanged(); }} />
      )}
      {dialog === 'activate' && (
        <FormDialog narrow reason title={`Reactivate ${user.fullName}?`} submitLabel="Reactivate" description="They can sign in again with their current password."
          onClose={() => setDialog(null)} onSubmit={async (reason) => { await api(`/api/users/${user.id}/activate`, { body: { reason } }); await onChanged(); }} />
      )}
    </Drawer>
  );
}

function PasswordField({ value, onChange }: { value: string; onChange(v: string): void }) {
  return (
    <label>Temporary password
      <div style={{ display: 'flex', gap: 8 }}>
        <input value={value} onChange={(e) => onChange(e.target.value)} required minLength={12} style={{ flex: 1, fontFamily: 'ui-monospace, monospace' }} />
        <button type="button" onClick={() => onChange(generatePassword())}><RefreshCw size={14} />New</button>
      </div>
      <span className="hint">Give this to them in person. They choose their own password the first time they sign in.</span>
    </label>
  );
}

function ResetPassword({ user, onClose, onDone }: { user: User; onClose(): void; onDone(): Promise<void> }) {
  const [pw, setPw] = useState(generatePassword);
  return (
    <FormDialog narrow reason title={`Reset ${user.fullName}'s password`} submitLabel="Reset password"
      description="Their current sessions end and they must set a new password when they next sign in."
      onClose={onClose} onSubmit={async (reason) => { await api(`/api/users/${user.id}/reset-password`, { body: { temporaryPassword: pw, reason } }); await onDone(); }}>
      <PasswordField value={pw} onChange={setPw} />
    </FormDialog>
  );
}

function AddStaff({ roles, session, onClose, onCreated }: { roles: Role[]; session: Session; onClose(): void; onCreated(): Promise<void> }) {
  const [f, setF] = useState({ fullName: '', username: '', email: '', role: 'CASHIER', branchId: '', temporaryPassword: generatePassword() });
  const [usernameTouched, setUsernameTouched] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const suggest = (name: string) => name.trim().toLowerCase().replace(/[^a-z\s.]/g, '').split(/\s+/).filter(Boolean).join('.');
  const needsBranch = f.role !== 'ADMINISTRATOR';

  return (
    <FormDialog title="Add staff member" submitLabel="Add staff member" onClose={onClose}
      description="They'll use these details to sign in to the branch app or this dashboard."
      onSubmit={async () => {
        await api('/api/users', { body: {
          username: f.username.trim(), fullName: f.fullName.trim(), email: f.email.trim() || undefined, temporaryPassword: f.temporaryPassword,
          roles: [f.role], branchIds: f.branchId ? [f.branchId] : [],
        } });
        await onCreated();
      }}>
      <div className="form-grid">
        <label className="full">Full name
          <input value={f.fullName} required autoFocus
            onChange={(e) => setF({ ...f, fullName: e.target.value, username: usernameTouched ? f.username : suggest(e.target.value) })} />
        </label>
        <label>Username<input value={f.username} required onChange={(e) => { setUsernameTouched(true); set('username')(e); }} /></label>
        <label><span>Email <span className="opt">optional</span></span><input type="email" value={f.email} onChange={set('email')} /></label>
        <label>Role
          <select value={f.role} onChange={set('role')}>{roles.map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}</select>
          <span className="hint">{ROLE_HELP[f.role]}</span>
        </label>
        <label>Branch
          <select value={f.branchId} onChange={set('branchId')} required={needsBranch}>
            <option value="">{needsBranch ? 'Choose a branch' : 'All branches'}</option>
            {session.branches.filter((b) => b.active).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
        <div className="full"><PasswordField value={f.temporaryPassword} onChange={(v) => setF({ ...f, temporaryPassword: v })} /></div>
      </div>
    </FormDialog>
  );
}
