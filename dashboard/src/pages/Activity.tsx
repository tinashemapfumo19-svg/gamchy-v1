import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { api } from '../api';
import type { PageProps } from '../App';
import { navigate } from '../router';
import { Badge, Empty, ErrorBox, PageHeader, SearchBox, Section, Segmented, fmtDate, useLoad, type Tone } from '../ui';

interface AuditRow {
  seq: string; action: string; entityType: string; entityId: string | null; actor: string | null; reason: string | null;
  ipAddress: string | null; createdAt: string; before: unknown; after: unknown;
}

const ACTIONS: Record<string, string> = {
  'transaction.created': 'Created a transfer', 'transaction.funded': 'Took cash for a transfer', 'transaction.collected': 'Took cash for a transfer',
  'transaction.ready_for_payout': 'Transfer ready to collect', 'transaction.paid_out': 'Paid out a transfer', 'transaction.cancelled': 'Cancelled a transfer',
  'auth.login': 'Signed in', 'auth.login_failed': 'Failed sign-in', 'auth.logout': 'Signed out', 'auth.password_changed': 'Changed their password',
  'auth.handoff_issued': 'Switched apps', 'auth.handoff_redeemed': 'Switched apps',
  'user.created': 'Added a staff member', 'user.updated': 'Updated a staff member', 'user.roles_changed': "Changed someone's role",
  'user.branches_changed': "Changed someone's branches", 'user.password_reset': "Reset someone's password", 'user.sessions_revoked': 'Signed someone out everywhere',
  'user.deactivated': 'Deactivated a staff member', 'user.activated': 'Reactivated a staff member',
  'config.fee_created': 'Added a fee', 'config.fee_changed': 'Changed a fee', 'config.fee_deactivated': 'Removed a fee',
  'config.limit_created': 'Added a limit', 'config.limit_changed': 'Changed a limit', 'config.limit_deactivated': 'Removed a limit',
  'config.branch_created': 'Added a branch', 'config.branch_changed': 'Changed a branch', 'config.route_created': 'Added a route', 'config.route_changed': 'Changed a route',
  'config.country_created': 'Added a country', 'config.country_changed': 'Changed a country', 'config.currency_created': 'Added a currency',
  'config.currency_changed': 'Changed a currency', 'config.setting_changed': 'Changed a setting', 'config.template_changed': 'Changed a WhatsApp message',
  'customer.created': 'Saved a new customer', 'customer.updated': 'Updated a customer',
  'payout_code.issued': 'Payout code sent', 'payout_code.resent': 'Payout code sent again', 'seed.admin_created': 'Set up the first administrator',
};
const actionLabel = (a: string) => ACTIONS[a] ?? a.replace(/^\w+\./, '').replaceAll('_', ' ').replace(/^\w/, (c) => c.toUpperCase());
const TONES: Record<string, Tone> = { payout_code: 'gold', transaction: 'gold', auth: 'neutral', user: 'ink', config: 'orange', customer: 'green' };
const CATEGORY_NAMES: Record<string, string> = { payout_code: 'Money', seed: 'Setup', transaction: 'Money', auth: 'Sign-in', user: 'Staff', config: 'Setup', customer: 'Customers' };

const CATEGORIES = [['', 'Everything'], ['transaction', 'Money'], ['user', 'Staff'], ['config', 'Setup'], ['auth', 'Sign-in'], ['customer', 'Customers']] as const;
type Category = (typeof CATEGORIES)[number][0];
const PAGE = 200;

