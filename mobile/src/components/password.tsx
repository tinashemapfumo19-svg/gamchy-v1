import { Ionicons } from '@expo/vector-icons';
import { View } from 'react-native';
import { colors, T } from './ui';

/** Mirrors the server's rule (lib/validation.ts newPassword). The server still has the final say. */
export function passwordChecks(next: string, confirm: string) {
  return [
    { label: 'At least 12 characters', ok: next.length >= 12 },
    { label: 'Upper-case and lower-case letters', ok: /[A-Z]/.test(next) && /[a-z]/.test(next) },
    { label: 'At least one number', ok: /\d/.test(next) },
    { label: 'Both entries match', ok: next.length > 0 && next === confirm },
  ];
}

export function PasswordRules({ next, confirm }: { next: string; confirm: string }) {
  return (
    <View style={{ gap: 6 }}>
      {passwordChecks(next, confirm).map((c) => (
        <View key={c.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Ionicons name={c.ok ? 'checkmark-circle' : 'ellipse-outline'} size={17} color={c.ok ? colors.green : colors.tertiaryLabel} />
          <T variant="footnote" color={c.ok ? colors.label : colors.secondaryLabel}>{c.label}</T>
        </View>
      ))}
    </View>
  );
}
