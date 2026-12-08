// Voice/SOS/navigation widgets.
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Pressable, StyleSheet, View } from 'react-native';
import { SOS_HOLD_MS } from '../config';
import { distanceText, fmt, hazardName, S } from '../i18n';
import { maneuverNow } from '../navigation/phrases';
import { vibrate } from '../services/haptics';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import type { Maneuver, RouteHazard } from '../types';
import { AppText, Icon, type IconName } from './components';
import { useTheme } from './theme';

export function MicButton({ onPress, testID, label, hint }: { onPress: () => void; testID?: string; label?: string; hint?: string }) {
  const t = useTheme();
  const listening = useApp((s) => s.listening);
  const lang = useSettings((s) => s.lang);
  const still = useReducedMotion();
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!listening || still) {
      pulse.stopAnimation();
      pulse.setValue(0);
      return;
    }
    const loop = Animated.loop(Animated.timing(pulse, { toValue: 1, duration: 1100, easing: Easing.out(Easing.ease), useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [listening, pulse, still]);
  const s = S(lang);
  const size = 176;
  const title = label ?? s.micButton;
  return (
    <View style={{ alignItems: 'center', gap: 12 }}>
      <View style={{ width: size + 40, height: size + 40, alignItems: 'center', justifyContent: 'center' }}>
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            { borderRadius: 999, borderWidth: 6, borderColor: t.c.accent, opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.8, 0] }), transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1.1] }) }] },
          ]}
        />
        <Pressable
          testID={testID}
          accessibilityRole="button"
          accessibilityLabel={listening ? s.listening : title}
          accessibilityHint={hint ?? s.micHint}
          accessibilityState={{ busy: listening }}
          onPress={onPress}
          style={({ pressed }) => [styles.mic, { width: size, height: size, backgroundColor: t.c.accent, borderColor: t.hc ? t.c.text : t.c.accent, borderWidth: t.hc ? 4 : 0, opacity: pressed ? 0.85 : 1 }]}
        >
          <Icon name={listening ? 'waveform' : 'microphone'} size={84} color={t.c.onAccent} />
        </Pressable>
      </View>
      <AppText variant="heading" bold style={{ textAlign: 'center' }} importantForAccessibility="no">
        {listening ? s.listening : title}
      </AppText>
    </View>
  );
}

/** Hold for 3 s (protection against accidental presses). With TalkBack/VoiceOver a double tap
 * starts a 3 s countdown that a second double tap cancels. */
export function SosButton({ onTrigger, testID, title }: { onTrigger: () => void; testID?: string; title?: string }) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const s = S(lang);
  const progress = useRef(new Animated.Value(0)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  // "Вызвать помощь" gets " · SOS" so the word is always there; a title that already says SOS does not.
  const hasSos = !!title && /sos/i.test(title);
  const label = title ? (hasSos ? title : `${title}. SOS`) : 'SOS';
  const visible = title ? (hasSos ? title : `${title} · SOS`) : 'SOS';
  const tickTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const cancelHold = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    progress.stopAnimation();
    Animated.timing(progress, { toValue: 0, duration: 150, useNativeDriver: false }).start();
  };

  const fire = () => {
    cancelHold();
    stopCountdown();
    onTrigger();
  };

  const stopCountdown = () => {
    if (tickTimer.current) clearInterval(tickTimer.current);
    tickTimer.current = null;
    setCountdown(null);
  };

  const startCountdown = () => {
    let n = 3;
    setCountdown(n);
    AccessibilityInfo.announceForAccessibility(fmt(s.ui.sosCountdown, { n }));
    vibrate('warning');
    tickTimer.current = setInterval(() => {
      n -= 1;
      if (n <= 0) fire();
      else {
        setCountdown(n);
        vibrate('tick');
        AccessibilityInfo.announceForAccessibility(String(n));
      }
    }, 1000);
  };

  useEffect(() => () => {
    cancelHold();
    stopCountdown();
  }, []);

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={countdown != null ? fmt(s.ui.sosCountdown, { n: countdown }) : label}
      accessibilityHint={s.sosHint}
      onPressIn={() => {
        if (countdown != null) return;
        vibrate('tick');
        Animated.timing(progress, { toValue: 1, duration: SOS_HOLD_MS, easing: Easing.linear, useNativeDriver: false }).start();
        timer.current = setTimeout(fire, SOS_HOLD_MS);
      }}
      onPressOut={cancelHold}
      onPress={async () => {
        if (countdown != null) {
          stopCountdown();
          AccessibilityInfo.announceForAccessibility(s.cancelled);
          return;
        }
        if (await AccessibilityInfo.isScreenReaderEnabled()) startCountdown();
      }}
      style={[styles.sos, { backgroundColor: t.c.sos, borderColor: t.hc ? t.c.text : t.c.sos, borderWidth: t.hc ? 3 : 0 }]}
    >
      <Animated.View pointerEvents="none" style={[styles.sosFill, { width: progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }]} />
      <Icon name="alarm-light" size={34} color={t.c.onSos} />
      <View style={{ flexShrink: 1 }}>
        <AppText variant="title" bold color={t.c.onSos}>
          {countdown != null ? `SOS · ${countdown}` : visible}
        </AppText>
        <AppText variant="small" color={t.c.onSos}>
          {s.sosHint}
        </AppText>
      </View>
    </Pressable>
  );
}