export function Activity(_: PageProps) {
  const [beforeSeq, setBeforeSeq] = useState<string | undefined>(undefined);
  const [category, setCategory] = useState<Category>('');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const { data, error } = useLoad(() => api<{ auditLogs: AuditRow[] }>('/api/admin/audit-logs', { query: { beforeSeq, limit: String(PAGE) } }), [beforeSeq]);
  const all = data?.auditLogs ?? [];
  const q = query.trim().toLowerCase();
  const rows = all
    .filter((r) => !category || r.action.startsWith(`${category}.`) || (category === 'transaction' && r.action.startsWith('payout_code.')))
    .filter((r) => !q || `${actionLabel(r.action)} ${r.actor ?? 'system'} ${r.reason ?? ''}`.toLowerCase().includes(q));

  return (
    <>
      <PageHeader title="Activity log" subtitle="Everything people did, who did it and why. Entries can't be edited or deleted." />
      <div className="filters">
        <SearchBox value={query} onChange={setQuery} placeholder="Search by person, action or reason" />
        <Segmented value={category} options={CATEGORIES} onChange={setCategory} />
      </div>
      <ErrorBox error={error} />
      <Section flush title={data ? `${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}${category || q ? ' match' : ''}` : 'Loading…'}
        subtitle={all.length ? `${fmtDate(all[all.length - 1].createdAt)} – ${fmtDate(all[0].createdAt)}` : undefined}
        actions={<>
          {beforeSeq && <button className="row-btn" onClick={() => setBeforeSeq(undefined)}>Newest</button>}
          {all.length === PAGE && <button className="row-btn" onClick={() => setBeforeSeq(all[all.length - 1].seq)}>Older</button>}
        </>}>
        {data && rows.length === 0 ? <Empty title="Nothing here">Try another filter, or load older entries.</Empty> : (
          <table>
            <thead><tr><th>When</th><th>Who</th><th>What</th><th>Why</th><th /></tr></thead>
            <tbody>
              {rows.map((r) => {
                const cat = r.action.split('.')[0];
                const hasDetail = r.before != null || r.after != null;
                const isOpen = open === r.seq;
                const tx = r.entityType === 'transaction' && r.entityId;
                return [
                  <tr key={r.seq}>
                    <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(r.createdAt)}</td>
                    <td>{r.actor ?? <span className="muted">System</span>}</td>
                    <td>
                      <Badge tone={TONES[cat] ?? 'neutral'}>{CATEGORY_NAMES[cat] ?? cat}</Badge>{' '}
                      {tx ? <button className="link" onClick={() => navigate('transactions', tx)}>{actionLabel(r.action)}</button> : actionLabel(r.action)}
                    </td>
                    <td className="wrap" style={{ maxWidth: 320 }}>{r.reason ?? ''}</td>
                    <td style={{ textAlign: 'right' }}>{hasDetail && (
                      <button className="row-btn" onClick={() => setOpen(isOpen ? null : r.seq)} aria-expanded={isOpen}>
                        {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}Details
                      </button>
                    )}</td>
                  </tr>,
                  isOpen && (
                    <tr key={`${r.seq}-d`} className="detail-row">
                      <td colSpan={5}><Diff before={r.before} after={r.after} /></td>
                    </tr>
                  ),
                ];
              })}
            </tbody>
          </table>
        )}
      </Section>
    </>
  );
}

const show = (v: unknown) => (v == null ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const SKIP = new Set(['id', 'updatedAt', 'updated_at', 'createdAt', 'created_at', 'passwordHash', 'password_hash']);

/** Lists only the fields that changed, as "field: old → new". */
function Diff({ before, after }: { before: unknown; after: unknown }) {
  const b = (before && typeof before === 'object' ? before : {}) as Record<string, unknown>;
  const a = (after && typeof after === 'object' ? after : {}) as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => !SKIP.has(k) && show(b[k]) !== show(a[k]));
  if (keys.length === 0) return <span className="muted">No field changes recorded.</span>;
  return (
    <dl className="rows" style={{ maxWidth: 640, fontSize: 13 }}>
      {keys.map((k) => (
        <div key={k}>
          <dt>{k.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ').toLowerCase()}</dt>
          <dd>{before != null && <><span className="muted" style={{ textDecoration: 'line-through' }}>{show(b[k])}</span> → </>}{show(a[k])}</dd>
        </div>
      ))}
    </dl>
  );
}
