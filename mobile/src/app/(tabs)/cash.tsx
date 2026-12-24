import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { EmptyState, IconCircle, Row, Screen, Section, T, colors, dateTime, formatAmount } from '@/components/ui';
import { weight } from '@/components/theme';

interface Position { currency: string; cashIn: string; cashOut: string; balance: string; movements: number }
interface Movement { id: string; type: string; direction: 'IN' | 'OUT'; currency: string; amount: string; reference: string | null; createdBy: string; createdAt: string }

const TYPE_LABELS: Record<string, string> = {
  OPENING_BALANCE: 'Opening float', COLLECTION: 'Cash received', PAYOUT: 'Cash paid out', ADJUSTMENT: 'Adjustment',
  TRANSFER: 'Cash transfer', REFUND: 'Refund', SETTLEMENT: 'Settlement',
};

export default function Cash() {
  const { activeBranchId, myBranches } = useAuth();
  const branch = myBranches.find((b) => b.id === activeBranchId);
  const [positions, setPositions] = useState<Position[]>([]);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!activeBranchId) return;
    setRefreshing(true);
    try {
      const [p, m] = await Promise.all([
        api<{ positions: Position[] }>('/api/cash/position', { query: { branchId: activeBranchId } }),
        api<{ movements: Movement[] }>('/api/cash/movements', { query: { branchId: activeBranchId, limit: '50' } }),
      ]);
      setPositions(p.positions);
      setMovements(m.movements);
    } finally {
      setRefreshing(false);
    }
  }, [activeBranchId]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  return (
    <Screen title="Cash" eyebrow={branch?.name} refreshing={refreshing} onRefresh={load}>
      {positions.length === 0 && !refreshing && <EmptyState icon="wallet-outline" title="No cash recorded" message="Cash received and paid out at this branch is tracked here." />}
      {positions.map((p) => (
        <View key={p.currency} style={styles.card}>
          <T variant="subheadline" color={colors.secondaryLabel}>Expected cash on hand</T>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, marginTop: 2 }}>
            <T variant="title3" color={colors.secondaryLabel}>{p.currency}</T>
            <T variant="largeTitle" tabular>{formatAmount(p.balance)}</T>
          </View>
          <View style={styles.split}>
            <Stat label="In" value={formatAmount(p.cashIn)} color={colors.greenText} icon="↓" />
            <View style={styles.divider} />
            <Stat label="Out" value={formatAmount(p.cashOut)} color={colors.red} icon="↑" />
          </View>
        </View>
      ))}
      {movements.length > 0 && (
        <Section header="Recent movements" inset={68}>
          {movements.map((m) => (
            <Row key={m.id}
              leading={<IconCircle name={m.direction === 'IN' ? 'add' : 'remove'} color={m.direction === 'IN' ? colors.green : colors.red} />}
              title={TYPE_LABELS[m.type] ?? m.type}
              subtitle={`${m.reference ? `${m.reference} · ` : ''}${dateTime(m.createdAt)}`}
              value={`${m.direction === 'IN' ? '+' : '−'}${formatAmount(m.amount)}`}
              valueColor={m.direction === 'IN' ? colors.greenText : colors.label} strong />
          ))}
        </Section>
      )}
    </Screen>
  );
}

function Stat({ label, value, color, icon }: { label: string; value: string; color: string; icon: string }) {
  return (
    <View style={{ flex: 1 }}>
      <T variant="footnote" color={colors.secondaryLabel}>{icon} {label}</T>
      <T variant="headline" tabular color={color} style={weight('semibold')}>{value}</T>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: 16, padding: 20, marginHorizontal: 16, marginBottom: 20 },
  split: { flexDirection: 'row', marginTop: 16, paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator },
  divider: { width: StyleSheet.hairlineWidth, backgroundColor: colors.separator, marginHorizontal: 16 },
});
