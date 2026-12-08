// Maneuvers and hazards along a plan (port of backend app/services/guidance.py).
import { angleDiff, bearing, cumulative, LocalProjection, pointAlong, segDist } from '../geo/geo';
import type { LonLat, Maneuver, ManeuverType, RouteHazard } from '../types';
import { type HazardInput, type PedestrianGraph, type Piece, type Plan, planCoords } from './graph';

const TURN_MIN = 30;
const TURN_STRONG = 55;
const LOOK = 9;

function turnType(delta: number): ManeuverType {
  const a = Math.abs(delta);
  const side = delta > 0 ? 'right' : 'left';
  if (a < TURN_MIN) return 'continue';
  if (a < 50) return `slight_${side}` as ManeuverType;
  if (a < 135) return `turn_${side}` as ManeuverType;
  return `sharp_${side}` as ManeuverType;
}

const isTurn = (t: string) => t.startsWith('turn') || t.startsWith('slight') || t.startsWith('sharp');

function streetAhead(pieces: Piece[], i: number): string | null {
  for (const p of pieces.slice(i, i + 6)) if (p.streetName) return p.streetName;
  return null;
}

function runLength(pieces: Piece[], i: number, prefix: string): number {
  let total = 0;
  for (const p of pieces.slice(i)) {
    if (!p.kind.startsWith(prefix)) break;
    total += p.length;
  }
  return total;
}

export function buildManeuvers(graph: PedestrianGraph, plan: Plan): Maneuver[] {
  const pieces = plan.pieces;
  if (!pieces.length) return [];
  const coords: LonLat[] = [pieces[0].start, ...pieces.map((p) => p.end)];
  const cum = [0];
  for (const p of pieces) cum.push(cum[cum.length - 1] + p.length);
  const total = cum[cum.length - 1];
  const out: Maneuver[] = [
    {
      type: 'depart',
      distance_along_m: 0,
      lon: coords[0][0],
      lat: coords[0][1],
      street: streetAhead(pieces, 0),
      bearing_after: Math.round(bearing(coords[0], pointAlong(coords, Math.min(LOOK, total), cum))),
    },
  ];
  const cands: Maneuver[] = [];
  for (let i = 1; i < coords.length - 1; i++) {
    const d = cum[i];
    const prev = pieces[i - 1];
    const next = pieces[i];
    const bIn = bearing(pointAlong(coords, Math.max(0, d - LOOK), cum), coords[i]);
    const bOut = bearing(coords[i], pointAlong(coords, Math.min(total, d + LOOK), cum));
    const delta = angleDiff(bIn, bOut);
    const node = prev.nodeAtEnd;
    const junction = !!node && node !== 'S' && node !== 'T' && graph.degree(node) >= 3;
    const base = { distance_along_m: d, lon: coords[i][0], lat: coords[i][1], bearing_after: Math.round(bOut), turn_angle: Math.round(delta) };
    if (next.kind === 'crosswalk' && prev.kind !== 'crosswalk') {
      cands.push({ ...base, type: 'cross_road', street: streetAhead(pieces, i), has_traffic_signals: next.hasTrafficSignals, length_m: Math.round(runLength(pieces, i, 'crosswalk')) });
      continue;
    }
    if (next.kind === 'stairs' && prev.kind !== 'stairs') {
      cands.push({ ...base, type: 'stairs', length_m: Math.round(runLength(pieces, i, 'stairs')) });
      continue;
    }
    if (next.kind.startsWith('road_') && !prev.kind.startsWith('road_')) {
      cands.push({ ...base, type: 'road_section', street: streetAhead(pieces, i), length_m: Math.round(runLength(pieces, i, 'road')) });
      continue;
    }
    if (Math.abs(delta) >= TURN_STRONG || (Math.abs(delta) >= TURN_MIN && junction)) {
      cands.push({ ...base, type: turnType(delta), street: streetAhead(pieces, i) });
    }
  }
  for (const m of cands) {
    if (total - m.distance_along_m < 8 && m.type !== 'cross_road' && m.type !== 'stairs') continue;
    const last = out[out.length - 1];
    if (isTurn(last.type) && isTurn(m.type) && m.distance_along_m - last.distance_along_m < 12) {
      if (Math.abs(m.turn_angle ?? 0) > Math.abs(last.turn_angle ?? 0)) out[out.length - 1] = m;
      continue;
    }
    out.push(m);
  }
  const end = coords[coords.length - 1];
  out.push({ type: 'arrive', distance_along_m: total, lon: end[0], lat: end[1] });
  return out.map((m) => ({ ...m, distance_along_m: Math.round(m.distance_along_m * 10) / 10 }));
}

