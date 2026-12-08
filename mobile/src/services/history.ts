// Local route history (always available offline); server history is shown when signed in.
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LonLat } from '../types';

export interface RouteRecord {
  id: string;
  serverId: number | null;
  startedAt: string;
  finishedAt: string | null;
  startLabel: string | null;
  start: LonLat;
  destination: { name: string; lon: number; lat: number; poiId: number | null; entranceType: string | null };
  distanceM: number;
  durationS: number | null;
  deviations: number;
  warnings: number;
  reroutes: number;
  status: 'active' | 'completed' | 'cancelled';
  isDemo: boolean;
}

const KEY = 'sluh-route-history';
const MAX = 100;

export const history = {
  async list(): Promise<RouteRecord[]> {
    try {
      return JSON.parse((await AsyncStorage.getItem(KEY)) ?? '[]') as RouteRecord[];
    } catch {
      return [];
    }
  },

  async upsert(rec: RouteRecord) {
    const all = await history.list();
    const i = all.findIndex((r) => r.id === rec.id);
    if (i >= 0) all[i] = rec;
    else all.unshift(rec);
    await AsyncStorage.setItem(KEY, JSON.stringify(all.slice(0, MAX)));
  },

  async last(): Promise<RouteRecord | null> {
    return (await history.list())[0] ?? null;
  },
};
