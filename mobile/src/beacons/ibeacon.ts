// iBeacon advertisement parsing, distance estimation and smoothing. Pure logic, unit-tested.
import type { BeaconProps, Feature } from '../types';

export interface IBeaconFrame {
  uuid: string;
  major: number;
  minor: number;
  txPower: number;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function base64ToBytes(b64: string): number[] {
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of clean) {
    buffer = (buffer << 6) | B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return out;
}

const hex = (b: number) => b.toString(16).padStart(2, '0');

/** Manufacturer data as delivered by Android (company id little-endian first):
 * 4C 00 | 02 15 | UUID(16) | major(2) | minor(2) | txPower(1, signed) */
export function parseIBeacon(manufacturerDataB64: string | null | undefined): IBeaconFrame | null {
  if (!manufacturerDataB64) return null;
  const b = base64ToBytes(manufacturerDataB64);
  let i = 0;
  if (b[0] === 0x4c && b[1] === 0x00) i = 2;
  if (b[i] !== 0x02 || b[i + 1] !== 0x15 || b.length < i + 23) return null;
  const u = b.slice(i + 2, i + 18).map(hex).join('');
  const uuid = `${u.slice(0, 8)}-${u.slice(8, 12)}-${u.slice(12, 16)}-${u.slice(16, 20)}-${u.slice(20)}`.toUpperCase();
  const major = (b[i + 18] << 8) | b[i + 19];
  const minor = (b[i + 20] << 8) | b[i + 21];
  const tx = b[i + 22];
  return { uuid, major, minor, txPower: tx > 127 ? tx - 256 : tx };
}

/** Log-distance path loss model; n≈2.5 outdoors near buildings. Rough by nature. */
export function estimateDistance(rssi: number, txPower: number, n = 2.5): number {
  return Math.pow(10, (txPower - rssi) / (10 * n));
}

export type Proximity = 'immediate' | 'near' | 'far';

export function proximityOf(distance: number): Proximity {
  if (distance < 1.5) return 'immediate';
  if (distance < 5) return 'near';
  return 'far';
}

export interface BeaconEvent {
  beacon: Feature<BeaconProps>;
  distance: number;
  proximity: Proximity;
  source: 'ble' | 'demo';
}

/** Keeps a smoothed distance per beacon and reports when a beacon gets closer to a new
 * proximity band (far -> near -> immediate). Re-announces only after a cooldown. */
export class BeaconTracker {
  private smooth = new Map<string, number>();
  private lastBand = new Map<string, Proximity>();
  private lastAnnounced = new Map<string, number>();
  private registry = new Map<string, Feature<BeaconProps>>();

  constructor(beacons: Feature<BeaconProps>[], private cooldownMs = 30_000, private now: () => number = () => Date.now()) {
    this.setRegistry(beacons);
  }

  setRegistry(beacons: Feature<BeaconProps>[]) {
    this.registry.clear();
    for (const b of beacons) {
      const p = b.properties;
      // Planned sites and records without radio identifiers can never be heard.
      if (!p.uuid || p.major == null || p.minor == null || p.installation_status === 'planned' || p.installation_status === 'inactive') continue;
      this.registry.set(keyOf(p.uuid, p.major, p.minor), b);
    }
  }

  sighting(frame: IBeaconFrame, rssi: number, source: 'ble' | 'demo' = 'ble', distanceOverride?: number): BeaconEvent | null {
    const k = keyOf(frame.uuid, frame.major, frame.minor);
    const beacon = this.registry.get(k);
    if (!beacon) return null;
    // Virtual demo beacons only fire from the Demo Mode simulator; a real radio scan may only match
    // a physically installed (or verified) beacon.
    if (source === 'ble' && (beacon.properties.is_demo || !isPhysical(beacon.properties))) return null;
    const raw = distanceOverride ?? estimateDistance(rssi, beacon.properties.tx_power ?? frame.txPower);
    const prev = this.smooth.get(k);
    const d = prev == null || distanceOverride != null ? raw : prev * 0.6 + raw * 0.4;
    this.smooth.set(k, d);
    const band = proximityOf(d);
    const before = this.lastBand.get(k);
    this.lastBand.set(k, band);
    const rank = { far: 0, near: 1, immediate: 2 } as const;
    const closer = before == null || rank[band] > rank[before];
    const cooled = this.now() - (this.lastAnnounced.get(k) ?? -Infinity) > this.cooldownMs;
    if (band === 'far' || !(closer || cooled)) return null;
    this.lastAnnounced.set(k, this.now());
    return { beacon, distance: d, proximity: band, source };
  }
}

export function isPhysical(p: BeaconProps): boolean {
  // Bundles exported before the registry had statuses carry no installation_status: then a
  // non-demo beacon is treated as installed (the previous behaviour).
  return p.installation_status ? p.installation_status === 'installed' || p.installation_status === 'verified' : !p.is_demo;
}

export function keyOf(uuid: string, major: number, minor: number): string {
  return `${uuid.toUpperCase()}:${major}:${minor}`;
}
