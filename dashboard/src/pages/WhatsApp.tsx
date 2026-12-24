import { Fragment, useState } from 'react';
import { CircleCheck, CircleAlert, Pencil } from 'lucide-react';
import { api } from '../api';
import type { PageProps } from '../App';
import { navigate } from '../router';
import { Badge, Empty, ErrorBox, FormDialog, PageHeader, Section, Segmented, Status, ago, fmtDate, useLoad } from '../ui';

interface Template { id: string; key: string; language: string; body: string; providerTemplateName: string | null; approved: boolean; active: boolean; updatedAt: string }
interface Notification { id: string; transactionId: string | null; templateKey: string; toPhone: string; status: string; attempts: number; lastError: string | null; createdAt: string }

const TEMPLATE_NAMES: Record<string, [string, string]> = {
  RECIPIENT_PAYOUT_READY: ['Money ready to collect', 'Sent to the recipient once the sender has paid. Carries the payout code.'],
};
const PLACEHOLDERS: Record<string, string> = {
  recipient_name: 'Recipient name', reference: 'Reference', amount: 'Amount', branch: 'Collection branch', code: 'Payout code',
};
const LANGUAGES: Record<string, string> = { en: 'English', sn: 'Shona', nd: 'Ndebele', ny: 'Chichewa', bem: 'Bemba', sw: 'Swahili' };

/** Shows {{placeholders}} as highlighted chips so people see what gets filled in. */
function Preview({ body }: { body: string }) {
  const parts = body.split(/(\{\{\s*\w+\s*\}\})/g);
  return (
    <div className="bubble">
      {parts.map((p, i) => {
        const m = /^\{\{\s*(\w+)\s*\}\}$/.exec(p);
        return m ? <mark key={i}>{PLACEHOLDERS[m[1]] ?? m[1]}</mark> : <Fragment key={i}>{p}</Fragment>;
      })}
    </div>
  );
}

const DELIVERY = [['', 'All'], ['FAILED', 'Not delivered'], ['PENDING', 'Queued'], ['SENT', 'Sent'], ['DELIVERED', 'Delivered'], ['READ', 'Read']] as const;
type DeliveryFilter = (typeof DELIVERY)[number][0];

export function WhatsApp({ session }: PageProps) {
  const canManage = session.can('config.manage');
  const templates = useLoad(() => api<{ templates: Template[] }>('/api/admin/notification-templates'), []);
  const [status, setStatus] = useState<DeliveryFilter>('');
  const canSeeLog = session.can('reports.read');
  const log = useLoad(() => (canSeeLog
    ? api<{ notifications: Notification[] }>('/api/admin/notifications', { query: { status: status || undefined, limit: '100' } })
    : Promise.resolve(null)), [status, canSeeLog]);
  const [editing, setEditing] = useState<Template | null>(null);

  return (
    <>
      <PageHeader title="WhatsApp" subtitle="Messages sent straight to recipients through Meta's WhatsApp Cloud API." />
      <ErrorBox error={templates.error} />

      {templates.data?.templates.map((t) => {
        const [title, help] = TEMPLATE_NAMES[t.key] ?? [t.key, ''];
        return (
          <Section key={t.id} title={title} subtitle={`${help} ${LANGUAGES[t.language] ?? t.language}.`}
            actions={canManage && <button onClick={() => setEditing(t)}><Pencil size={14} />Edit</button>}>
            <div className="template">
              <Preview body={t.body} />
              <div className="rows" style={{ fontSize: 13 }}>
                <div><dt>Meta approval</dt><dd>{t.approved
                  ? <Badge tone="green"><CircleCheck size={12} />Approved</Badge>
                  : <Badge tone="orange"><CircleAlert size={12} />Not approved yet</Badge>}</dd></div>
                <div><dt>Name in Meta</dt><dd>{t.providerTemplateName ?? <span className="muted">Not set</span>}</dd></div>
                <div><dt>Status</dt><dd>{t.active ? 'In use' : 'Switched off'}</dd></div>
                <div><dt>Last changed</dt><dd>{ago(t.updatedAt)}</dd></div>
              </div>
            </div>
            {!t.approved && (
              <p className="hint" style={{ margin: '14px 0 0' }}>
                Nothing is sent until this is approved. Submit the same wording in Meta's WhatsApp Manager, then enter its template name here and tick “Approved”.
              </p>
            )}
          </Section>
        );
      })}

      {canSeeLog && (
        <Section flush title="Delivery log" subtitle="The latest 100 messages"
          actions={<Segmented value={status} options={DELIVERY} onChange={setStatus} />}>
          <ErrorBox error={log.error} />
          {log.data && log.data.notifications.length === 0 ? <Empty title="No messages">Nothing has been sent with this status.</Empty> : (
            <table className="clickable">
              <thead><tr><th>Sent</th><th>To</th><th>Message</th><th>Status</th><th>Problem</th></tr></thead>
              <tbody>
                {log.data?.notifications.map((n) => (
                  <tr key={n.id} onClick={() => n.transactionId && navigate('transactions', n.transactionId)} title={n.transactionId ? 'Open the transfer' : undefined}>
                    <td>{fmtDate(n.createdAt)}</td>
                    <td>{n.toPhone}</td>
                    <td>{TEMPLATE_NAMES[n.templateKey]?.[0] ?? n.templateKey}</td>
                    <td><Status value={n.status} />{n.attempts > 1 && <span className="sub">{n.attempts} tries</span>}</td>
                    <td className="wrap" style={{ maxWidth: 280 }}>{n.lastError ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
      )}

      {editing && <TemplateForm template={editing} onClose={() => setEditing(null)} onSaved={templates.reload} />}
    </>
  );
}

function TemplateForm({ template, onClose, onSaved }: { template: Template; onClose(): void; onSaved(): Promise<void> }) {
  const [name, setName] = useState(template.providerTemplateName ?? '');
  const [approved, setApproved] = useState(template.approved);
  const [active, setActive] = useState(template.active);
  return (
    <FormDialog reason title="Edit WhatsApp message" submitLabel="Save" onClose={onClose}
      description="The wording is fixed by Meta's approval. To change it, submit new wording to Meta first."
      onSubmit={async (reason) => {
        if (approved && !name.trim()) throw new Error('Enter the template name from Meta before marking it approved.');
        await api(`/api/admin/notification-templates/${template.id}`, { method: 'PATCH', body: { providerTemplateName: name.trim() || null, approved, active, reason } });
        await onSaved();
      }}>
      <Preview body={template.body} />
      <label>Template name in Meta<input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. recipient_payout_ready" />
        <span className="hint">Exactly as it appears in WhatsApp Manager.</span></label>
      <div className="check-list">
        <label className="check-row"><input type="checkbox" checked={approved} onChange={(e) => setApproved(e.target.checked)} />
          <span>Meta has approved this template<span className="sub">Only approved templates are sent.</span></span></label>
        <label className="check-row"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          <span>In use<span className="sub">Switch off to stop sending this message.</span></span></label>
      </div>
      <p className="hint" style={{ margin: 0 }}>Last changed {fmtDate(template.updatedAt)}.</p>
    </FormDialog>
  );
}
