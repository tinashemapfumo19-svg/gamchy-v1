import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { api, type Transaction } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useLiveEvents } from '@/lib/realtime';
import {
  Avatar, IconCircle, LiveIndicator, Row, Screen, Section, T, colors, formatAmount, money, type IconName,
} from '@/components/ui';
import { weight } from '@/components/theme';
import { AccountDrawer } from '@/components/AccountDrawer';


export default function Home() {
  const { me, myBranches, activeBranchId, setActiveBranchId, can } = useAuth();
  const [accountOpen, setAccountOpen] = useState(false);
  const [awaiting, setAwaiting] = useState<Transaction[]>([]);
  const [incoming, setIncoming] = useState<Transaction[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const branch = myBranches.find((b) => b.id === activeBranchId);

  const load = useCallback(async () => {
    if (!activeBranchId) return;
    setRefreshing(true);
    try {
      const [out, inc] = await Promise.all([
        can('transactions.read')
          ? api<{ transactions: Transaction[] }>('/api/transactions', { query: { branchId: activeBranchId, direction: 'outgoing', status: 'AWAITING_PAYMENT' } })
          : Promise.resolve({ transactions: [] }),
        can('payouts.incoming')
          ? api<{ transactions: Transaction[] }>('/api/transactions/incoming', { query: { branchId: activeBranchId } })
          : Promise.resolve({ transactions: [] }),
      ]);
      setAwaiting(out.transactions);
      setIncoming(inc.transactions);
    } finally {
      setRefreshing(false);
    }
  }, [activeBranchId, can]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));
  const { connected } = useLiveEvents(activeBranchId, () => void load());
  const firstName = me?.fullName.split(' ')[0] ?? '';
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <Screen title={`Hi, ${firstName}`} eyebrow={today} refreshing={refreshing} onRefresh={load}
      accessory={
        <Pressable onPress={() => setAccountOpen(true)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Account"
          style={({ pressed }) => pressed && { opacity: 0.7 }}>
          <Avatar name={me?.fullName ?? ''} size={38} />
        </Pressable>
      }>
      <AccountDrawer open={accountOpen} onClose={() => setAccountOpen(false)} />

      <Section header="Branch">
        <Row icon="business" iconColor={colors.gold} title={branch?.name ?? 'No branch assigned'}
          subtitle={branch ? `${branch.code} · Pays out in ${branch.currency}` : 'Ask an administrator to assign you a branch.'}
          value={<LiveIndicator connected={connected} />} />
        {myBranches.length > 1 && myBranches.filter((b) => b.id !== activeBranchId).map((b) => (
          <Row key={b.id} title={`Switch to ${b.name}`} subtitle={b.code} tint onPress={() => setActiveBranchId(b.id)} chevron={false} />
        ))}
      </Section>

      <View style={styles.tiles}>
        {can('transactions.create') && (
          <Tile icon="paper-plane" color={colors.ink} title="New Transfer" detail="Send money" onPress={() => router.push('/send')} />
        )}
        {can('payouts.incoming') && (
          <Tile icon="arrow-down" color={colors.goldText} title="Pay Out" onPress={() => router.push('/incoming')}
            detail={incoming.length === 1 ? '1 ready' : `${incoming.length} ready`} badge={incoming.length} />
        )}
      </View>

      {can('transactions.read') && (
        <Section header="Waiting for cash" inset={68}
          footer={awaiting.length ? 'Tap a transfer when the customer hands over the cash.' : 'New transfers appear here until the cash is received.'}>
          {awaiting.length === 0
            ? <Row icon="checkmark" iconColor={colors.green} title="All caught up" subtitle="No transfers are waiting for cash." />
            : awaiting.slice(0, 6).map((t) => (
              <Row key={t.id} leading={<IconCircle name="hourglass-outline" color={colors.orange} size={40} />}
                title={t.recipient?.fullName ?? t.reference} subtitle={t.reference}
                value={money(t.totalCollectAmount, t.sendCurrency)} strong onPress={() => router.push(`/receive-cash/${t.id}`)} />
            ))}
        </Section>
      )}
    </Screen>
  );
}


function Tile({ icon, color, title, detail, onPress, badge }: {
  icon: IconName; color: string; title: string; detail: string; onPress(): void; badge?: number;
}) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button"
      style={({ pressed }) => [styles.tile, { opacity: pressed ? 0.75 : 1, transform: [{ scale: pressed ? 0.98 : 1 }] }]}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <IconCircle name={icon} color={color} size={44} />
        {!!badge && (
          <View style={styles.badge}>
            <T variant="caption1" color={colors.goldLight} style={weight('bold')}>{formatAmount(String(badge)).replace(/\.00$/, '')}</T>
          </View>
        )}
      </View>
      <View style={{ marginTop: 14 }}>
        <T variant="headline">{title}</T>
        <T variant="footnote" color={colors.secondaryLabel}>{detail}</T>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  tiles: { flexDirection: 'row', gap: 12, marginHorizontal: 16, marginBottom: 28 },
  tile: {
    flex: 1, backgroundColor: colors.surface, borderRadius: 16, padding: 16,
    shadowColor: '#000', shadowOpacity: 0.04, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 1,
  },
  badge: { backgroundColor: colors.ink, minWidth: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 7 },
});
