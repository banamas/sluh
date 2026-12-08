// On-device safety router (port of backend app/services/routing.py) so navigation keeps working
// without internet. Node identity = coordinates rounded to 1e-7°, exactly like the server.
import { haversine, LocalProjection, segDist } from '../geo/geo';
import type { Geometry, LonLat, RiskLevel } from '../types';
import * as sm from './safetyModel';

export interface SegmentInput {
  id: number;
  kind: string;
  coords: LonLat[];
  streetName?: string | null;
  hasTrafficSignals?: boolean;
  crossingType?: string | null;
}

export interface HazardInput {
  key: string;
  source: 'obstacle' | 'danger_zone' | 'safe_zone';
  type: string;
  severity: RiskLevel;
  geometry: Geometry;
  warningRadius: number;
  blocks: boolean;
  name?: string | null;
  description?: string | null;
  voice?: Record<string, string | null | undefined>;
  isDemo?: boolean;
}

interface Edge {
  idx: number;
  u: string;
  v: string;
  a: LonLat;
  b: LonLat;
  length: number;
  seg: SegmentInput;
  segLength: number;
}

export interface Piece {
  edgeIdx: number | null;
  start: LonLat;
  end: LonLat;
  length: number;
  kind: string;
  streetName: string | null;
  segmentId: number | null;
  hasTrafficSignals: boolean;
  crossingType: string | null;
  nodeAtEnd: string | null;
}

export interface Plan {
  pieces: Piece[];
  length: number;
  cost: number;
  risk: number;
  startSnap: number;
  endSnap: number;
}

export class RoutingError extends Error {
  constructor(public code: 'no_route' | 'out_of_coverage' | 'no_network', message: string) {
    super(message);
  }
}

export function planCoords(plan: Plan): LonLat[] {
  if (!plan.pieces.length) return [];
  const pts: LonLat[] = [plan.pieces[0].start];
  for (const p of plan.pieces) {
    const last = pts[pts.length - 1];
    if (p.end[0] !== last[0] || p.end[1] !== last[1]) pts.push(p.end);
  }
  return pts;
}

const key = (c: LonLat) => `${c[0].toFixed(7)},${c[1].toFixed(7)}`;

class MinHeap {
  private a: [number, number, string][] = [];
  push(item: [number, number, string]) {
    const a = this.a;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (cmp(a[p], a[i]) <= 0) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop(): [number, number, string] | undefined {
    const a = this.a;
    if (!a.length) return undefined;
    const top = a[0];
    const last = a.pop()!;
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && cmp(a[l], a[m]) < 0) m = l;
        if (r < a.length && cmp(a[r], a[m]) < 0) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
  get size() {
    return this.a.length;
  }
}
const cmp = (x: [number, number, string], y: [number, number, string]) => x[0] - y[0] || x[1] - y[1];

export interface EdgeWeights {
  cost: Float64Array;
  blocked: Set<number>;
}

export class PedestrianGraph {
  readonly proj: LocalProjection;
  readonly nodes = new Map<string, LonLat>();
  readonly edges: Edge[] = [];
  readonly adj = new Map<string, number[]>();
  private xy: [number, number][][] = [];
  private grid = new Map<string, number[]>();
  private readonly cell = 25;
  private component = new Map<string, number>();
  private mainComponent = 0;

  constructor(segments: SegmentInput[], center: LonLat) {
    this.proj = new LocalProjection(center[0], center[1]);
    for (const seg of segments) {
      if (seg.coords.length < 2) continue;
      let segLen = 0;
      for (let i = 0; i < seg.coords.length - 1; i++) segLen += haversine(seg.coords[i], seg.coords[i + 1]);
      for (let i = 0; i < seg.coords.length - 1; i++) {
        const a = seg.coords[i];
        const b = seg.coords[i + 1];
        const ka = key(a);
        const kb = key(b);
        if (ka === kb) continue;
        const e: Edge = { idx: this.edges.length, u: ka, v: kb, a, b, length: haversine(a, b), seg, segLength: Math.max(segLen, 0.01) };
        this.edges.push(e);
        this.nodes.set(ka, a);
        this.nodes.set(kb, b);
        (this.adj.get(ka) ?? this.adj.set(ka, []).get(ka)!).push(e.idx);
        (this.adj.get(kb) ?? this.adj.set(kb, []).get(kb)!).push(e.idx);
      }
    }
    if (!this.edges.length) throw new RoutingError('no_network', 'no walkable network');
    for (const e of this.edges) {
      const pa = this.proj.toXY(e.a);
      const pb = this.proj.toXY(e.b);
      this.xy.push([pa, pb]);
      for (const c of this.cellsFor(Math.min(pa[0], pb[0]), Math.min(pa[1], pb[1]), Math.max(pa[0], pb[0]), Math.max(pa[1], pb[1]))) {
        (this.grid.get(c) ?? this.grid.set(c, []).get(c)!).push(e.idx);
      }
    }
    this.computeComponents();
  }

