import { Children, isValidElement, useState, type ComponentProps, type ComponentRef, type ReactNode, type Ref } from 'react';
import {
  ActivityIndicator, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View,
  type StyleProp, type TextInputProps, type TextStyle, type ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, radius, soft, type, weight, type TypeVariant } from './theme';

export { colors, type } from './theme';
export type IconName = ComponentProps<typeof Ionicons>['name'];

// ───────── Text ─────────

export function T({ variant = 'body', color = colors.label, style, children, numberOfLines, center, tabular }: {
  variant?: TypeVariant; color?: string; style?: StyleProp<TextStyle>; children: ReactNode; numberOfLines?: number;
  center?: boolean; tabular?: boolean;
}) {
  return (
    <Text numberOfLines={numberOfLines}
      style={[type[variant], { color }, center && { textAlign: 'center' }, tabular && { fontVariant: ['tabular-nums'] }, style]}>
      {children}
    </Text>
  );
}

export const Icon = ({ name, size = 22, color = colors.tint }: { name: IconName; size?: number; color?: string }) =>
  <Ionicons name={name} size={size} color={color} />;

/** iOS Settings-style icon: a white glyph on a rounded, coloured square (a black glyph on brand gold). */
export function IconTile({ name, color = colors.tint, size = 30 }: { name: IconName; color?: string; size?: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.24, backgroundColor: color, alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name={name} size={size * 0.6} color={color === colors.gold ? colors.ink : colors.white} />
    </View>
  );
}

/** A soft, round icon badge (tinted background, coloured glyph). */
export function IconCircle({ name, color = colors.tint, size = 40 }: { name: IconName; color?: string; size?: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: soft(color), alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name={name} size={size * 0.5} color={color} />
    </View>
  );
}

export function Avatar({ name, size = 40 }: { name: string; size?: number }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={[type.headline, { color: colors.goldLight, fontSize: size * 0.4, lineHeight: size * 0.5 }]}>{initials || '?'}</Text>
    </View>
  );
}

// ───────── Layout ─────────

/**
 * Grouped-background screen. With `title` it draws an iOS large title (for tab screens, whose header is hidden);
 * without it, the navigation header above provides the title.
 */
export function Screen({ title, eyebrow, accessory, children, refreshing, onRefresh, scroll = true }: {
  title?: string; eyebrow?: string; accessory?: ReactNode; children: ReactNode;
  refreshing?: boolean; onRefresh?: () => void; scroll?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const header = title ? (
    <View style={styles.largeHeader}>
      <View style={{ flex: 1 }}>
        {eyebrow && <T variant="footnote" color={colors.secondaryLabel} style={[weight('semibold'), { textTransform: 'uppercase' }]}>{eyebrow}</T>}
        <T variant="largeTitle" numberOfLines={1}>{title}</T>
      </View>
      {accessory}
    </View>
  ) : null;
  const pad = { paddingTop: title ? insets.top + 12 : 16, paddingBottom: 32 };
  if (!scroll) return <View style={[styles.screen, pad]}>{header}{children}</View>;
  return (
    <ScrollView style={styles.screen} contentContainerStyle={pad} keyboardShouldPersistTaps="handled"
      refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={colors.gray} /> : undefined}>
      {header}
      {children}
    </ScrollView>
  );
}

/** Inset grouped list section: uppercase header, rounded white body with hairline separators, footnote footer. */
export function Section({ header, footer, children, inset = 16, style }: {
  header?: string; footer?: ReactNode; children: ReactNode; inset?: number; style?: StyleProp<ViewStyle>;
}) {
  const items = Children.toArray(children).filter(isValidElement);
  return (
    <View style={[styles.section, style]}>
      {header && <T variant="footnote" color={colors.secondaryLabel} style={styles.sectionHeader}>{header.toUpperCase()}</T>}
      {items.length > 0 && (
        <View style={styles.sectionBody}>
          {items.map((child, i) => (
            <View key={child.key ?? i}>
              {i > 0 && <View style={[styles.hairline, { marginLeft: inset }]} />}
              {child}
            </View>
          ))}
        </View>
      )}
      {footer && (typeof footer === 'string'
        ? <T variant="footnote" color={colors.secondaryLabel} style={styles.sectionFooter}>{footer}</T>
        : <View style={styles.sectionFooter}>{footer}</View>)}
    </View>
  );
}

