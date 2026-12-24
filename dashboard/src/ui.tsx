import { Component, useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { CircleAlert, Inbox, Search, X } from 'lucide-react';
import { ApiError } from './api';

// ───────── Data hooks ─────────

/** Loads data on mount and whenever deps change; exposes reload for after mutations. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(fn, deps);
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await load());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [load]);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, loading, reload };
}

/** Wraps a mutation with busy/error state. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run, setError };
}

// ───────── Page structure ─────────

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
      {actions && <div className="actions">{actions}</div>}
    </header>
  );
}

export function Section({ title, subtitle, actions, children, flush }: {
  title?: string; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean;
}) {
  return (
    <section className={flush ? 'card flush' : 'card'}>
      {(title || actions) && (
        <header className="card-head">
          <div>{title && <h2>{title}</h2>}{subtitle && <span className="sub">{subtitle}</span>}</div>
          {actions && <div className="actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function ErrorBox({ error }: { error: string | null }) {
  return error ? <div className="error" role="alert"><CircleAlert size={17} style={{ flex: 'none', marginTop: 1 }} />{error}</div> : null;
}

export function Empty({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }) {
  return <div className="empty">{icon ?? <Inbox size={30} />}<span className="strong">{title}</span>{children}</div>;
}

export function Segmented<V extends string>({ value, options, onChange }: { value: V; options: ReadonlyArray<readonly [NoInfer<V>, string]>; onChange: (v: V) => void }) {
  return (
    <div className="tabs" role="tablist">
      {options.map(([v, label]) => (
        <button key={v} role="tab" aria-selected={v === value} className={v === value ? 'tab active' : 'tab'} onClick={() => onChange(v)}>{label}</button>
      ))}
    </div>
  );
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange(v: string): void; placeholder: string }) {
  return (
    <label className="search" aria-label={placeholder}>
      <Search size={15} />
      <input type="search" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

export type Tone = 'gold' | 'green' | 'orange' | 'red' | 'ink' | 'neutral';
export const Badge = ({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) =>
  <span className={`badge ${tone === 'neutral' ? '' : tone}`}>{children}</span>;

export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || '?';
export const Avatar = ({ name, size }: { name: string; size?: 'sm' | 'lg' }) =>
  <div className={`avatar ${size ?? ''}`} aria-hidden>{initials(name)}</div>;

/** One crashing page must not blank the whole dashboard. */
export class PageBoundary extends Component<{ children: ReactNode; resetKey: string }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidUpdate(prev: { resetKey: string }) { if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null }); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash">
        <h1>This page hit a problem</h1>
        <p className="muted">The rest of the dashboard still works. Try again, or pick another page.</p>
        <p className="muted" style={{ fontSize: 12 }}>{this.state.error.message}</p>
        <button className="primary" onClick={() => this.setState({ error: null })}>Try again</button>
      </div>
    );
  }
}

// ───────── Dialogs ─────────

/** Closes on Escape. */
function useEscape(onClose: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
}

/**
 * A form in a dialog. With `reason`, a "Why are you making this change?" field is added: every configuration
 * and staff change is stored with its reason in the audit trail.
 */
export function FormDialog({ title, description, children, submitLabel = 'Save', danger, reason, onSubmit, onClose, narrow }: {
  title: string; description?: ReactNode; children?: ReactNode; submitLabel?: string; danger?: boolean; reason?: boolean | string;
  onSubmit(reason: string): Promise<unknown>; onClose(): void; narrow?: boolean;
}) {
  const [why, setWhy] = useState('');
  const { busy, error, run } = useAction();
  useEscape(onClose);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => { await onSubmit(why.trim()); onClose(); });
  };
  return (
    <div className="backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className={narrow ? 'modal narrow' : 'modal'} role="dialog" aria-modal aria-label={title} onSubmit={submit}>
        <div className="modal-head">
          <div><h2>{title}</h2>{description && <p>{description}</p>}</div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <div className="modal-body">
          {children}
          {reason && (
            <label className="reason">
              {typeof reason === 'string' ? reason : 'Why are you making this change?'}
              <input value={why} onChange={(e) => setWhy(e.target.value)} required minLength={3} placeholder="e.g. Approved by the finance manager"
                autoFocus={!children} />
              <span className="hint">Saved with the change in the activity log.</span>
            </label>
          )}
          <ErrorBox error={error} />
        </div>
        <div className="modal-foot">
          <button type="button" onClick={onClose}>Cancel</button>
          <button className={danger ? 'primary danger-fill' : 'primary'} disabled={busy}>{busy ? 'Saving…' : submitLabel}</button>
        </div>
      </form>
    </div>
  );
}

