import { useCallback, useMemo, useState } from 'react';
import { View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { api, type Transaction } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { weight } from '@/components/theme';
import { EmptyState, IconCircle, Row, Screen, Section, Segmented, StatusBadge, T, colors, money, relativeDay, timeOf } from '@/components/ui';

type Direction = 'all' | 'outgoing' | 'incoming';

export default function Activity() {
  const { activeBranchId } = useAuth();
  const [direction, setDirection] = useState<Direction>('all');
  const [items, setItems] = useState<Transaction[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!activeBranchId) return;
    setRefreshing(true);
    try {
      const res = await api<{ transactions: Transaction[] }>('/api/transactions', { query: { branchId: activeBranchId, direction, limit: '100' } });
      setItems(res.transactions);
    } finally {
      setRefreshing(false);
    }
  }, [activeBranchId, direction]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  // Grouped by day, newest first, like Wallet.
  const groups = useMemo(() => {
    const map = new Map<string, Transaction[]>();
    for (const t of items) {
      const k = relativeDay(t.createdAt);
      map.set(k, [...(map.get(k) ?? []), t]);
    }
    return [...map.entries()];
  }, [items]);

  return (
    <Screen title="Activity" refreshing={refreshing} onRefresh={load}>
      <View style={{ marginHorizontal: 16, marginBottom: 24 }}>
        <Segmented<Direction> value={direction} onChange={setDirection}
          options={[{ value: 'all', label: 'All' }, { value: 'outgoing', label: 'Sent' }, { value: 'incoming', label: 'Received' }]} />
      </View>
      {items.length === 0 && !refreshing && <EmptyState icon="time-outline" title="No activity yet" message="Transfers from and to this branch will be listed here." />}
      {groups.map(([day, list]) => (
        <Section key={day} header={day} inset={68}>
          {list.map((t) => {
            const outgoing = t.sendingBranch.id === activeBranchId;
            return (
              <Row key={t.id}
                leading={<IconCircle name={outgoing ? 'arrow-up' : 'arrow-down'} color={outgoing ? colors.tint : colors.green} />}
                title={outgoing ? `To ${t.recipient?.fullName ?? t.receivingBranch.name}` : `From ${t.sender?.fullName ?? t.sendingBranch.name}`}
                subtitle={`${timeOf(t.createdAt)} · #${t.reference.slice(-4)}`}
                value={
                  <View style={{ alignItems: 'flex-end', gap: 4 }}>
                    <T tabular variant="subheadline" style={weight('semibold')}>
                      {outgoing ? money(t.sendAmount, t.sendCurrency) : money(t.payoutAmount, t.payoutCurrency)}
                    </T>
                    <StatusBadge status={t.status} />
                  </View>
                }
                onPress={() => router.push(`/transaction/${t.id}`)} />
            );
          })}
        </Section>
      ))}
    </Screen>
  );
}
