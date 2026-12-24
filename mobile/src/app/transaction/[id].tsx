import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { api, type Transaction } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { AmountHero, Button, Detail, Loading, Screen, Section, T, colors, dateTime, formatRate, money } from '@/components/ui';

interface Detailed extends Transaction {
  events: { seq: string; type: string; createdAt: string }[];
}

const EVENT_LABELS: Record<string, string> = {
  CREATED: 'Transfer created', FUNDED: 'Cash received', PAYOUT_CODE_ISSUED: 'Payout code sent',
  PAYOUT_CODE_VERIFIED: 'Payout code verified', PAID_OUT: 'Paid out', CANCELLED: 'Cancelled',
};
const eventLabel = (t: string) => EVENT_LABELS[t.toUpperCase()] ?? t.replaceAll('_', ' ').replaceAll('.', ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

export default function TransactionDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { activeBranchId, can } = useAuth();
  const [tx, setTx] = useState<Detailed | null>(null);
  const load = useCallback(async () => setTx(await api<Detailed>(`/api/transactions/${id}`)), [id]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  if (!tx) return <Loading />;
  return (
    <Screen>
      <AmountHero caption={`${tx.sendingBranch.name} → ${tx.receivingBranch.name}`} amount={tx.payoutAmount} currency={tx.payoutCurrency}
        detail={tx.reference} status={tx.status} />

      {tx.status === 'AWAITING_PAYMENT' && tx.sendingBranch.id === activeBranchId && can('transactions.collect') && (
        <View style={{ marginHorizontal: 16, marginBottom: 24 }}><Button title="Receive Cash" icon="cash-outline" onPress={() => router.push(`/receive-cash/${tx.id}`)} /></View>
      )}
      {tx.status === 'FUNDED' && tx.receivingBranch.id === activeBranchId && can('transactions.payout') && (
        <View style={{ marginHorizontal: 16, marginBottom: 24 }}><Button title="Pay Out" variant="success" icon="arrow-down-circle" onPress={() => router.push(`/payout/${tx.id}`)} /></View>
      )}

      <Section header="People">
        <Detail label="Sender" value={`${tx.sender?.fullName ?? '—'}${tx.sender?.idNumberMasked ? ` · ID ${tx.sender.idNumberMasked}` : ''}`} />
        <Detail label="Recipient" value={tx.recipient?.fullName ?? '—'} />
        <Detail label="WhatsApp" value={tx.recipient?.phone ?? '—'} />
      </Section>
      <Section header="Amounts">
        <Detail label="Sent" value={money(tx.sendAmount, tx.sendCurrency)} />
        <Detail label="Commission" value={money(tx.commissionAmount, tx.sendCurrency)} />
        <Detail label="Collected" value={money(tx.totalCollectAmount, tx.sendCurrency)} strong />
        {/* Only transfers made before US-dollar-only operation (D-023) converted currencies. */}
        {tx.sendCurrency !== tx.payoutCurrency && <Detail label="Exchange rate" value={formatRate(tx.exchangeRate)} />}
        <Detail label="Paid out" value={money(tx.payoutAmount, tx.payoutCurrency)} strong />
      </Section>

      <Section header="Timeline">
        <View style={{ paddingVertical: 14, paddingHorizontal: 16 }}>
          {tx.events.map((e, i) => (
            <View key={e.seq} style={styles.step}>
              <View style={styles.rail}>
                <View style={[styles.dot, i === tx.events.length - 1 && { backgroundColor: colors.tint }]} />
                {i < tx.events.length - 1 && <View style={styles.line} />}
              </View>
              <View style={{ flex: 1, paddingBottom: i < tx.events.length - 1 ? 18 : 0 }}>
                <T variant="subheadline">{eventLabel(e.type)}</T>
                <T variant="footnote" color={colors.secondaryLabel}>{dateTime(e.createdAt)}</T>
              </View>
            </View>
          ))}
        </View>
      </Section>
    </Screen>
  );
}

const styles = StyleSheet.create({
  step: { flexDirection: 'row', gap: 12 },
  rail: { width: 12, alignItems: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.tertiaryLabel, marginTop: 5 },
  line: { flex: 1, width: 2, backgroundColor: colors.fill, marginTop: 4 },
});
