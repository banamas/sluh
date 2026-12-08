// Offline-first region data: bundled pilot package -> cached newer copy -> server sync.
import { File, Paths } from 'expo-file-system';
import bundledJson from '../../assets/data/region-bundle.json';
import { RegionData } from '../routing/regionData';
import { app } from '../state/app';
import { settings } from '../state/settings';
import type { RegionBundle } from '../types';
import { api } from './api';

const CACHE_NAME = 'region-bundle.json';
const META_NAME = 'region-bundle.meta.json';

let current: RegionData | null = null;
const listeners = new Set<(r: RegionData) => void>();

function cacheFile(name: string): File | null {
  try {
    return new File(Paths.document, name);
  } catch {
    return null;
  }
}

function publish(r: RegionData, source: 'asset' | 'cache' | 'server') {
  current = r;
  app().set({ regionLabel: r.region.name, regionSource: source, dataRev: app().dataRev + 1 });
  for (const l of listeners) l(r);
}

export const regionStore = {
  get(): RegionData | null {
    return current;
  },

  /** Signal that the current region data changed in place (e.g. an obstacle was activated). */
  touch() {
    app().set({ dataRev: app().dataRev + 1 });
  },

  onChange(cb: (r: RegionData) => void) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },

  async load(): Promise<RegionData> {
    const bundled = bundledJson as unknown as RegionBundle;
    publish(new RegionData(JSON.parse(JSON.stringify(bundled)) as RegionBundle), 'asset');
    try {
      const f = cacheFile(CACHE_NAME);
      const meta = cacheFile(META_NAME);
      if (f?.exists && meta?.exists) {
        const m = JSON.parse(await meta.text()) as { serverUrl: string };
        if (m.serverUrl === settings().serverUrl) {
          const cached = JSON.parse(await f.text()) as RegionBundle;
          publish(new RegionData(cached), 'cache');
        }
      }
    } catch {
      // a corrupt cache is ignored; bundled data stays in use
    }
    return current!;
  },

  /** Pull a fresh bundle when the server has a different data version. Silent on failure. */
  async sync(): Promise<boolean> {
    if (!app().online) return false;
    try {
      const v = await api.bundleVersion();
      const source = app().regionSource;
      if (current && source !== 'asset' && current.region.data_version === v.data_version && current.region.slug === v.region) return false;
      const fresh = await api.bundle();
      publish(new RegionData(fresh), 'server');
      cacheFile(CACHE_NAME)?.write(JSON.stringify(fresh));
      cacheFile(META_NAME)?.write(JSON.stringify({ serverUrl: settings().serverUrl, at: new Date().toISOString() }));
      return true;
    } catch {
      return false;
    }
  },
};
