import { useState } from 'react';
import { Pencil } from 'lucide-react';
import { api } from '../api';
import type { PageProps } from '../App';
import { Badge, ErrorBox, FormDialog, PageHeader, Section, ago, useLoad } from '../ui';

interface Setting { key: string; value: unknown; updatedAt: string }

/** Every editable setting, in plain words. Ranges match the server's validators. */
const KNOWN: Record<string, { group: 'code' | 'messages'; label: string; help: string; unit: (n: number) => string; min: number; max: number }> = {
  'verification.codeLength': { group: 'code', label: 'Code length', help: 'How many digits the payout code has.', unit: (n) => `${n} digits`, min: 4, max: 10 },
  'verification.expiryMinutes': { group: 'code', label: 'Code valid for', help: 'After this the recipient needs a new code.', unit: minutes, min: 5, max: 60 * 24 * 30 },
  'verification.maxAttempts': { group: 'code', label: 'Wrong tries allowed', help: 'Wrong codes entered before the code locks.', unit: (n) => `${n} ${n === 1 ? 'try' : 'tries'}`, min: 1, max: 20 },
  'verification.lockoutMinutes': { group: 'code', label: 'Locked for', help: 'How long a locked code stays locked.', unit: minutes, min: 1, max: 60 * 24 },
  'verification.maxResends': { group: 'code', label: 'Resends allowed', help: 'Times staff can send the recipient a new code.', unit: (n) => `${n} ${n === 1 ? 'time' : 'times'}`, min: 0, max: 20 },
  'notifications.maxRetries': { group: 'messages', label: 'Delivery retries', help: 'Times a failed WhatsApp message is tried again.', unit: (n) => `${n} ${n === 1 ? 'retry' : 'retries'}`, min: 0, max: 50 },
};

function minutes(n: number) {
  if (n % 1440 === 0) return `${n / 1440} ${n === 1440 ? 'day' : 'days'}`;
  if (n % 60 === 0) return `${n / 60} ${n === 60 ? 'hour' : 'hours'}`;
  return `${n} min`;
}

export function Settings({ session }: PageProps) {
  const canManage = session.can('config.manage');
  const { data, error, reload } = useLoad(() => api<{ settings: Setting[] }>('/api/admin/settings'), []);
  const [editing, setEditing] = useState<Setting | null>(null);
  const byKey = new Map((data?.settings ?? []).map((s) => [s.key, s]));
  const currency = byKey.get('transfers.currency')?.value;

  const rows = (group: 'code' | 'messages') => Object.entries(KNOWN).filter(([, k]) => k.group === group).map(([key, k]) => {
    const s = byKey.get(key);
    return (
      <div key={key} className="setting">
        <div className="grow"><span className="strong">{k.label}</span><span className="sub">{k.help}</span></div>
        <span className="value">{typeof s?.value === 'number' ? k.unit(s.value) : <span className="muted">Default</span>}</span>
        {canManage && s && <button className="row-btn" onClick={() => setEditing(s)} aria-label={`Change ${k.label}`}><Pencil size={14} />Change</button>}
      </div>
    );
  });

  return (
    <>
      <PageHeader title="Settings" subtitle="How payout codes and messages behave." />
      <ErrorBox error={error} />
      {data && (
        <>
          <Section title="Payout codes" subtitle="Changes apply to codes issued from now on; codes already sent keep their rules.">{rows('code')}</Section>
          <Section title="WhatsApp messages">{rows('messages')}</Section>
          <Section title="Money">
            <div className="setting">
              <div className="grow"><span className="strong">Currency</span><span className="sub">Senders pay and recipients collect in this currency. No exchange rates are used.</span></div>
              <span className="value">{currency === 'USD' || currency == null ? 'US dollars (USD)' : String(currency)}</span>
              <Badge>Fixed</Badge>
            </div>
          </Section>
        </>
      )}
      {editing && <SettingForm setting={editing} onClose={() => setEditing(null)} onSaved={reload} />}
    </>
  );
}

function SettingForm({ setting, onClose, onSaved }: { setting: Setting; onClose(): void; onSaved(): Promise<void> }) {
  const k = KNOWN[setting.key];
  const [value, setValue] = useState(String(setting.value));
  const n = Number(value);
  const valid = Number.isInteger(n) && n >= k.min && n <= k.max;
  const isMinutes = k.unit === minutes;
  return (
    <FormDialog narrow reason title={k.label} submitLabel="Save" onClose={onClose} description={k.help}
      onSubmit={async (reason) => {
        if (!valid) throw new Error(`Enter a whole number from ${k.min} to ${k.max}.`);
        await api(`/api/admin/settings/${encodeURIComponent(setting.key)}`, { method: 'PUT', body: { value: n, reason } });
        await onSaved();
      }}>
      <label>{isMinutes ? 'Minutes' : 'Value'}
        <input type="number" min={k.min} max={k.max} step={1} value={value} onChange={(e) => setValue(e.target.value)} required autoFocus />
        <span className="hint">{valid ? `= ${k.unit(n)}. ` : ''}Allowed: {k.min} to {k.max}. Last changed {ago(setting.updatedAt)}.</span>
      </label>
    </FormDialog>
  );
}