/** A table row. Tappable rows get a chevron and the iOS highlight. */
export function Row({ title, subtitle, value, valueColor, strong, icon, iconColor, leading, onPress, chevron, destructive, tint, numberOfLines = 1 }: {
  title: ReactNode; subtitle?: ReactNode; value?: ReactNode; valueColor?: string; strong?: boolean;
  icon?: IconName; iconColor?: string; leading?: ReactNode; onPress?: () => void; chevron?: boolean;
  destructive?: boolean; tint?: boolean; numberOfLines?: number;
}) {
  const titleColor = destructive ? colors.red : tint ? colors.tint : colors.label;
  const body = (
    <View style={styles.row}>
      {icon && <View style={{ marginRight: 14 }}><IconTile name={icon} color={iconColor} /></View>}
      {leading && <View style={{ marginRight: 12 }}>{leading}</View>}
      <View style={{ flex: 1, minWidth: 0 }}>
        {typeof title === 'string' ? <T color={titleColor} numberOfLines={numberOfLines}>{title}</T> : title}
        {subtitle !== undefined && (typeof subtitle === 'string'
          ? <T variant="subheadline" color={colors.secondaryLabel} numberOfLines={numberOfLines}>{subtitle}</T>
          : subtitle)}
      </View>
      {value !== undefined && (typeof value === 'string'
        ? <T tabular color={valueColor ?? (strong ? colors.label : colors.secondaryLabel)} style={[strong && weight('semibold'), { marginLeft: 12, flexShrink: 1, textAlign: 'right' }]}>{value}</T>
        : <View style={{ marginLeft: 12 }}>{value}</View>)}
      {(chevron ?? !!onPress) && <Ionicons name="chevron-forward" size={18} color={colors.tertiaryLabel} style={{ marginLeft: 6 }} />}
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => pressed && { backgroundColor: colors.pressed }}>
      {body}
    </Pressable>
  );
}

/** Label/value pair for details screens (Settings › About style). */
export const Detail = ({ label, value, strong }: { label: string; value: ReactNode; strong?: boolean }) =>
  <Row title={label} value={value} strong={strong} numberOfLines={2} />;

// ───────── Controls ─────────

/** Text field row for use inside a Section: small label above the input. */
export function Field({ label, error, trailing, ...input }: TextInputProps & { label: string; error?: string | null; trailing?: ReactNode }) {
  return (
    <View style={styles.field}>
      <T variant="footnote" color={error ? colors.red : colors.secondaryLabel} style={weight('medium')}>{error ?? label}</T>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <TextInput placeholderTextColor={colors.tertiaryLabel} selectionColor={colors.tint}
          {...input} style={[type.body, styles.input, input.style]} />
        {trailing}
      </View>
    </View>
  );
}

/** Borderless input for sign-in style groups (placeholder only). */
export function PlainField({ secureTextEntry, ...input }: TextInputProps & { ref?: Ref<ComponentRef<typeof TextInput>> }) {
  const [hidden, setHidden] = useState(true);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16 }}>
      <TextInput placeholderTextColor={colors.tertiaryLabel} selectionColor={colors.tint}
        secureTextEntry={secureTextEntry && hidden} {...input} style={[type.body, styles.plainInput, input.style]} />
      {secureTextEntry && (
        <Pressable onPress={() => setHidden((h) => !h)} hitSlop={10} accessibilityLabel={hidden ? 'Show password' : 'Hide password'}>
          <Ionicons name={hidden ? 'eye-outline' : 'eye-off-outline'} size={20} color={colors.gray} />
        </Pressable>
      )}
    </View>
  );
}

type ButtonVariant = 'filled' | 'tinted' | 'plain' | 'destructive' | 'success';
export function Button({ title, onPress, busy, disabled, variant = 'filled', icon, style, compact }: {
  title: string; onPress(): void; busy?: boolean; disabled?: boolean; variant?: ButtonVariant; icon?: IconName;
  style?: StyleProp<ViewStyle>; compact?: boolean;
}) {
  const palette: Record<ButtonVariant, { bg: string; fg: string }> = {
    filled: { bg: colors.ink, fg: colors.white },
    tinted: { bg: colors.tintSoft, fg: colors.tint },
    plain: { bg: 'transparent', fg: colors.tint },
    destructive: { bg: soft(colors.red, 0.12), fg: colors.red },
    success: { bg: colors.green, fg: colors.white },
  };
  const off = disabled || busy;
  const solid = variant === 'filled' || variant === 'success';
  // Disabled solid buttons turn grey (iOS); tinted and plain ones fade.
  const { bg, fg } = off && solid ? { bg: colors.fill, fg: colors.tertiaryLabel } : palette[variant];
  return (
    <Pressable accessibilityRole="button" onPress={onPress} disabled={off}
      style={({ pressed }) => [
        styles.button, compact && styles.buttonCompact, { backgroundColor: bg },
        { opacity: off && !solid ? 0.4 : pressed ? 0.72 : 1, transform: [{ scale: pressed ? 0.985 : 1 }] }, style,
      ]}>
      {busy ? <ActivityIndicator color={solid ? colors.gray : fg} /> : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {icon && <Ionicons name={icon} size={compact ? 17 : 19} color={fg} />}
          <T variant={compact ? 'subheadline' : 'headline'} style={weight('semibold')} color={fg}>{title}</T>
        </View>
      )}
    </Pressable>
  );
}

