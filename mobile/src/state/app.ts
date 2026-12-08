import { create } from 'zustand';
import type { BeaconEvent } from '../beacons/ibeacon';
import type { EngineState } from '../navigation/engine';
import type { DialogState } from '../assistant/assistant';
import type { Fix, RoutePlan } from '../types';

export type GpsStatus = 'starting' | 'ok' | 'low' | 'lost' | 'off' | 'denied' | 'demo';

export interface AuthUser {
  id: number;
  email: string;
  full_name: string;
  role: 'USER' | 'CAREGIVER' | 'ADMIN';
  phone?: string | null;
  is_demo?: boolean;
  location_sharing?: boolean;
  route_notifications?: boolean;
}

interface AppState {
  token: string | null;
  user: AuthUser | null;
  gps: GpsStatus;
  fix: Fix | null;
  compass: number | null;
  online: boolean;
  serverReachable: boolean | null;
  regionLabel: string | null;
  regionSource: 'asset' | 'cache' | 'server' | null;
  listening: boolean;
  partialTranscript: string;
  message: string;
  nav: { active: boolean; route: RoutePlan | null; state: EngineState | null; demo: boolean; offline: boolean };
  lastBeacon: (BeaconEvent & { at: number }) | null;
  bleStatus: 'off' | 'scanning' | 'unavailable' | 'denied';
  sttAvailable: boolean;
  dialog: DialogState;
  pendingRoute: RoutePlan | null;
  /** Several places matched the spoken destination: the user picks one by number or name. */
  choices: DestinationChoice[];
  dataRev: number;
  screenReader: boolean;
  systemReduceMotion: boolean;
  /** Push registration state, shown in settings (never pretends to work when it does not). */
  push: { status: 'unknown' | 'registered' | 'denied' | 'unavailable' | 'no_project' | 'error'; detail?: string };
  /** Trusted contacts who will be told about a route start (names), from /trusted/contacts. */
  routeWatchers: string[];
  /** Confirmed helpers who receive SOS from SLUH (null: not loaded yet / signed out). */
  sosContacts: { name: string; phone: string | null }[] | null;
  set: (patch: Partial<AppState>) => void;
}

export interface DestinationChoice {
  poiId: number;
  name: string;
  address: string | null;
  category: string;
  distance: number | null;
}

export const useApp = create<AppState>()((set) => ({
  token: null,
  user: null,
  gps: 'starting',
  fix: null,
  compass: null,
  online: true,
  serverReachable: null,
  regionLabel: null,
  regionSource: null,
  listening: false,
  partialTranscript: '',
  message: '',
  nav: { active: false, route: null, state: null, demo: false, offline: false },
  lastBeacon: null,
  bleStatus: 'off',
  sttAvailable: false,
  dialog: 'idle',
  pendingRoute: null,
  choices: [],
  dataRev: 0,
  screenReader: false,
  systemReduceMotion: false,
  push: { status: 'unknown' },
  routeWatchers: [],
  sosContacts: null,
  set: (patch) => set(patch),
}));

export const app = () => useApp.getState();
