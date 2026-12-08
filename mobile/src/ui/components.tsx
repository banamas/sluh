// Reusable accessible building blocks. Every interactive element has a role, a label and a hint,
// a minimum 56–72 dp touch target and visible focus/press feedback.
// Import the single icon set so only its font is bundled (keeps the APK small).
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useNavigation } from '@react-navigation/native';
import type { ReactNode } from 'react';
import { Pressable, type PressableProps, ScrollView, StyleSheet, Text, type TextProps, View, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { S } from '../i18n';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import { type TypeVariant, useTheme } from './theme';

export type IconName = React.ComponentProps<typeof MaterialCommunityIcons>['name'];

export function AppText({ variant = 'body', color, bold, style, ...rest }: TextProps & { variant?: TypeVariant; color?: string; bold?: boolean }) {
  const t = useTheme();
  return (
    <Text
      maxFontSizeMultiplier={2.2}
      style={[{ color: color ?? t.c.text, fontSize: t.size(variant), lineHeight: Math.round(t.size(variant) * 1.3), fontWeight: bold || variant === 'display' || variant === 'title' ? '700' : '400' }, style]}
      {...rest}
    />
  );
}

export function Icon({ name, size = 28, color }: { name: IconName; size?: number; color?: string }) {
  const t = useTheme();
  return <MaterialCommunityIcons name={name} size={Math.round(size * Math.min(t.scale, 1.5))} color={color ?? t.c.text} accessibilityElementsHidden importantForAccessibility="no" />;
}

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';

export function BigButton({
  label,
  hint,
  icon,
  onPress,
  variant = 'secondary',
  disabled,
  style,
  testID,
  compact,
  ...rest
}: { label: string; hint?: string; icon?: IconName; variant?: Variant; style?: ViewStyle; compact?: boolean } & Omit<PressableProps, 'style' | 'children'>) {
  const t = useTheme();
  const bg = { primary: t.c.accent, secondary: t.c.surfaceAlt, danger: t.c.sos, ghost: 'transparent' }[variant];
  const fg = { primary: t.c.onAccent, secondary: t.c.text, danger: t.c.onSos, ghost: t.c.text }[variant];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        { minHeight: compact ? 56 : 72, backgroundColor: bg, borderRadius: t.radius, borderWidth: variant === 'ghost' || t.hc ? Math.max(t.borderWidth, 2) : t.borderWidth, borderColor: variant === 'primary' ? t.c.accent : t.c.border, opacity: disabled ? 0.5 : pressed ? 0.75 : 1 },
        style,
      ]}
      {...rest}
    >
      {icon ? <Icon name={icon} color={fg} size={compact ? 26 : 32} /> : null}
      <AppText variant={compact ? 'body' : 'heading'} color={fg} bold style={{ flexShrink: 1, textAlign: 'center' }}>
        {label}
      </AppText>
    </Pressable>
  );
}

export function Tile({ label, icon, onPress, hint, testID }: { label: string; icon: IconName; onPress: () => void; hint?: string; testID?: string }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [styles.tile, { backgroundColor: t.c.surface, borderColor: t.c.border, borderWidth: Math.max(t.borderWidth, 1), borderRadius: t.radius, opacity: pressed ? 0.75 : 1 }]}
    >
      <Icon name={icon} size={36} color={t.c.accent} />
      <AppText variant="heading" bold style={{ textAlign: 'center' }}>
        {label}
      </AppText>
    </Pressable>
  );
}

// Cards with spoken content are deliberately NOT live regions: SLUH already says the text (own voice or
// via the screen reader), and a live region would make TalkBack read it a second time.
export function Card({ children, style, accessibilityLabel }: { children: ReactNode; style?: ViewStyle; accessibilityLabel?: string }) {
  const t = useTheme();
  return (
    <View
      accessible={!!accessibilityLabel}
      accessibilityLabel={accessibilityLabel}
      style={[{ backgroundColor: t.c.surface, borderColor: t.c.border, borderWidth: t.borderWidth, borderRadius: t.radius, padding: 16, gap: 8 }, style]}
    >
      {children}
    </View>
  );
}

export function DemoBanner() {
  const demo = useSettings((s) => s.demoMode);
  const lang = useSettings((s) => s.lang);
  const t = useTheme();
  if (!demo) return null;
  return (
    <View accessible accessibilityRole="text" accessibilityLabel={`DEMO MODE. ${S(lang).demoData}`} style={[styles.demo, { backgroundColor: t.c.demo }]}>
      <Icon name="test-tube" size={20} color={t.c.onDemo} />
      <AppText variant="small" bold color={t.c.onDemo}>
        DEMO MODE · {S(lang).demoData}
      </AppText>
    </View>
  );
}

export function Screen({ title, children, scroll = true, back = true, right }: { title?: string; children: ReactNode; scroll?: boolean; back?: boolean; right?: ReactNode }) {
  const t = useTheme();
  const nav = useNavigation();
  const lang = useSettings((s) => s.lang);
  const body = <View style={{ gap: t.gap, padding: 16, paddingBottom: 32 }}>{children}</View>;
  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: t.c.bg }}
      edges={['top', 'bottom']}
      // VoiceOver "scrub" (two-finger Z): back, like the system back button.
      onAccessibilityEscape={() => (nav.canGoBack() ? nav.goBack() : undefined)}
    >
      <DemoBanner />
      {title ? (
        <View style={[styles.header, { borderBottomColor: t.c.border, borderBottomWidth: t.borderWidth }]}>
          {back && nav.canGoBack() ? (
            <Pressable accessibilityRole="button" accessibilityLabel={S(lang).ui.back} onPress={() => nav.goBack()} style={styles.headerBtn} hitSlop={12}>
              <Icon name="arrow-left" size={30} />
            </Pressable>
          ) : null}
          <AppText variant="title" accessibilityRole="header" style={{ flex: 1 }} numberOfLines={2}>
            {title}
          </AppText>
          {right}
        </View>
      ) : null}
      {scroll ? (
        <ScrollView contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">
          {body}
        </ScrollView>
      ) : (
        <View style={{ flex: 1 }}>{body}</View>
      )}
    </SafeAreaView>
  );
}

