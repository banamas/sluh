// Geodesy helpers (mirrors backend app/services/geo.py).
import type { LonLat } from '../types';

const R = 6371008.8;
const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

export function haversine(a: LonLat, b: LonLat): number {
  const p1 = toRad(a[1]);
  const p2 = toRad(b[1]);
  const dp = p2 - p1;
  const dl = toRad(b[0] - a[0]);
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function bearing(a: LonLat, b: LonLat): number {
  const p1 = toRad(a[1]);
  const p2 = toRad(b[1]);
  const dl = toRad(b[0] - a[0]);
  const x = Math.sin(dl) * Math.cos(p2);
  const y = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (toDeg(Math.atan2(x, y)) + 360) % 360;
}

/** Signed smallest difference b - a in degrees (-180, 180]; positive = clockwise (to the right). */
export function angleDiff(a: number, b: number): number {
  const d = ((b - a + 540) % 360) - 180;
  return d === -180 ? 180 : d;
}

/** Equirectangular projection around an origin, in metres. Accurate for city-scale areas. */
export class LocalProjection {
  private kx: number;
  private ky: number;
  constructor(public lon0: number, public lat0: number) {
    this.kx = (Math.cos(toRad(lat0)) * Math.PI * R) / 180;
    this.ky = (Math.PI * R) / 180;
  }
  toXY(p: LonLat): [number, number] {
    return [(p[0] - this.lon0) * this.kx, (p[1] - this.lat0) * this.ky];
  }
  toLonLat(x: number, y: number): LonLat {
    return [x / this.kx + this.lon0, y / this.ky + this.lat0];
  }
}

export function lineLength(coords: LonLat[]): number {
  let d = 0;
  for (let i = 0; i < coords.length - 1; i++) d += haversine(coords[i], coords[i + 1]);
  return d;
}

export function cumulative(coords: LonLat[]): number[] {
  const out = [0];
  for (let i = 0; i < coords.length - 1; i++) out.push(out[i] + haversine(coords[i], coords[i + 1]));
  return out;
}

export function pointAlong(coords: LonLat[], distance: number, cum?: number[]): LonLat {
  if (distance <= 0) return coords[0];
  const c = cum ?? cumulative(coords);
  for (let i = 0; i < coords.length - 1; i++) {
    if (c[i + 1] >= distance) {
      const seg = c[i + 1] - c[i];
      const t = seg > 0 ? (distance - c[i]) / seg : 0;
      return [coords[i][0] + (coords[i + 1][0] - coords[i][0]) * t, coords[i][1] + (coords[i + 1][1] - coords[i][1]) * t];
    }
  }
  return coords[coords.length - 1];
}

export interface Projection {
  along: number; // metres from the start of the line
  offset: number; // perpendicular distance in metres
  segmentIndex: number;
  point: LonLat;
}

/** Project a point onto a polyline. ``fromAlong`` restricts the search to segments ahead
 * (minus a small tolerance), which keeps progress monotonic on loops and U-turns. */
export function projectOnLine(coords: LonLat[], p: LonLat, cum?: number[], fromAlong = -Infinity, toAlong = Infinity): Projection {
  const proj = new LocalProjection(p[0], p[1]);
  const c = cum ?? cumulative(coords);
  let best: Projection = { along: 0, offset: Infinity, segmentIndex: 0, point: coords[0] };
  for (let i = 0; i < coords.length - 1; i++) {
    if (c[i + 1] < fromAlong || c[i] > toAlong) continue;
    const [ax, ay] = proj.toXY(coords[i]);
    const [bx, by] = proj.toXY(coords[i + 1]);
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const px = ax + dx * t;
    const py = ay + dy * t;
    const off = Math.hypot(px, py);
    if (off < best.offset) {
      const segLen = c[i + 1] - c[i];
      best = { along: c[i] + segLen * t, offset: off, segmentIndex: i, point: proj.toLonLat(px, py) };
    }
  }
  return best;
}

/** Distance (m) from a point to a polygon boundary, 0 if inside. Ray casting in a local frame. */
export function distanceToPolygon(p: LonLat, ring: LonLat[]): number {
  const proj = new LocalProjection(p[0], p[1]);
  const pts = ring.map((c) => proj.toXY(c));
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > 0 !== yj > 0 && 0 < ((xj - xi) * (0 - yi)) / (yj - yi || 1e-12) + xi) inside = !inside;
  }
  if (inside) return 0;
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) best = Math.min(best, segDist(pts[i], pts[i + 1]));
  return best;
}

export function segDist(a: [number, number], b: [number, number], p: [number, number] = [0, 0]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]);
}

export function centroid(coords: LonLat[]): LonLat {
  const n = coords.length;
  return [coords.reduce((s, c) => s + c[0], 0) / n, coords.reduce((s, c) => s + c[1], 0) / n];
}