export function Segmented<V extends string>({ options, value, onChange }: {
  options: { value: V; label: string }[]; value: V; onChange(v: V): void;
}) {
  return (
    <View style={styles.segmented}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable key={o.value} onPress={() => onChange(o.value)} style={[styles.segment, on && styles.segmentOn]} accessibilityRole="tab" accessibilityState={{ selected: on }}>
            <T variant="footnote" style={weight(on ? 'semibold' : 'medium')}>{o.label}</T>
          </Pressable>
        );
      })}
    </View>
  );
}

// ───────── Feedback ─────────

const STATUS: Record<string, { label: string; color: string; text: string }> = {
  AWAITING_PAYMENT: { label: 'Awaiting cash', color: colors.orange, text: colors.orangeText },
  FUNDED: { label: 'Ready for payout', color: colors.tint, text: colors.tint },
  PAID_OUT: { label: 'Paid out', color: colors.green, text: colors.greenText },
  CANCELLED: { label: 'Cancelled', color: colors.gray, text: colors.secondaryLabel },
};
export const statusInfo = (s: string) => STATUS[s] ?? { label: s.replaceAll('_', ' ').toLowerCase(), color: colors.gray, text: colors.secondaryLabel };

export function StatusBadge({ status }: { status: string }) {
  const s = statusInfo(status);
  return (
    <View style={[styles.badge, { backgroundColor: soft(s.color, 0.14) }]}>
      <T variant="caption1" color={s.text} style={weight('semibold')}>{s.label}</T>
    </View>
  );
}

export function LiveIndicator({ connected }: { connected: boolean }) {
  return (
    <View style={[styles.badge, { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: soft(connected ? colors.green : colors.orange, 0.14) }]}>
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: connected ? colors.green : colors.orange }} />
      <T variant="caption1" color={connected ? colors.greenText : colors.orangeText} style={weight('semibold')}>{connected ? 'Live' : 'Connecting'}</T>
    </View>
  );
}

const TONES = {
  info: { color: colors.tint, icon: 'information-circle' as IconName },
  success: { color: colors.green, icon: 'checkmark-circle' as IconName },
  warning: { color: colors.orange, icon: 'warning' as IconName },
  danger: { color: colors.red, icon: 'alert-circle' as IconName },
};
/** Inline message card with an icon. */
export function Notice({ tone = 'info', title, children, icon }: { tone?: keyof typeof TONES; title?: string; children?: ReactNode; icon?: IconName }) {
  const t = TONES[tone];
  return (
    <View style={[styles.notice, { backgroundColor: soft(t.color, 0.1) }]}>
      <Ionicons name={icon ?? t.icon} size={22} color={t.color} />
      <View style={{ flex: 1 }}>
        {title && <T variant="subheadline" style={weight('semibold')}>{title}</T>}
        {children !== undefined && (typeof children === 'string'
          ? <T variant="subheadline" color={colors.secondaryLabel}>{children}</T> : children)}
      </View>
    </View>
  );
}

export const ErrorNotice = ({ error }: { error: string | null }) =>
  error ? <View style={{ marginHorizontal: 16, marginBottom: 16 }}><Notice tone="danger">{error}</Notice></View> : null;

export function EmptyState({ icon, title, message }: { icon: IconName; title: string; message?: string }) {
  return (
    <View style={{ alignItems: 'center', paddingVertical: 56, paddingHorizontal: 32, gap: 8 }}>
      <Ionicons name={icon} size={52} color={colors.tertiaryLabel} />
      <T variant="title3" center>{title}</T>
      {message && <T variant="subheadline" color={colors.secondaryLabel} center>{message}</T>}
    </View>
  );
}

export function Loading() {
  return <View style={[styles.screen, { alignItems: 'center', justifyContent: 'center' }]}><ActivityIndicator color={colors.gray} /></View>;
}

/** Big centred amount, as on a payment confirmation. */
export function AmountHero({ caption, amount, currency, detail, status, icon, iconColor }: {
  caption: string; amount: string; currency: string; detail?: ReactNode; status?: string; icon?: IconName; iconColor?: string;
}) {
  return (
    <View style={styles.hero}>
      {icon && <View style={{ marginBottom: 12 }}><IconCircle name={icon} color={iconColor} size={56} /></View>}
      <T variant="subheadline" color={colors.secondaryLabel} center>{caption}</T>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, marginTop: 2 }}>
        <T variant="title3" color={colors.secondaryLabel}>{currency}</T>
        <T variant="largeTitle" tabular style={{ fontSize: 44, lineHeight: 52 }}>{formatAmount(amount)}</T>
      </View>
      {detail !== undefined && (typeof detail === 'string' ? <T variant="subheadline" color={colors.secondaryLabel} center>{detail}</T> : detail)}
      {status && <View style={{ marginTop: 10 }}><StatusBadge status={status} /></View>}
    </View>
  );
}