/** Slide-over panel from the right, for details without leaving the list. */
export function Drawer({ title, onClose, children }: { title: ReactNode; onClose(): void; children: ReactNode }) {
  useEscape(onClose);
  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal>
        <div className="drawer-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <div className="drawer-body">{children}</div>
      </aside>
    </>
  );
}

export const Rows = ({ children }: { children: ReactNode }) => <dl className="rows">{children}</dl>;
export const RowItem = ({ label, children, total }: { label: ReactNode; children: ReactNode; total?: boolean }) =>
  <div className={total ? 'total' : undefined}><dt>{label}</dt><dd>{children}</dd></div>;

// ───────── Labels in plain English ─────────

const STATUS: Record<string, [string, Tone]> = {
  AWAITING_PAYMENT: ['Waiting for cash', 'orange'], FUNDED: ['Ready to collect', 'gold'], PAID_OUT: ['Paid out', 'green'],
  CANCELLED: ['Cancelled', 'neutral'],
  PENDING: ['Queued', 'orange'], QUEUED: ['Queued', 'orange'], SENT: ['Sent', 'gold'], DELIVERED: ['Delivered', 'green'],
  READ: ['Read', 'green'], FAILED: ['Not delivered', 'red'],
};
export const statusLabel = (v: string) => STATUS[v]?.[0] ?? v.replaceAll('_', ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
export const Status = ({ value }: { value: string }) => <Badge tone={STATUS[value]?.[1] ?? 'neutral'}>{statusLabel(value)}</Badge>;

export const ROLE_NAMES: Record<string, string> = {
  ADMINISTRATOR: 'Administrator', BRANCH_MANAGER: 'Branch manager', CASHIER: 'Cashier', PAYOUT_OFFICER: 'Payout officer',
};
export const roleName = (r: string) => ROLE_NAMES[r] ?? r;

export const COUNTRY_NAMES: Record<string, string> = { ZW: 'Zimbabwe', ZM: 'Zambia', TZ: 'Tanzania', MW: 'Malawi', ZA: 'South Africa', BW: 'Botswana', MZ: 'Mozambique' };
export const countryName = (code: string, names?: Record<string, string>) => names?.[code] ?? COUNTRY_NAMES[code] ?? code;

// ───────── Formatting ─────────

/** "1234.5" → "1,234.50" for display. */
export function fmtAmount(v: string | number | null | undefined): string {
  if (v == null || v === '') return '—';
  const s = String(v);
  const neg = s.startsWith('-');
  const [int, frac = ''] = s.replace('-', '').split('.');
  const t = frac.replace(/0+$/, '');
  return `${neg ? '−' : ''}${int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${t.length > 2 ? t : t.padEnd(2, '0')}`;
}
export const fmtMoney = (amount: string | number | null | undefined, currency = 'USD') => `${currency} ${fmtAmount(amount)}`;

export const fmtDate = (v: string | null | undefined) =>
  (v ? new Date(v).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
export const fmtDay = (v: string | Date) => new Date(v).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** "just now", "5 min ago", "3 h ago", then the date. */
export function ago(v: string | null | undefined): string {
  if (!v) return '—';
  const s = (Date.now() - new Date(v).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return fmtDay(v);
}

/** Trims trailing zeros from NUMERIC strings for display ("26.5000000000" → "26.5"). Display only. */
export const trimNum = (v: string | null | undefined) => (v == null ? '—' : v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v);

/**
 * Moves the decimal point of a non-negative decimal string, exactly (no floating point):
 * shiftDecimal("3", -2) → "0.03" (percent to fraction), shiftDecimal("0.025", 2) → "2.5".
 */
export function shiftDecimal(value: string, places: number): string {
  const [int, frac = ''] = value.trim().split('.');
  let digits = (int || '0') + frac;
  let point = (int || '0').length + places;
  if (point <= 0) { digits = '0'.repeat(1 - point) + digits; point = 1; }
  if (point > digits.length) digits = digits.padEnd(point, '0');
  const whole = digits.slice(0, point).replace(/^0+(?=\d)/, '');
  const rest = digits.slice(point).replace(/0+$/, '');
  return rest ? `${whole}.${rest}` : whole;
}
export const DECIMAL = /^\d+(\.\d+)?$/;

/** A random temporary password that meets the policy (12+ chars, upper, lower, digit). */
export function generatePassword(): string {
  const pick = (set: string) => set[crypto.getRandomValues(new Uint32Array(1))[0] % set.length];
  const lower = 'abcdefghijkmnpqrstuvwxyz', upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ', digits = '23456789';
  const chars = [pick(upper), pick(lower), pick(digits), ...Array.from({ length: 11 }, () => pick(lower + upper + digits))];
  return `${chars.slice(0, 5).join('')}-${chars.slice(5, 10).join('')}-${chars.slice(10).join('')}`;
}
