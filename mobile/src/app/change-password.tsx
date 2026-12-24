import { useState } from 'react';
import { router } from 'expo-router';
import { api, ApiError } from '@/lib/api';
import { Button, ErrorNotice, Notice, PlainField, Screen, Section, T, colors } from '@/components/ui';
import { passwordChecks, PasswordRules } from '@/components/password';
import { View } from 'react-native';

/** Voluntary password change from Home › Account. (The first-time change happens on the sign-in page.) */
export default function ChangePassword() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      await api('/api/auth/change-password', { body: { currentPassword: current, newPassword: next } });
      setDone(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not change the password');
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Screen>
        <View style={{ marginHorizontal: 16, gap: 16 }}>
          <Notice tone="success" title="Password changed">You stay signed in here. Other devices have been signed out.</Notice>
          <Button title="Done" onPress={() => router.back()} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen>
      <Section footer="Changing your password signs you out on every other device.">
        <PlainField placeholder="Current password" secureTextEntry autoComplete="current-password" value={current} onChangeText={setCurrent} />
        <PlainField placeholder="New password" secureTextEntry autoComplete="new-password" value={next} onChangeText={setNext} />
        <PlainField placeholder="Confirm new password" secureTextEntry autoComplete="new-password" value={confirm} onChangeText={setConfirm} />
      </Section>
      <View style={{ marginHorizontal: 20, marginTop: -8, marginBottom: 24 }}>
        <T variant="footnote" color={colors.secondaryLabel} style={{ marginBottom: 8 }}>REQUIREMENTS</T>
        <PasswordRules next={next} confirm={confirm} />
      </View>
      <ErrorNotice error={error} />
      <View style={{ marginHorizontal: 16 }}>
        <Button title="Change Password" onPress={submit} busy={busy} disabled={!current || !passwordChecks(next, confirm).every((c) => c.ok)} />
      </View>
    </Screen>
  );
}
