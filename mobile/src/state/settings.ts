import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { DEFAULT_API_URL } from '../config';
import type { WarningFrequency } from '../navigation/engine';
import type { Lang } from '../types';

export interface Settings {
  lang: Lang;
  speechRate: number;
  volume: number;
  warningFrequency: WarningFrequency;
  hapticsEnabled: boolean;
  hapticIntensity: 'low' | 'normal' | 'high';
  highContrast: boolean;
  textScale: number;
  autoListen: boolean;
  backgroundNavigation: boolean;
  trustedName: string;
  trustedPhone: string;
  serverUrl: string;
  demoMode: boolean;
  onboarded: boolean;
  beaconScanning: boolean;
  /** Only the essential voice actions on the main screen (no map, no secondary tiles). */
  minimalMode: boolean;
  /** Switch off decorative animations (also follows the system "reduce motion" setting). */
  reduceMotion: boolean;
  /** Local mirror of the account switch: when off, the phone does not even send its position. */
  locationSharing: boolean;
  routeNotifications: boolean;
  /** With TalkBack/VoiceOver on: SLUH's own voice (default, works with the phone in a pocket) or the
   * screen reader's voice (SLUH hands the text to TalkBack/VoiceOver). Never both at once. */
  speechOutput: 'app' | 'screenReader';
}

interface SettingsStore extends Settings {
  set: (patch: Partial<Settings>) => void;
}

export const DEFAULT_SETTINGS: Settings = {
  lang: 'ru',
  speechRate: 0.95,
  volume: 1,
  warningFrequency: 'normal',
  hapticsEnabled: true,
  hapticIntensity: 'normal',
  highContrast: false,
  textScale: 1,
  autoListen: true,
  backgroundNavigation: false,
  trustedName: '',
  trustedPhone: '',
  serverUrl: DEFAULT_API_URL,
  demoMode: false,
  onboarded: false,
  beaconScanning: true,
  minimalMode: false,
  reduceMotion: false,
  locationSharing: true,
  routeNotifications: true,
  speechOutput: 'app',
};

export const useSettings = create<SettingsStore>()(
  persist(
    (set) => ({
      ...DEFAULT_SETTINGS,
      set: (patch) => set(patch),
    }),
    {
      name: 'sluh-settings',
      storage: createJSONStorage(() => AsyncStorage),
      version: 3,
      // v1 -> v2 -> v3: new accessibility and privacy switches get their defaults.
      migrate: (persisted) => ({ ...DEFAULT_SETTINGS, ...(persisted as Partial<Settings>) }),
    },
  ),
);

export const settings = () => useSettings.getState();
