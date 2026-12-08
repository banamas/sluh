// Build-time defaults. Everything user-specific (server address, contact) is in Settings.
import { Platform } from 'react-native';

/** A web build may use a server path on its own origin ("/api") — one HTTPS address serves both the
 * app and the server (scripts/demo-gateway.mjs). Native builds always use a full URL. */
export function resolveApiUrl(raw: string): string {
  const url = raw.trim().replace(/\/$/, '');
  const loc = Platform.OS === 'web' ? (globalThis as any).location : null;
  if (loc?.origin && (url.startsWith('/') || url === 'same-origin')) return `${loc.origin}${url === 'same-origin' ? '' : url}`;
  return url;
}

const RAW_API_URL = (process.env.EXPO_PUBLIC_API_URL ?? 'http://192.168.1.100:8000').trim();
export const DEFAULT_API_URL = resolveApiUrl(RAW_API_URL);
/** The web app talks to the server on its own origin (the address changes with every HTTPS tunnel). */
export const API_ON_PAGE_ORIGIN = Platform.OS === 'web' && (RAW_API_URL.startsWith('/') || RAW_API_URL === 'same-origin');
export const MAP_TILE_URL = process.env.EXPO_PUBLIC_MAP_TILE_URL ?? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const MAP_ATTRIBUTION = '© OpenStreetMap contributors';
export const DEMO_EMAIL = 'user@demo.sluh.kz';
export const DEMO_PASSWORD = process.env.EXPO_PUBLIC_DEMO_PASSWORD ?? 'SluhDemo2026!';
export const SOS_HOLD_MS = 3000;
export const OBSTACLE_POLL_MS = 15_000;
export const LOCATION_SHARE_MS = 10_000;
// Live position for trusted contacts: every 10 s while navigating, every 60 s otherwise.
export const LOCATION_SHARE_NAV_MS = 10_000;
export const LOCATION_SHARE_IDLE_MS = 60_000;
export const GPS_LOST_AFTER_MS = 15_000;
export const BACKGROUND_LOCATION_TASK = 'sluh-background-location';
