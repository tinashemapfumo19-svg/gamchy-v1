import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, Circle, Eye, EyeOff, KeyRound, LockKeyhole, Smartphone } from 'lucide-react';
import { AGENT_APP_URL, api, openAgentApp, tokenStore, type Me } from '../api';
import { ErrorBox, useAction } from '../ui';
import markUrl from '../assets/gamchy-mark.png';

/**
 * The one sign-in page for every Gamchy user (the agent app shows the same page).
 * Step 1 signs in; step 2 (only when required) sets a new password; then counter staff are handed off to the
 * branch app and everyone else stays here.
 */
export function SignIn({ me, justSignedIn, onSignedIn, onReload, onSignOut, onStay }: {
  me: Me | null; justSignedIn: boolean; onSignedIn(): Promise<void>; onReload(): Promise<void>; onSignOut(): void; onStay(): void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  // Kept in memory only, so the password step does not ask for the temporary password again.
  const [typed, setTyped] = useState<string | null>(null);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const { busy, error, run } = useAction();

  const goesToAgent = !!me && !me.mustChangePassword && (!me.workspaces.includes('dashboard') || (justSignedIn && me.home === 'agent'));
  useEffect(() => {
    if (goesToAgent && AGENT_APP_URL) void run(openAgentApp);
  }, [goesToAgent, run]);

  const signIn = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res = await api<{ token: string }>('/api/auth/login', { body: { username: username.trim(), password } });
      tokenStore.set(res.token);
      setTyped(password);
      setPassword('');
      await onSignedIn();
    });
  };

  const savePassword = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api('/api/auth/change-password', { body: { currentPassword: typed ?? current, newPassword: next } });
      setTyped(null);
      await onReload();
    });
  };

  if (!me) {
    return (
      <Page>
        <form className="signin" onSubmit={signIn}>
          <img className="brand-mark big" src={markUrl} alt="Gamchy" />
          <h1>Sign in to Gamchy</h1>
          <p className="lede">One sign-in for every branch and office. Use the details your administrator gave you.</p>
          <div className="group">
            <div className="cell"><input aria-label="Username" placeholder="Username" autoComplete="username" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} /></div>
            <div className="cell"><Secret label="Password" autoComplete="current-password" value={password} onChange={setPassword} /></div>
          </div>
          <ErrorBox error={error} />
          <button className="primary large" disabled={busy || !username.trim() || !password}>{busy ? 'Signing In…' : 'Sign In'}</button>
        </form>
      </Page>
    );
  }

  if (me.mustChangePassword) {
    const checks = passwordChecks(next, confirm);
    return (
      <Page>
        <form className="signin" onSubmit={savePassword}>
          <div className="badge-icon" style={{ background: 'var(--tint-soft)', color: 'var(--tint)' }}><KeyRound size={34} /></div>
          <h1>Create a new password</h1>
          <p className="lede">Welcome, {me.fullName.split(' ')[0]}. For your security, replace the temporary password before you continue.</p>
          <div className="group">
            {!typed && <div className="cell"><Secret label="Current password" autoComplete="current-password" value={current} onChange={setCurrent} /></div>}
            <div className="cell"><Secret label="New password" autoComplete="new-password" value={next} onChange={setNext} /></div>
            <div className="cell"><Secret label="Confirm new password" autoComplete="new-password" value={confirm} onChange={setConfirm} /></div>
          </div>
          <ul className="rules">
            {checks.map((c) => (
              <li key={c.label} className={c.ok ? 'ok' : ''}>
                {c.ok ? <CheckCircle2 size={16} color="var(--green)" /> : <Circle size={16} color="var(--tertiary)" />}{c.label}
              </li>
            ))}
          </ul>
          <ErrorBox error={error} />
          <button className="primary large" disabled={busy || !checks.every((c) => c.ok) || !(typed || current)}>Save and Continue</button>
          <button type="button" className="plain" onClick={onSignOut}>Sign Out</button>
        </form>
      </Page>
    );
  }

  // Counter staff: their home is the branch app.
  return (
    <Page>
      <div className="signin">
        <div className="badge-icon" style={{ background: 'var(--tint-soft)', color: 'var(--tint)' }}><Smartphone size={34} /></div>
        <h1>{AGENT_APP_URL && !error ? 'Opening the branch app…' : 'Continue in the branch app'}</h1>
        <p className="lede">Hello, {me.fullName.split(' ')[0]}. Your account serves customers from the Gamchy branch app.</p>
        {AGENT_APP_URL && !error && <div className="spinner" />}
        <ErrorBox error={error} />
        {AGENT_APP_URL
          ? <button className="primary large" disabled={busy} onClick={() => void run(openAgentApp)}>Open Branch App</button>
          : <p className="muted">Open the Gamchy app on your branch phone and sign in there.</p>}
        {me.workspaces.includes('dashboard') && <button className="plain" onClick={onStay}>Stay in the Dashboard</button>}
        <button className="plain" onClick={onSignOut}>Sign Out</button>
      </div>
    </Page>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <div className="center">
      <div style={{ width: '100%', maxWidth: 400 }}>
        {children}
        <p className="fineprint"><LockKeyhole size={13} /> Protected sign-in · Sessions end when you close this tab.</p>
      </div>
    </div>
  );
}

function Secret({ label, value, onChange, autoComplete }: { label: string; value: string; onChange(v: string): void; autoComplete: string }) {
  const [shown, setShown] = useState(false);
  return (
    <>
      <input aria-label={label} placeholder={label} type={shown ? 'text' : 'password'} autoComplete={autoComplete} value={value} onChange={(e) => onChange(e.target.value)} />
      <button type="button" className="eye" aria-label={shown ? 'Hide password' : 'Show password'} onClick={() => setShown((s) => !s)}>
        {shown ? <EyeOff size={18} /> : <Eye size={18} />}
      </button>
    </>
  );
}

/** Mirrors the server's password rule; the server still has the final say. */
function passwordChecks(next: string, confirm: string) {
  return [
    { label: 'At least 12 characters', ok: next.length >= 12 },
    { label: 'Upper-case and lower-case letters', ok: /[A-Z]/.test(next) && /[a-z]/.test(next) },
    { label: 'At least one number', ok: /\d/.test(next) },
    { label: 'Both entries match', ok: next.length > 0 && next === confirm },
  ];
}
