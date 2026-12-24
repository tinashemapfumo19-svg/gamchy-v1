import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { api, ApiError, type Transaction } from '@/lib/api';
import { AmountHero, Button, Detail, ErrorNotice, Field, Loading, Notice, Screen, Section, money } from '@/components/ui';
import { weight } from '@/components/theme';

export default function ReceiveCash() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [tx, setTx] = useState<Transaction | null>(null);
  const [received, setReceived] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devCode, setDevCode] = useState<string | null>(null);

  const load = useCallback(async () => {
    const t = await api<Transaction>(`/api/transactions/${id}`);
    setTx(t);
    setReceived((cur) => cur || t.totalCollectAmount);
  }, [id]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const collect = async () => {
    setBusy(true);
    setError(null);
    try {
      // The server checks the amount equals the total and is idempotent: a retry never records cash twice.
      const res = await api<{ transaction: Transaction; devPayoutCode?: string }>(`/api/transactions/${id}/collect`, { body: { amountReceived: received.trim() } });
      setTx(res.transaction);
      setDevCode(res.devPayoutCode ?? null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not record the cash');
    } finally {
      setBusy(false);
    }
  };

  if (!tx) return <Loading />;
  const funded = tx.paymentStatus === 'PAID';

  if (funded) {
    return (
      <Screen>
        <AmountHero icon="checkmark-circle" iconColor="#34C759" caption="Cash received" amount={tx.totalCollectAmount} currency={tx.sendCurrency}
          detail={`${tx.reference} is ready for payout at ${tx.receivingBranch.name}.`} />
        <View style={{ marginHorizontal: 16, gap: 12, marginBottom: 24 }}>
          <Notice tone="info" icon="logo-whatsapp" title="Payout code sent">
            {`${tx.recipient?.fullName ?? 'The recipient'} receives a payout code on WhatsApp. Never share or read out the code yourself.`}
          </Notice>
          {devCode && <Notice tone="warning" title="Development only">{`Payout code: ${devCode}`}</Notice>}
        </View>
        <View style={{ marginHorizontal: 16 }}><Button title="Done" onPress={() => router.replace('/')} /></View>
      </Screen>
    );
  }

  return (
    <Screen>
      <AmountHero caption="Collect from the customer" amount={tx.totalCollectAmount} currency={tx.sendCurrency}
        detail={tx.reference} status={tx.status} />
      <Section header="Transfer">
        <Detail label="Sender" value={tx.sender?.fullName ?? '—'} />
        <Detail label="Recipient" value={tx.recipient?.fullName ?? '—'} />
        <Detail label="WhatsApp" value={tx.recipient?.phone ?? '—'} />
        <Detail label="Paid out at" value={tx.receivingBranch.name} />
      </Section>
      <Section header="Amounts">
        <Detail label="Amount sent" value={money(tx.sendAmount, tx.sendCurrency)} />
        <Detail label="Commission" value={money(tx.commissionAmount, tx.sendCurrency)} />
        <Detail label="Recipient receives" value={money(tx.payoutAmount, tx.payoutCurrency)} strong />
      </Section>
      {tx.status === 'AWAITING_PAYMENT' && (
        <>
          <Section header="Cash counted" footer="Count the cash before confirming. This cannot be undone.">
            <Field label={`Amount in ${tx.sendCurrency}`} keyboardType="decimal-pad" value={received} onChangeText={setReceived}
              style={[{ fontSize: 28, lineHeight: 34 }, weight('semibold')]} />
          </Section>
          <ErrorNotice error={error} />
          <View style={{ marginHorizontal: 16 }}>
            <Button title={`Confirm ${money(tx.totalCollectAmount, tx.sendCurrency)} Received`} icon="checkmark-circle" onPress={collect} busy={busy} />
          </View>
        </>
      )}
    </Screen>
  );
}