/** Bottom action sheet confirmation (works on Android, iOS and the web, unlike Alert on web). */
export function ConfirmSheet({ visible, title, message, confirmLabel, destructive, onConfirm, onCancel }: {
  visible: boolean; title: string; message?: string; confirmLabel: string; destructive?: boolean; onConfirm(): void; onCancel(): void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable style={styles.scrim} onPress={onCancel} />
      <View style={[styles.sheetWrap, { paddingBottom: insets.bottom + 8 }]}>
        <View style={styles.sheet}>
          <View style={{ padding: 16, alignItems: 'center', gap: 4 }}>
            <T variant="footnote" color={colors.secondaryLabel} style={weight('semibold')} center>{title}</T>
            {message && <T variant="footnote" color={colors.secondaryLabel} center>{message}</T>}
          </View>
          <View style={styles.hairline} />
          <Pressable onPress={onConfirm} style={({ pressed }) => [styles.sheetButton, pressed && { backgroundColor: colors.pressed }]}>
            <T variant="title3" color={destructive ? colors.red : colors.tint} style={weight('regular')}>{confirmLabel}</T>
          </Pressable>
        </View>
        <Pressable onPress={onCancel} style={({ pressed }) => [styles.sheet, styles.sheetButton, { marginTop: 8 }, pressed && { backgroundColor: colors.pressed }]}>
          <T variant="title3" color={colors.tint} style={weight('semibold')}>Cancel</T>
        </Pressable>
      </View>
    </Modal>
  );
}

// ───────── Formatting ─────────

/** "1234.5" → "1,234.50": grouping and at least two decimals; more only when they are not zero. Display only. */
export function formatAmount(v: string | null | undefined): string {
  if (v == null || v === '') return '—';
  const neg = v.startsWith('-');
  const [int, frac = ''] = v.replace('-', '').split('.');
  const trimmed = frac.replace(/0+$/, '');
  const decimals = trimmed.length > 2 ? trimmed : trimmed.padEnd(2, '0');
  return `${neg ? '−' : ''}${int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${decimals}`;
}
export const money = (amount: string, currency: string) => `${currency} ${formatAmount(amount)}`;
/** Exchange rates without trailing zeros. */
export const formatRate = (v: string) => (v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v);

export function relativeDay(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(today) - start(d)) / 86_400_000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}
export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
export const dateTime = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  largeHeader: { flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: 20, marginBottom: 20, gap: 12 },
  section: { marginHorizontal: 16, marginBottom: 28 },
  sectionHeader: { marginLeft: 16, marginBottom: 7 },
  sectionFooter: { marginHorizontal: 16, marginTop: 7 },
  sectionBody: { backgroundColor: colors.surface, borderRadius: radius.md, overflow: 'hidden' },
  hairline: { height: StyleSheet.hairlineWidth, backgroundColor: colors.separator },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingHorizontal: 16, paddingVertical: 11 },
  field: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 8 },
  // outlineStyle removes the browser focus ring in the web build (ignored on phones).
  input: { flex: 1, color: colors.label, paddingVertical: 4, outlineStyle: 'none' } as unknown as TextStyle,
  plainInput: { flex: 1, color: colors.label, height: 52, outlineStyle: 'none' } as unknown as TextStyle,
  button: { minHeight: 50, borderRadius: radius.md + 2, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  buttonCompact: { minHeight: 36, borderRadius: 999, paddingHorizontal: 14 },
  segmented: { flexDirection: 'row', backgroundColor: colors.fill, borderRadius: 9, padding: 2 },
  segment: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 6, borderRadius: 7 },
  segmentOn: { backgroundColor: colors.white, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 4, shadowOffset: { width: 0, height: 2 }, elevation: 2 },
  badge: { borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3, alignSelf: 'flex-start' },
  notice: { flexDirection: 'row', gap: 12, padding: 14, borderRadius: radius.md, alignItems: 'flex-start' },
  hero: { alignItems: 'center', paddingHorizontal: 24, paddingTop: 8, paddingBottom: 24, gap: 2 },
  scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheetWrap: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 8, width: '100%', maxWidth: 520, alignSelf: 'center' },
  sheet: { backgroundColor: 'rgba(250,250,252,0.98)', borderRadius: 14, overflow: 'hidden' },
  sheetButton: { height: 57, alignItems: 'center', justifyContent: 'center' },
});
