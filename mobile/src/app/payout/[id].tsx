import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { api, ApiError, type Transaction } from '@/lib/api';
import {
  AmountHero, Button, ConfirmSheet, Detail, ErrorNotice, Field, Loading, Notice, Screen, Section, colors, dateTime, money,
} from '@/components/ui';
import { weight } from '@/components/theme';

export default function Payout() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [tx, setTx] = useState<Transaction | null>(null);
  const [code, setCode] = useState('');
  const [verified, setVerified] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const load = useCallback(async () => setTx(await api<Transaction>(`/api/transactions/${id}`)), [id]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const describe = (e: unknown) => {
    if (!(e instanceof ApiError)) return 'Something went wrong';
    const d = e.details as { attemptsRemaining?: number; lockedUntil?: string } | undefined;
    if (d?.attemptsRemaining !== undefined) return `${e.message}. ${d.attemptsRemaining} attempt(s) left.`;
    if (d?.lockedUntil) return `${e.message} until ${new Date(d.lockedUntil).toLocaleTimeString()}.`;
    return e.message;
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null); setInfo(null);
    try { await fn(); } catch (e) { setError(describe(e)); setVerified(false); } finally { setBusy(false); }
  };

  const verify = () => run(async () => {
    await api(`/api/transactions/${id}/verify-payout-code`, { body: { code: code.trim() } });
    setVerified(true);
  });

  const payOut = () => {
    setConfirming(false);
    void run(async () => {
      const res = await api<{ transaction: Transaction }>(`/api/transactions/${id}/payout`, { body: { code: code.trim() } });
      setTx(res.transaction);
    });
  };

  const resend = () => run(async () => {
    const res = await api<{ devPayoutCode?: string }>(`/api/transactions/${id}/payout-code`, { method: 'POST', body: {} });
    setInfo(`A new code was sent to the recipient.${res.devPayoutCode ? ` Development code: ${res.devPayoutCode}` : ''}`);
    setCode(''); setVerified(false);
  });

  if (!tx) return <Loading />;
  const amount = money(tx.payoutAmount, tx.payoutCurrency);

  if (tx.status === 'PAID_OUT') {
    return (
      <Screen>
        <AmountHero icon="checkmark-circle" iconColor={colors.green} caption={`Paid to ${tx.recipient?.fullName ?? 'the recipient'}`}
          amount={tx.payoutAmount} currency={tx.payoutCurrency} detail={tx.paidOutAt ? dateTime(tx.paidOutAt) : undefined} />
        <View style={{ marginHorizontal: 16 }}><Button title="Done" onPress={() => router.replace('/incoming')} /></View>
      </Screen>
    );
  }

  return (
    <Screen>
      <AmountHero caption={`Pay ${tx.recipient?.fullName ?? 'the recipient'}`} amount={tx.payoutAmount} currency={tx.payoutCurrency}
        detail={tx.reference} status={tx.status} />
      <Section header="Recipient">
        <Detail label="Name" value={tx.recipient?.fullName ?? '—'} strong />
        <Detail label="WhatsApp" value={tx.recipient?.phone ?? '—'} />
        <Detail label="Sent by" value={tx.sender?.fullName ?? '—'} />
        <Detail label="From" value={tx.sendingBranch.name} />
      </Section>

      {tx.status === 'FUNDED' && (
        <>
          <Section header="Payout code" footer="First check the recipient's identity document, then ask for the code they received on WhatsApp.">
            <Field label="Code" placeholder="••••••" keyboardType="number-pad" maxLength={10} value={code}
              onChangeText={(v) => { setCode(v); setVerified(false); }}
              style={[{ fontSize: 30, lineHeight: 36, letterSpacing: 8 }, weight('semibold')]} />
          </Section>
          <View style={{ marginHorizontal: 16, gap: 12, marginBottom: 16 }}>
            {verified && <Notice tone="success" title="Code verified">{`You can now hand over ${amount}.`}</Notice>}
            {info && <Notice tone="info">{info}</Notice>}
          </View>
          <ErrorNotice error={error} />
          <View style={{ marginHorizontal: 16, gap: 10 }}>
            {!verified
              ? <Button title="Verify Code" icon="shield-checkmark" onPress={verify} busy={busy} disabled={code.trim().length < 4} />
              : <Button title={`Pay Out ${amount}`} variant="success" icon="cash" onPress={() => setConfirming(true)} busy={busy} />}
            <Button title="Send a New Code" variant="plain" onPress={resend} disabled={busy} />
          </View>
        </>
      )}

      <ConfirmSheet visible={confirming} title={`Hand over ${amount} to ${tx.recipient?.fullName}?`}
        message="Only confirm once the cash is in the recipient's hands. This cannot be undone."
        confirmLabel={`Pay Out ${amount}`} onConfirm={payOut} onCancel={() => setConfirming(false)} />
    </Screen>
  );
}