export function StatusPills() {
  const t = useTheme();
  const gps = useApp((s) => s.gps);
  const fix = useApp((s) => s.fix);
  const online = useApp((s) => s.online);
  const lang = useSettings((s) => s.lang);
  const s = S(lang);
  const gpsInfo: Record<string, [IconName, string, string]> = {
    ok: ['crosshairs-gps', s.gpsActive, t.c.safe],
    low: ['crosshairs-question', s.gpsLow, t.c.warning],
    lost: ['crosshairs-off', s.gpsOff, t.c.danger],
    off: ['crosshairs-off', s.gpsOff, t.c.danger],
    denied: ['crosshairs-off', s.gpsOff, t.c.danger],
    starting: ['crosshairs', s.ui.loading, t.c.textMuted],
    demo: ['test-tube', s.gpsDemo, t.c.demo],
  };
  const [icon, label, color] = gpsInfo[gps] ?? gpsInfo.starting;
  const acc = fix && (gps === 'ok' || gps === 'low') ? `, ${s.accuracy.replace('{n}', String(Math.round(fix.accuracy)))}` : '';
  return (
    <View style={styles.pills} accessible accessibilityLabel={`${label}${acc}. ${online ? s.online : s.offline}`}>
      <View style={[styles.pill, { borderColor: color, borderWidth: 2 }]}>
        <Icon name={icon} size={20} color={color} />
        <AppText variant="small" bold>
          {label}
          {acc}
        </AppText>
      </View>
      <View style={[styles.pill, { borderColor: online ? t.c.safe : t.c.warning, borderWidth: 2 }]}>
        <Icon name={online ? 'wifi' : 'wifi-off'} size={20} color={online ? t.c.safe : t.c.warning} />
        <AppText variant="small" bold>
          {online ? s.online : s.offline}
        </AppText>
      </View>
    </View>
  );
}

export function Disclaimer() {
  const lang = useSettings((s) => s.lang);
  const t = useTheme();
  return (
    <View accessible accessibilityRole="text" style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
      <Icon name="information-outline" size={20} color={t.c.textMuted} />
      <AppText variant="small" color={t.c.textMuted} style={{ flex: 1 }}>
        {S(lang).disclaimer}
      </AppText>
    </View>
  );
}

export function Row({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[{ flexDirection: 'row', gap: 12, flexWrap: 'wrap' }, style]}>{children}</View>;
}

export function Choice<T extends string | number>({ label, options, value, onChange }: { label: string; options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  const t = useTheme();
  return (
    <View style={{ gap: 8 }} accessibilityRole="radiogroup" accessibilityLabel={label}>
      <AppText variant="body" bold>
        {label}
      </AppText>
      <Row>
        {options.map((o) => {
          const selected = o.value === value;
          return (
            <Pressable
              key={String(o.value)}
              accessibilityRole="radio"
              accessibilityState={{ selected, checked: selected }}
              accessibilityLabel={o.label}
              onPress={() => onChange(o.value)}
              style={[styles.chip, { borderColor: selected ? t.c.accent : t.c.border, backgroundColor: selected ? t.c.accent : t.c.surfaceAlt, borderWidth: selected ? 3 : Math.max(1, t.borderWidth) }]}
            >
              {selected ? <Icon name="check" size={20} color={t.c.onAccent} /> : null}
              <AppText variant="body" bold color={selected ? t.c.onAccent : t.c.text}>
                {o.label}
              </AppText>
            </Pressable>
          );
        })}
      </Row>
    </View>
  );
}

export function Toggle({ label, value, onChange, hint }: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={label}
      accessibilityHint={hint}
      onPress={() => onChange(!value)}
      style={[styles.toggle, { borderColor: value ? t.c.accent : t.c.border, borderWidth: Math.max(2, t.borderWidth), borderRadius: t.radius, backgroundColor: t.c.surface }]}
    >
      <AppText variant="body" style={{ flex: 1 }}>
        {label}
      </AppText>
      <View style={[styles.switchTrack, { backgroundColor: value ? t.c.accent : t.c.surfaceAlt, borderColor: t.c.border }]}>
        <AppText variant="small" bold color={value ? t.c.onAccent : t.c.text}>
          {value ? S(lang).ui.on : S(lang).ui.off}
        </AppText>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 18, paddingVertical: 12 },
  tile: { flexBasis: '47%', flexGrow: 1, minHeight: 120, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 14 },
  demo: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 6, paddingHorizontal: 12 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 10, minHeight: 64 },
  headerBtn: { width: 56, height: 56, alignItems: 'center', justifyContent: 'center' },
  pills: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, minHeight: 56, borderRadius: 14 },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, minHeight: 64 },
  switchTrack: { minWidth: 72, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 999, alignItems: 'center', borderWidth: 1 },
});
