import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeftRight, BadgePercent, Building2, ChartPie, LogOut, MessageCircle, ScrollText, Settings as SettingsIcon, Smartphone,
  Users as UsersIcon, type LucideIcon,
} from 'lucide-react';
import { AGENT_APP_URL, api, openAgentApp, setUnauthorizedHandler, takeHandoffCode, tokenStore, type Branch, type Me } from './api';
import { SignIn } from './pages/Login';
import markUrl from './assets/gamchy-mark.png';
import wordmarkUrl from './assets/gamchy-wordmark.png';
import { Overview } from './pages/Overview';
import { Transactions } from './pages/Transactions';
import { Staff } from './pages/Staff';
import { Branches } from './pages/Branches';
import { Pricing } from './pages/Pricing';
import { WhatsApp } from './pages/WhatsApp';
import { Settings } from './pages/Settings';
import { Activity } from './pages/Activity';
import { navigate, useRoute } from './router';
import { Avatar, PageBoundary, roleName } from './ui';

export interface Session { me: Me; branches: Branch[]; can(p: string): boolean }
export interface PageProps { session: Session; params: string[] }

interface PageDef { key: string; label: string; perm: string; icon: LucideIcon; render(p: PageProps): React.ReactNode }
/** The sidebar, grouped by what people come to do. Each page shows only with the permission it needs. */
const NAV: ReadonlyArray<{ group: string; pages: PageDef[] }> = [
  { group: 'Money', pages: [
    { key: 'overview', label: 'Overview', perm: 'reports.read', icon: ChartPie, render: (p) => <Overview {...p} /> },
    { key: 'transactions', label: 'Transactions', perm: 'transactions.read', icon: ArrowLeftRight, render: (p) => <Transactions {...p} /> },
  ] },
  { group: 'Manage', pages: [
    { key: 'staff', label: 'Staff', perm: 'users.read', icon: UsersIcon, render: (p) => <Staff {...p} /> },
    { key: 'branches', label: 'Branches', perm: 'config.read', icon: Building2, render: (p) => <Branches {...p} /> },
    { key: 'pricing', label: 'Fees & limits', perm: 'config.read', icon: BadgePercent, render: (p) => <Pricing {...p} /> },
    { key: 'whatsapp', label: 'WhatsApp', perm: 'config.read', icon: MessageCircle, render: (p) => <WhatsApp {...p} /> },
    { key: 'settings', label: 'Settings', perm: 'config.read', icon: SettingsIcon, render: (p) => <Settings {...p} /> },
  ] },
  { group: 'Oversight', pages: [
    { key: 'activity', label: 'Activity log', perm: 'audit.read', icon: ScrollText, render: (p) => <Activity {...p} /> },
  ] },
];

export default function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [booting, setBooting] = useState(true);
  const route = useRoute();
  const [justSignedIn, setJustSignedIn] = useState(false);

  const signOut = useCallback(() => { tokenStore.clear(); setMe(null); setJustSignedIn(false); }, []);
  const load = useCallback(async () => {
    const profile = await api<Me>('/api/auth/me');
    if (!profile.mustChangePassword) setBranches((await api<{ branches: Branch[] }>('/api/branches')).branches);
    setMe(profile);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(signOut);
    void (async () => {
      // Arriving from the agent app with a single-use hand-off code: exchange it for a session here.
      const code = takeHandoffCode();
      if (code) {
        try {
          const res = await api<{ token: string }>('/api/auth/handoff/redeem', { body: { code } });
          tokenStore.set(res.token);
        } catch { /* expired or used: fall back to the sign-in page */ }
      }
      if (tokenStore.get()) await load().catch(signOut);
      setBooting(false);
    })();
  }, [load, signOut]);

  const logout = async () => { await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined); signOut(); };

  if (booting) return <div className="center"><div className="spinner" /></div>;
  const needsSignInPage = !me || me.mustChangePassword || !me.workspaces.includes('dashboard') || (justSignedIn && me.home === 'agent');
  if (needsSignInPage) {
    return (
      <SignIn me={me} justSignedIn={justSignedIn} onSignOut={() => void logout()} onStay={() => setJustSignedIn(false)}
        onSignedIn={async () => { setJustSignedIn(true); await load(); }} onReload={load} />
    );
  }

  const can = (p: string) => me.permissions.includes(p);
  const session: Session = { me, branches, can };
  const groups = NAV.map((g) => ({ ...g, pages: g.pages.filter((p) => can(p.perm)) })).filter((g) => g.pages.length);
  const visible = groups.flatMap((g) => g.pages);
  const current = visible.find((p) => p.key === route[0]) ?? visible[0];

  return (
    <div className="layout">
      <nav className="sidebar">
        <div className="brand"><img className="brand-mark" src={markUrl} alt="" /><img className="brand-wordmark" src={wordmarkUrl} alt="Gamchy" /></div>
        {groups.map((g) => (
          <div key={g.group} style={{ display: 'contents' }}>
            <div className="nav-label">{g.group}</div>
            {g.pages.map((p) => (
              <button key={p.key} className={p.key === current?.key ? 'nav active' : 'nav'} onClick={() => navigate(p.key)}
                aria-current={p.key === current?.key ? 'page' : undefined}>
                <p.icon size={17} strokeWidth={2} />{p.label}
              </button>
            ))}
          </div>
        ))}
        <div className="who">
          <div className="who-id">
            <Avatar name={me.fullName} />
            <div style={{ minWidth: 0 }}>
              <div className="who-name">{me.fullName}</div>
              <div className="who-role">{me.roles.map(roleName).join(', ')}</div>
            </div>
          </div>
          {AGENT_APP_URL && me.workspaces.includes('agent') && (
            <button className="nav" onClick={() => void openAgentApp()}><Smartphone size={17} />Open Branch App</button>
          )}
          <button className="nav" onClick={() => void logout()}><LogOut size={17} color="var(--red)" />Sign Out</button>
        </div>
      </nav>
      <main className="content">
        {!current && <p className="muted">Your role has no dashboard pages. Use the Gamchy branch app.</p>}
        {current && (
          <PageBoundary resetKey={current.key}>
            {current.render({ session, params: current.key === route[0] ? route.slice(1) : [] })}
          </PageBoundary>
        )}
      </main>
    </div>
  );
}