/** Decorative motion is off when the user or the system asks for reduced motion. */
export function useReducedMotion(): boolean {
  const mine = useSettings((s) => s.reduceMotion);
  const system = useApp((s) => s.systemReduceMotion);
  return mine || system;
}

const MANEUVER_ICON: Record<string, IconName> = {
  depart: 'walk',
  continue: 'arrow-up-bold',
  slight_left: 'arrow-top-left-bold-outline',
  slight_right: 'arrow-top-right-bold-outline',
  turn_left: 'arrow-left-top-bold',
  turn_right: 'arrow-right-top-bold',
  sharp_left: 'arrow-u-left-top-bold',
  sharp_right: 'arrow-u-right-top-bold',
  cross_road: 'walk',
  stairs: 'stairs',
  road_section: 'road-variant',
  arrive: 'door-open',
};

export function InstructionCard({ maneuver, distance, instruction }: { maneuver: Maneuver | null; distance: number | null; instruction: string }) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const text = maneuver ? maneuverNow(maneuver, lang) : instruction;
  const dist = distance != null ? distanceText(distance, lang) : '';
  return (
    <View
      accessible
      accessibilityLabel={`${dist ? `${dist}. ` : ''}${text}`}
      style={[styles.instruction, { backgroundColor: t.c.surface, borderColor: t.c.accent, borderWidth: t.hc ? 4 : 2, borderRadius: t.radius }]}
    >
      <View style={[styles.maneuverIcon, { backgroundColor: t.c.accent }]}>
        <Icon name={MANEUVER_ICON[maneuver?.type ?? 'continue'] ?? 'arrow-up-bold'} size={64} color={t.c.onAccent} />
      </View>
      <View style={{ flex: 1, gap: 4 }}>
        {dist ? (
          <AppText variant="display" bold>
            {dist}
          </AppText>
        ) : null}
        <AppText variant="heading" bold>
          {text}
        </AppText>
      </View>
    </View>
  );
}

export function HazardBanner({ hazard }: { hazard: (RouteHazard & { distance: number }) | null }) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  if (!hazard) return null;
  const s = S(lang);
  const high = hazard.severity === 'high' || hazard.severity === 'critical';
  const label = `${hazardName(hazard.type, lang)} · ${distanceText(Math.max(1, hazard.distance), lang)}${hazard.side !== 'ahead' ? `, ${s.hazardSide[hazard.side]}` : ''}`;
  return (
    <View accessible accessibilityRole="alert" accessibilityLabel={label} style={[styles.hazard, { borderColor: high ? t.c.danger : t.c.warning, borderWidth: 3, borderRadius: t.radius, backgroundColor: t.c.surface }]}>
      <Icon name={high ? 'alert-octagon' : 'alert'} size={36} color={high ? t.c.danger : t.c.warning} />
      <View style={{ flex: 1 }}>
        <AppText variant="heading" bold>
          {label}
        </AppText>
        {hazard.is_demo ? (
          <AppText variant="small" color={t.c.demo}>
            {s.demoData}
          </AppText>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  mic: { borderRadius: 999, alignItems: 'center', justifyContent: 'center', elevation: 6 },
  sos: { minHeight: 88, borderRadius: 22, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 12, overflow: 'hidden' },
  sosFill: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: 'rgba(255,255,255,0.28)' },
  instruction: { flexDirection: 'row', gap: 14, padding: 16, alignItems: 'center' },
  maneuverIcon: { width: 96, height: 96, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  hazard: { flexDirection: 'row', gap: 12, padding: 14, alignItems: 'center' },
});
