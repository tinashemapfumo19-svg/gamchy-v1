import { Platform, StyleSheet, type ColorValue } from 'react-native';
import { Redirect, Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '@/lib/auth';
import { Loading, type IconName } from '@/components/ui';
import { colors, interFonts } from '@/components/theme';

const icon = (on: IconName, off: IconName) =>
  function TabIcon({ focused, color }: { focused: boolean; color: ColorValue }) {
    return <Ionicons name={focused ? on : off} size={25} color={color as string} />;
  };

export default function TabsLayout() {
  const { loading, me, can } = useAuth();
  if (loading) return <Loading />;
  // Signed out, a password change pending, or an account without branch work: the shared sign-in page handles it.
  if (!me || me.mustChangePassword || !me.workspaces.includes('agent')) return <Redirect href="/login" />;

  // Tabs a user cannot use are hidden (href: null); the server enforces the same permissions.
  return (
    <Tabs screenOptions={{
      headerShown: false,
      tabBarActiveTintColor: colors.ink,
      tabBarInactiveTintColor: colors.gray,
      tabBarStyle: {
        backgroundColor: 'rgba(249,249,249,0.96)', borderTopColor: colors.separator, borderTopWidth: StyleSheet.hairlineWidth,
        // The browser preview has no safe-area inset, so give labels room to breathe.
        ...(Platform.OS === 'web' ? { height: 70, paddingTop: 4, paddingBottom: 8 } : null),
      },
      tabBarLabelStyle: Platform.OS === 'ios' ? { fontSize: 10, fontWeight: '500' } : { fontSize: 10, lineHeight: 13, fontFamily: interFonts.medium },
    }}>
      <Tabs.Screen name="index" options={{ title: 'Home', tabBarIcon: icon('home', 'home-outline') }} />
      <Tabs.Screen name="send" options={{ title: 'Send', tabBarIcon: icon('paper-plane', 'paper-plane-outline'), href: can('transactions.create') ? undefined : null }} />
      <Tabs.Screen name="incoming" options={{ title: 'Pay Out', tabBarIcon: icon('arrow-down-circle', 'arrow-down-circle-outline'), href: can('payouts.incoming') ? undefined : null }} />
      <Tabs.Screen name="history" options={{ title: 'Activity', tabBarIcon: icon('time', 'time-outline'), href: can('transactions.read') ? undefined : null }} />
      <Tabs.Screen name="cash" options={{ title: 'Cash', tabBarIcon: icon('wallet', 'wallet-outline'), href: can('cash.manage') || can('cash.monitor') ? undefined : null }} />
    </Tabs>
  );
}