  degree(node: string): number {
    return this.adj.get(node)?.length ?? 0;
  }

  private cellsFor(x0: number, y0: number, x1: number, y1: number): string[] {
    const out: string[] = [];
    for (let i = Math.floor(x0 / this.cell); i <= Math.floor(x1 / this.cell); i++)
      for (let j = Math.floor(y0 / this.cell); j <= Math.floor(y1 / this.cell); j++) out.push(`${i}:${j}`);
    return out;
  }

  private candidates(x0: number, y0: number, x1: number, y1: number): Set<number> {
    const s = new Set<number>();
    for (const c of this.cellsFor(x0, y0, x1, y1)) for (const i of this.grid.get(c) ?? []) s.add(i);
    return s;
  }

  private computeComponents() {
    let cid = 0;
    const sizes: number[] = [];
    for (const start of this.nodes.keys()) {
      if (this.component.has(start)) continue;
      const stack = [start];
      this.component.set(start, cid);
      let size = 0;
      while (stack.length) {
        const n = stack.pop()!;
        size++;
        for (const ei of this.adj.get(n) ?? []) {
          const e = this.edges[ei];
          const m = e.u === n ? e.v : e.u;
          if (!this.component.has(m)) {
            this.component.set(m, cid);
            stack.push(m);
          }
        }
      }
      sizes.push(size);
      cid++;
    }
    this.mainComponent = sizes.indexOf(Math.max(...sizes));
  }

  baseCost(e: Edge): number {
    const share = e.length / e.segLength;
    let c = e.length * (sm.KIND_FACTOR[e.seg.kind] ?? 1.2) + (sm.KIND_PENALTY[e.seg.kind] ?? 0) * share;
    if (e.seg.kind === 'crosswalk') c += sm.crossingPenalty(e.seg.crossingType, !!e.seg.hasTrafficSignals) * share;
    return c;
  }

  /** Edge indices affected by a hazard geometry (within influence distance). */
  hazardEdges(h: HazardInput): number[] {
    const g = h.geometry;
    const isArea = g.type === 'Polygon' || g.type === 'MultiPolygon';
    const margin = isArea ? 2 : sm.OBSTACLE_INFLUENCE_M;
    const shapes: [number, number][][] =
      g.type === 'Point'
        ? [[this.proj.toXY(g.coordinates)]]
        : g.type === 'LineString'
          ? [g.coordinates.map((c: LonLat) => this.proj.toXY(c))]
          : g.type === 'Polygon'
            ? [g.coordinates[0].map((c: LonLat) => this.proj.toXY(c))]
            : g.type === 'MultiPolygon'
              ? g.coordinates.map((p: LonLat[][]) => p[0].map((c) => this.proj.toXY(c)))
              : [];
    const out: number[] = [];
    for (const pts of shapes) {
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      for (const idx of this.candidates(Math.min(...xs) - margin, Math.min(...ys) - margin, Math.max(...xs) + margin, Math.max(...ys) + margin)) {
        const [a, b] = this.xy[idx];
        let d: number;
        if (pts.length === 1) d = segDist(a, b, pts[0]);
        else {
          d = Infinity;
          if (isArea && (pointInPolygon(a, pts) || pointInPolygon(b, pts))) d = 0;
          for (let i = 0; i < pts.length - 1 && d > 0; i++) d = Math.min(d, segSegDist(a, b, pts[i], pts[i + 1]));
        }
        if (d <= margin) out.push(idx);
      }
    }
    return out;
  }

