import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { api, type Transaction } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useLiveEvents } from '@/lib/realtime';
import { Avatar, EmptyState, LiveIndicator, Notice, Row, Screen, Section, colors, money, relativeDay } from '@/components/ui';

export default function Incoming() {
  const { activeBranchId, myBranches } = useAuth();
  const branch = myBranches.find((b) => b.id === activeBranchId);
  const [items, setItems] = useState<Transaction[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!activeBranchId) return;
    setRefreshing(true);
    try {
      const res = await api<{ transactions: Transaction[] }>('/api/transactions/incoming', { query: { branchId: activeBranchId } });
      setItems(res.transactions);
    } finally {
      setRefreshing(false);
    }
  }, [activeBranchId]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));
  const { connected } = useLiveEvents(activeBranchId, (e) => {
    if (e.eventType === 'transaction.ready_for_payout') setFlash(`${e.payload.reference} is ready to pay out.`);
    void load();
  });

  return (
    <Screen title="Pay Out" eyebrow={branch?.name} accessory={<LiveIndicator connected={connected} />} refreshing={refreshing} onRefresh={load}>
      {flash && <View style={{ marginHorizontal: 16, marginBottom: 20 }}><Notice tone="info" icon="notifications" title="New transfer">{flash}</Notice></View>}
      {items.length === 0 ? (
        <EmptyState icon="file-tray-outline" title="Nothing to pay out" message="Transfers sent to this branch appear here the moment the cash is received." />
      ) : (
        <Section header={`${items.length} ready to pay out`} inset={68} footer="Check the recipient's ID, then ask for the code they received on WhatsApp.">
          {items.map((t) => (
            <Row key={t.id} leading={<Avatar name={t.recipient?.fullName ?? '?'} />}
              title={t.recipient?.fullName ?? '—'} subtitle={`From ${t.sendingBranch.name} · ${relativeDay(t.fundedAt ?? t.createdAt)}`}
              value={money(t.payoutAmount, t.payoutCurrency)} valueColor={colors.label} strong onPress={() => router.push(`/payout/${t.id}`)} />
          ))}
        </Section>
      )}
    </Screen>
  );
}
