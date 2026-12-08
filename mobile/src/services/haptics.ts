// Distinct, learnable vibration patterns (Android: custom waveforms; iOS: Taptic sequences).
import * as Haptics from 'expo-haptics';
import { Platform, Vibration } from 'react-native';
import { settings } from '../state/settings';
import type { HapticPattern } from '../types';

// [wait, vibrate, wait, vibrate, ...] in ms.
export const PATTERNS: Record<HapticPattern, number[]> = {
  notify: [0, 70], // one short pulse — information
  turn: [0, 90, 120, 90], // two pulses — turn
  warning: [0, 650], // one long — caution
  danger: [0, 110, 80, 110, 80, 110], // three quick — high risk
  arrival: [0, 220, 120, 220, 120, 600], // short-short-long — arrived
  proximity: [0, 40], // tick while approaching the door
  sos: [0, 400, 150, 400, 150, 400],
  tick: [0, 25],
};

const SCALE = { low: 0.6, normal: 1, high: 1.5 } as const;

export function scaledPattern(pattern: HapticPattern, intensity: keyof typeof SCALE): number[] {
  return PATTERNS[pattern].map((v, i) => (i % 2 === 1 ? Math.round(v * SCALE[intensity]) : v));
}

export function vibrate(pattern: HapticPattern) {
  const s = settings();
  if (!s.hapticsEnabled) return;
  if (Platform.OS === 'android') {
    Vibration.vibrate(scaledPattern(pattern, s.hapticIntensity));
    return;
  }
  const seq: Record<HapticPattern, (() => Promise<void>)[]> = {
    notify: [() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)],
    turn: [() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium), () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)],
    warning: [() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)],
    danger: [() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error), () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)],
    arrival: [() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)],
    proximity: [() => Haptics.selectionAsync()],
    sos: [() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)],
    tick: [() => Haptics.selectionAsync()],
  };
  seq[pattern].forEach((fn, i) => setTimeout(() => void fn(), i * 180));
}