/** Hazards within their warning radius of the route line, ordered by distance along it. */
export function routeHazards(coords: LonLat[], hazards: HazardInput[]): RouteHazard[] {
  if (coords.length < 2) return [];
  const proj = new LocalProjection(coords[0][0], coords[0][1]);
  const line = coords.map((c) => proj.toXY(c));
  const cum = cumulative(coords);
  const out: RouteHazard[] = [];
  for (const h of hazards) {
    if (h.source === 'safe_zone') continue;
    const pts = hazardPoints(h).map((c) => proj.toXY(c));
    let best = { d: Infinity, along: 0, pt: pts[0], seg: 0 };
    for (const p of pts) {
      for (let i = 0; i < line.length - 1; i++) {
        const [a, b] = [line[i], line[i + 1]];
        const d = segDist(a, b, p);
        if (d < best.d) {
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const len2 = dx * dx + dy * dy;
          const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
          best = { d, along: cum[i] + (cum[i + 1] - cum[i]) * t, pt: p, seg: i };
        }
      }
    }
    const isArea = h.geometry.type === 'Polygon' || h.geometry.type === 'MultiPolygon';
    const inside = isArea && insideAny(h, coords);
    const dist = inside ? 0 : best.d;
    if (dist > h.warningRadius) continue;
    const [a, b] = [line[best.seg], line[best.seg + 1]];
    const cross = (b[0] - a[0]) * (best.pt[1] - a[1]) - (b[1] - a[1]) * (best.pt[0] - a[0]);
    const side: RouteHazard['side'] = Math.abs(cross) < 1 || dist < 1.5 ? 'ahead' : cross > 0 ? 'left' : 'right';
    const [lon, lat] = proj.toLonLat(best.pt[0], best.pt[1]);
    out.push({
      key: h.key,
      source: h.source as RouteHazard['source'],
      type: h.type,
      severity: h.severity,
      distance_along_m: Math.round(best.along * 10) / 10,
      offset_m: Math.round(dist * 10) / 10,
      side,
      warning_radius_m: h.warningRadius,
      lon,
      lat,
      name: h.name,
      description: h.description,
      voice: h.voice as RouteHazard['voice'],
      avoided: dist > 3 && (h.severity === 'high' || h.severity === 'critical'),
      is_demo: h.isDemo,
    });
  }
  return out.sort((x, y) => x.distance_along_m - y.distance_along_m);
}

function hazardPoints(h: HazardInput): LonLat[] {
  const g = h.geometry;
  if (g.type === 'Point') return [g.coordinates];
  if (g.type === 'LineString') return densify(g.coordinates);
  if (g.type === 'Polygon') return densify(g.coordinates[0]);
  if (g.type === 'MultiPolygon') return g.coordinates.flatMap((p: LonLat[][]) => densify(p[0]));
  return [];
}

function densify(coords: LonLat[], step = 3): LonLat[] {
  const out: LonLat[] = [];
  const cum = cumulative(coords);
  const total = cum[cum.length - 1];
  for (let d = 0; d <= total; d += step) out.push(pointAlong(coords, d, cum));
  out.push(coords[coords.length - 1]);
  return out;
}

function insideAny(h: HazardInput, route: LonLat[]): boolean {
  const rings: LonLat[][] = h.geometry.type === 'Polygon' ? [h.geometry.coordinates[0]] : h.geometry.coordinates.map((p: LonLat[][]) => p[0]);
  return route.some((pt) => rings.some((r) => pointInRing(pt, r)));
}

function pointInRing(p: LonLat, ring: LonLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi || 1e-12) + xi) inside = !inside;
  }
  return inside;
}

export { planCoords };
