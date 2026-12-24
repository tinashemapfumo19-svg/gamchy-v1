import { useEffect, useState } from 'react';
import { Animated, Easing, Modal, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '@/lib/auth';
import { Avatar, Icon, Row, Section, T, colors } from '@/components/ui';
import { weight } from '@/components/theme';

const ROLE_NAMES: Record<string, string> = {
  ADMINISTRATOR: 'Administrator', BRANCH_MANAGER: 'Branch manager', CASHIER: 'Cashier', PAYOUT_OFFICER: 'Payout officer',
};
export const roleName = (r: string) => ROLE_NAMES[r] ?? r;

/** Matches the centred column the app uses on the web (see the root layout). */
const WEB_COLUMN = 520;

/**
 * Account drawer: who is signed in, password, the management dashboard and sign out.
 * Slides in from the right, where the avatar that opens it sits. Tap outside, the close button
 * or Android's back button to close it.
 */
export function AccountDrawer({ open, onClose }: { open: boolean; onClose(): void }) {
  const { me, myBranches, activeBranchId, logout, openDashboard, dashboardAvailable } = useAuth();
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const columnWidth = Platform.OS === 'web' ? Math.min(screenWidth, WEB_COLUMN) : screenWidth;
  const width = Math.min(340, Math.round(columnWidth * 0.86));
  const [progress] = useState(() => new Animated.Value(0));
  const native = Platform.OS !== 'web';

  useEffect(() => {
    if (!open) return;
    progress.setValue(0);
    Animated.timing(progress, { toValue: 1, duration: 280, easing: Easing.out(Easing.cubic), useNativeDriver: native }).start();
  }, [open, progress, native]);

  /** Slides out, then closes; `then` runs once the drawer is gone (navigation, sign-out). */
  const close = (then?: () => void) => {
    Animated.timing(progress, { toValue: 0, duration: 200, easing: Easing.in(Easing.cubic), useNativeDriver: native })
      .start(() => { onClose(); then?.(); });
  };

  const branch = myBranches.find((b) => b.id === activeBranchId);
  const translateX = progress.interpolate({ inputRange: [0, 1], outputRange: [width, 0] });
  const scrimOpacity = progress.interpolate({ inputRange: [0, 1], outputRange: [0, 1] });

  return (
    <Modal visible={open} transparent animationType="none" onRequestClose={() => close()} statusBarTranslucent>
      <View style={styles.column}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.scrim, { opacity: scrimOpacity }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => close()} accessibilityLabel="Close account menu" />
        </Animated.View>

        <Animated.View style={[styles.panel, { width, transform: [{ translateX }] }]} accessibilityViewIsModal>
          <ScrollView contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 24 }}>
            <View style={styles.top}>
              <T variant="footnote" color={colors.secondaryLabel} style={[weight('semibold'), { textTransform: 'uppercase' }]}>Account</T>
              <Pressable onPress={() => close()} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close"
                style={({ pressed }) => [styles.closeButton, pressed && { opacity: 0.6 }]}>
                <Icon name="close" size={18} color={colors.secondaryLabel} />
              </Pressable>
            </View>

            <View style={styles.profile}>
              <Avatar name={me?.fullName ?? ''} size={64} />
              <T variant="title3" style={{ marginTop: 12 }} center numberOfLines={2}>{me?.fullName}</T>
              <T variant="subheadline" color={colors.secondaryLabel} center>{me?.username}</T>
              <T variant="footnote" color={colors.secondaryLabel} center style={{ marginTop: 2 }}>
                {me?.roles.map(roleName).join(', ')}
              </T>
              {branch && (
                <View style={styles.branchPill}>
                  <Icon name="business" size={13} color={colors.goldText} />
                  <T variant="caption1" color={colors.goldText} style={weight('semibold')}>{branch.name}</T>
                </View>
              )}
            </View>

            <Section inset={60}>
              <Row icon="key" iconColor={colors.orange} title="Change Password" onPress={() => close(() => router.push('/change-password'))} />
              {dashboardAvailable && (
                <Row icon="grid" iconColor={colors.ink} title="Management Dashboard" onPress={() => close(() => void openDashboard())} />
              )}
            </Section>

            <Section inset={60}>
              <Row icon="log-out" iconColor={colors.red} title="Sign Out" destructive chevron={false} onPress={() => close(() => void logout())} />
            </Section>
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  // On the web the app is a centred column, so the drawer opens inside it rather than at the window's edge.
  column: { flex: 1, width: '100%', maxWidth: Platform.OS === 'web' ? WEB_COLUMN : undefined, alignSelf: 'center', overflow: 'hidden' },
  scrim: { backgroundColor: 'rgba(0,0,0,0.32)' },
  panel: {
    position: 'absolute', top: 0, bottom: 0, right: 0, backgroundColor: colors.background,
    shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 24, shadowOffset: { width: -4, height: 0 }, elevation: 16,
  },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, marginBottom: 8 },
  closeButton: { width: 30, height: 30, borderRadius: 15, backgroundColor: colors.fill, alignItems: 'center', justifyContent: 'center' },
  profile: { alignItems: 'center', paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24 },
  branchPill: {
    flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 12, paddingHorizontal: 10, paddingVertical: 5,
    borderRadius: 999, backgroundColor: colors.goldSoft,
  },
});