  weights(hazards: HazardInput[], profile: 'safest' | 'shortest' = 'safest'): EdgeWeights {
    const cost = new Float64Array(this.edges.length);
    this.edges.forEach((e, i) => (cost[i] = profile === 'shortest' ? e.length : this.baseCost(e)));
    const blocked = new Set<number>();
    for (const h of hazards) {
      for (const idx of this.hazardEdges(h)) {
        if (h.source === 'obstacle' && (h.blocks || sm.BLOCKING_TYPES.has(h.type))) {
          blocked.add(idx);
          continue;
        }
        if (profile === 'shortest') continue;
        const e = this.edges[idx];
        if (h.source === 'obstacle') cost[idx] = cost[idx] * sm.SEVERITY_FACTOR[h.severity] + sm.SEVERITY_PENALTY[h.severity];
        else if (h.source === 'danger_zone') cost[idx] *= sm.DANGER_ZONE_FACTOR[h.severity] ?? 1.5;
        else if (h.source === 'safe_zone') cost[idx] = Math.max(e.length * 0.8, cost[idx] * sm.SAFE_ZONE_FACTOR);
      }
    }
    return { cost, blocked };
  }

  snap(p: LonLat, blocked: Set<number>, maxDist = 80): { edge: Edge; point: LonLat; t: number; dist: number } {
    const [x, y] = this.proj.toXY(p);
    let best: { score: number; idx: number; t: number; d: number } | null = null;
    for (const idx of this.candidates(x - maxDist, y - maxDist, x + maxDist, y + maxDist)) {
      if (blocked.has(idx) || this.component.get(this.edges[idx].u) !== this.mainComponent) continue;
      const [a, b] = this.xy[idx];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      let t = len2 > 0 ? ((x - a[0]) * dx + (y - a[1]) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(a[0] + dx * t - x, a[1] + dy * t - y);
      if (d > maxDist) continue;
      const kind = this.edges[idx].seg.kind;
      const score = d + (kind === 'road_main' ? 25 : kind.startsWith('road_') ? 8 : kind === 'crosswalk' ? 6 : 0);
      if (!best || score < best.score) best = { score, idx, t, d };
    }
    if (!best) throw new RoutingError('out_of_coverage', 'outside the pilot zone');
    const e = this.edges[best.idx];
    const point: LonLat = [e.a[0] + (e.b[0] - e.a[0]) * best.t, e.a[1] + (e.b[1] - e.a[1]) * best.t];
    return { edge: e, point, t: best.t, dist: best.d };
  }

  route(start: LonLat, goal: LonLat, hazards: HazardInput[] = [], profile: 'safest' | 'shortest' = 'safest'): Plan {
    const w = this.weights(hazards, profile);
    const s = this.snap(start, w.blocked);
    const t = this.snap(goal, w.blocked);
    const piece = (e: Edge, from: LonLat, to: LonLat, length: number, endNode: string | null): Piece => ({
      edgeIdx: e.idx,
      start: from,
      end: to,
      length,
      kind: e.seg.kind,
      streetName: e.seg.streetName ?? null,
      segmentId: e.seg.id,
      hasTrafficSignals: !!e.seg.hasTrafficSignals,
      crossingType: e.seg.crossingType ?? null,
      nodeAtEnd: endNode,
    });
    const unit = (e: Edge) => (e.length > 0 ? w.cost[e.idx] / e.length : 1);
    const extra = new Map<string, [string, number, Piece][]>();
    const addExtra = (from: string, item: [string, number, Piece]) => (extra.get(from) ?? extra.set(from, []).get(from)!).push(item);
    {
      const e = s.edge;
      const la = e.length * s.t;
      const lb = e.length * (1 - s.t);
      addExtra('S', [e.u, la * unit(e), piece(e, s.point, e.a, la, e.u)]);
      addExtra('S', [e.v, lb * unit(e), piece(e, s.point, e.b, lb, e.v)]);
    }
    {
      const e = t.edge;
      const la = e.length * t.t;
      const lb = e.length * (1 - t.t);
      addExtra(e.u, ['T', la * unit(e), piece(e, e.a, t.point, la, 'T')]);
      addExtra(e.v, ['T', lb * unit(e), piece(e, e.b, t.point, lb, 'T')]);
    }
    if (s.edge.idx === t.edge.idx) {
      const d = Math.abs(t.t - s.t) * s.edge.length;
      addExtra('S', ['T', d * unit(s.edge), piece(s.edge, s.point, t.point, d, 'T')]);
    }
    const coordOf = (n: string): LonLat => (n === 'S' ? s.point : n === 'T' ? t.point : this.nodes.get(n)!);
    const g = new Map<string, number>([['S', 0]]);
    const came = new Map<string, [string, Piece]>();
    const closed = new Set<string>();
    const heap = new MinHeap();
    let counter = 0;
    heap.push([0, counter++, 'S']);
    while (heap.size) {
      const [, , node] = heap.pop()!;
      if (closed.has(node)) continue;
      if (node === 'T') break;
      closed.add(node);
      const nbrs: [string, number, Piece][] = [...(extra.get(node) ?? [])];
      if (node !== 'S') {
        for (const ei of this.adj.get(node) ?? []) {
          if (w.blocked.has(ei)) continue;
          const e = this.edges[ei];
          if (e.u === node) nbrs.push([e.v, w.cost[ei], piece(e, e.a, e.b, e.length, e.v)]);
          else nbrs.push([e.u, w.cost[ei], piece(e, e.b, e.a, e.length, e.u)]);
        }
      }
      for (const [nbr, c, pc] of nbrs) {
        if (closed.has(nbr)) continue;
        const ng = g.get(node)! + c;
        if (ng < (g.get(nbr) ?? Infinity)) {
          g.set(nbr, ng);
          came.set(nbr, [node, pc]);
          heap.push([ng + 0.8 * haversine(coordOf(nbr), t.point), counter++, nbr]);
        }
      }
    }
    if (!came.has('T')) throw new RoutingError('no_route', 'no route');
    const pieces: Piece[] = [];
    let n = 'T';
    while (n !== 'S') {
      const [prev, pc] = came.get(n)!;
      pieces.push(pc);
      n = prev;
    }
    pieces.reverse();
    const kept = pieces.filter((p) => p.length > 0.05);
    const plan: Plan = { pieces: kept, length: kept.reduce((a, p) => a + p.length, 0), cost: g.get('T')!, risk: 0, startSnap: s.dist, endSnap: t.dist };
    plan.risk = this.riskOf(plan, hazards);
    return plan;
  }

  riskOf(plan: Plan, hazards: HazardInput[]): number {
    const sw = this.weights(hazards, 'safest');
    let risk = 0;
    for (const p of plan.pieces) {
      if (p.edgeIdx == null) continue;
      const e = this.edges[p.edgeIdx];
      const frac = e.length ? p.length / e.length : 0;
      risk += Math.max(0, sw.cost[e.idx] - e.length) * frac;
      if (sw.blocked.has(e.idx)) risk += 10000;
    }
    return Math.round(risk * 10) / 10;
  }
}

function pointInPolygon(p: [number, number], ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi || 1e-12) + xi) inside = !inside;
  }
  return inside;
}

function segSegDist(a: [number, number], b: [number, number], c: [number, number], d: [number, number]): number {
  const o = (p: [number, number], q: [number, number], r: [number, number]) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(a, b, c);
  const d2 = o(a, b, d);
  const d3 = o(c, d, a);
  const d4 = o(c, d, b);
  if (d1 * d2 < 0 && d3 * d4 < 0) return 0;
  return Math.min(segDist(a, b, c), segDist(a, b, d), segDist(c, d, a), segDist(c, d, b));
}

export function planWithComparison(graph: PedestrianGraph, start: LonLat, goal: LonLat, hazards: HazardInput[]) {
  const safest = graph.route(start, goal, hazards, 'safest');
  let baseline = safest;
  try {
    baseline = graph.route(start, goal, [], 'shortest');
    baseline.risk = graph.riskOf(baseline, hazards);
  } catch {
    baseline = safest;
  }
  const extra = safest.length - baseline.length;
  return {
    plan: safest,
    baseline,
    extra: Math.round(Math.max(0, extra) * 10) / 10,
    saferChosen: extra > 5 && safest.risk + 1 < baseline.risk,
  };
}
