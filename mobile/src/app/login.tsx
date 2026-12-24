import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, Image, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View, type TextInput } from 'react-native';
import { Redirect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '@/lib/auth';
import { api, ApiError } from '@/lib/api';
import { Button, IconCircle, Notice, PlainField, T, colors } from '@/components/ui';
import { passwordChecks, PasswordRules } from '@/components/password';

/**
 * The one sign-in page for every Gamchy user. Step 1 signs in; step 2 (only when required) sets a new password;
 * then the user goes to their home app: branch staff stay here, managers and administrators go to the dashboard.
 */
export default function SignIn() {
  const { me, login, logout, refresh, openDashboard, dashboardAvailable } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [current, setCurrent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justSignedIn, setJustSignedIn] = useState(false);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);
  // The password typed in step 1 is kept in memory only, so step 2 does not ask for it again.
  const typedPassword = useRef<string | null>(null);
  const [haveTypedPassword, setHaveTypedPassword] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Something went wrong. Try again.'); } finally { setBusy(false); }
  };

  const signIn = () => run(async () => {
    typedPassword.current = password;
    setHaveTypedPassword(true);
    await login(username.trim(), password);
    setPassword('');
    setJustSignedIn(true);
  });

  const savePassword = () => run(async () => {
    await api('/api/auth/change-password', { body: { currentPassword: typedPassword.current ?? current, newPassword: next } });
    typedPassword.current = null;
    setHaveTypedPassword(false);
    setJustSignedIn(true);
    await refresh();
  });

  const goesToDashboard = !!me && !me.mustChangePassword && justSignedIn && me.home === 'dashboard';
  const noAgentAccess = !!me && !me.mustChangePassword && !me.workspaces.includes('agent');

  // On the web, managers and administrators continue straight to the dashboard.
  useEffect(() => {
    if ((goesToDashboard || noAgentAccess) && Platform.OS === 'web' && dashboardAvailable) {
      openDashboard().catch(() => setError('Could not open the dashboard. Try again.'));
    }
  }, [goesToDashboard, noAgentAccess, dashboardAvailable, openDashboard]);

  if (me && !me.mustChangePassword && !goesToDashboard && !noAgentAccess) return <Redirect href="/" />;

  let content;
  if (!me) {
    content = (
      <>
        <Brand />
        <T variant="title1" center>Sign in to Gamchy</T>
        <T variant="subheadline" color={colors.secondaryLabel} center style={styles.lede}>
          One sign-in for every branch and office. Use the details your administrator gave you.
        </T>
        <View style={styles.group}>
          <PlainField placeholder="Username" autoCapitalize="none" autoCorrect={false} autoComplete="username" textContentType="username"
            returnKeyType="next" value={username} onChangeText={setUsername} onSubmitEditing={() => passwordRef.current?.focus()} />
          <View style={styles.hairline} />
          <PlainField ref={passwordRef} placeholder="Password" secureTextEntry autoComplete="current-password" textContentType="password"
            returnKeyType="go" value={password} onChangeText={setPassword} onSubmitEditing={() => username && password && void signIn()} />
        </View>
        {error && <View style={styles.gap}><Notice tone="danger">{error}</Notice></View>}
        <Button title="Sign In" onPress={signIn} busy={busy} disabled={!username.trim() || !password} />
      </>
    );
  } else if (me.mustChangePassword) {
    const ready = passwordChecks(next, confirm).every((c) => c.ok) && (haveTypedPassword || current);
    content = (
      <>
        <View style={styles.brand}><IconCircle name="key" color={colors.goldText} size={72} /></View>
        <T variant="title1" center>Create a new password</T>
        <T variant="subheadline" color={colors.secondaryLabel} center style={styles.lede}>
          Welcome, {me.fullName.split(' ')[0]}. For your security, replace the temporary password before you continue.
        </T>
        <View style={styles.group}>
          {!haveTypedPassword && (
            <>
              <PlainField placeholder="Current password" secureTextEntry value={current} onChangeText={setCurrent} />
              <View style={styles.hairline} />
            </>
          )}
          <PlainField placeholder="New password" secureTextEntry autoComplete="new-password" textContentType="newPassword" value={next} onChangeText={setNext} />
          <View style={styles.hairline} />
          <PlainField placeholder="Confirm new password" secureTextEntry autoComplete="new-password" value={confirm} onChangeText={setConfirm} />
        </View>
        <View style={[styles.gap, { paddingHorizontal: 4 }]}><PasswordRules next={next} confirm={confirm} /></View>
        {error && <View style={styles.gap}><Notice tone="danger">{error}</Notice></View>}
        <Button title="Save and Continue" onPress={savePassword} busy={busy} disabled={!ready} />
        <Button title="Sign Out" variant="plain" onPress={() => void logout()} style={{ marginTop: 4 }} />
      </>
    );
  } else {
    content = (
      <>
        <View style={styles.brand}><IconCircle name="grid" color={colors.goldText} size={72} /></View>
        <T variant="title1" center>{dashboardAvailable && Platform.OS === 'web' ? 'Opening the dashboard…' : 'Continue in the dashboard'}</T>
        <T variant="subheadline" color={colors.secondaryLabel} center style={styles.lede}>
          Hello, {me.fullName.split(' ')[0]}. Your account manages Gamchy from the management dashboard.
        </T>
        {dashboardAvailable && Platform.OS === 'web' && !error && <ActivityIndicator color={colors.gray} style={styles.gap} />}
        {error && <View style={styles.gap}><Notice tone="danger">{error}</Notice></View>}
        {dashboardAvailable
          ? <Button title="Open Dashboard" icon="open-outline" onPress={() => void run(openDashboard)} busy={busy} />
          : <View style={styles.gap}><Notice tone="info">Open the Gamchy dashboard on a computer and sign in there.</Notice></View>}
        {me.workspaces.includes('agent') && (
          <Button title="Use the Branch App Instead" variant="plain" onPress={() => setJustSignedIn(false)} style={{ marginTop: 4 }} />
        )}
        <Button title="Sign Out" variant="plain" onPress={() => { setJustSignedIn(false); void logout(); }} />
      </>
    );
  }

  return <Shell>{content}</Shell>;
}

function Shell({ children }: { children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: colors.background }}>
      <ScrollView keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.scroll, { paddingTop: insets.top + 48, paddingBottom: insets.bottom + 24 }]}>
        <View style={styles.column}>{children}</View>
        <View style={styles.footer}>
          <T variant="caption1" color={colors.secondaryLabel} center>
            Protected sign-in · Your session is stored securely on this device.
          </T>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Brand() {
  return (
    <View style={styles.brand}>
      <Image source={require('../../assets/brand/gamchy-mark.png')} style={styles.mark} resizeMode="contain"
        accessibilityRole="image" accessibilityLabel="Gamchy" />
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 1, paddingHorizontal: 24, justifyContent: 'space-between' },
  column: { width: '100%', maxWidth: 400, alignSelf: 'center' },
  brand: { alignItems: 'center', marginBottom: 20 },
  mark: { width: 70, height: 80 },
  lede: { marginTop: 8, marginBottom: 28, paddingHorizontal: 8 },
  group: { backgroundColor: colors.surface, borderRadius: 12, overflow: 'hidden', marginBottom: 16 },
  hairline: { height: StyleSheet.hairlineWidth, backgroundColor: colors.separator, marginLeft: 16 },
  gap: { marginBottom: 16 },
  footer: { marginTop: 32, paddingHorizontal: 16 },
});
