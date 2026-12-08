// Region bundle wrapper: lazy graph, active hazards, POI/entrance lookups and offline planning.
import { centroid, haversine } from '../geo/geo';
import type {
  BeaconProps,
  Destination,
  EntranceInfo,
  EntranceProps,
  Feature,
  LonLat,
  ObstacleProps,
  PoiProps,
  RegionBundle,
  RoutePlan,
  ZoneProps,
} from '../types';
import { type HazardInput, PedestrianGraph, planCoords, planWithComparison, RoutingError } from './graph';
import { buildManeuvers, routeHazards } from './guidance';

const ENTRANCE_ORDER: Record<string, number> = { main: 0, side: 1, service: 3, emergency: 4, exit: 5 };

export function featurePoint(f: Feature): LonLat {
  const g = f.geometry;
  if (g.type === 'Point') return g.coordinates;
  if (g.type === 'LineString') return centroid(g.coordinates);
  if (g.type === 'Polygon') return centroid(g.coordinates[0]);
  return centroid(g.coordinates[0][0]);
}

export function entranceInfo(f: Feature<EntranceProps>): EntranceInfo {
  const [lon, lat] = f.geometry.coordinates;
  const p = f.properties;
  return {
    id: p.id,
    name: p.name,
    entrance_type: p.entrance_type,
    is_primary: p.is_primary,
    lat,
    lon,
    description: p.description,
    accessibility: p.accessibility,
    is_demo: p.is_demo,
    source: p.source,
    facing_bearing: p.facing_bearing,
  };
}

export class RegionData {
  private _graph: PedestrianGraph | null = null;
  /** Obstacles switched on locally (Demo Mode live events). */
  private localActive = new Set<number>();

  constructor(public bundle: RegionBundle) {}

  get region() {
    return this.bundle.region;
  }

  get graph(): PedestrianGraph {
    if (!this._graph) {
      const segs = this.bundle.layers.path_segments.features.map((f) => ({
        id: f.properties.id,
        kind: f.properties.type,
        coords: f.geometry.coordinates as LonLat[],
        streetName: f.properties.street_name,
        hasTrafficSignals: f.properties.has_traffic_signals,
        crossingType: f.properties.crossing_type,
      }));
      this._graph = new PedestrianGraph(segs, this.bundle.region.center);
    }
    return this._graph;
  }

  /** Inside the exact coverage polygon (pilot zone incl. the Lake Kopa embankment); older bundles
   * without a polygon fall back to the bbox. */
  inCoverage(p: LonLat): boolean {
    const [w, s, e, n] = this.bundle.region.bbox;
    if (!(p[0] >= w && p[0] <= e && p[1] >= s && p[1] <= n)) return false;
    const b = this.bundle.region.boundary;
    if (!b) return true;
    const polygons: LonLat[][][] = b.type === 'Polygon' ? [b.coordinates] : b.coordinates;
    return polygons.some((rings) => inRing(p, rings[0]) && !rings.slice(1).some((hole) => inRing(p, hole)));
  }

  get pois(): Feature<PoiProps>[] {
    return this.bundle.layers.pois.features.filter((f) => f.properties.active);
  }

  get beacons(): Feature<BeaconProps>[] {
    return this.bundle.layers.beacons.features.filter((f) => f.properties.active);
  }

  get obstacles(): Feature<ObstacleProps>[] {
    return this.bundle.layers.obstacles.features;
  }

  isObstacleActive(f: Feature<ObstacleProps>, now = Date.now()): boolean {
    const p = f.properties;
    if (!p.active) return false;
    if (p.valid_until && Date.parse(p.valid_until) < now) return false;
    if (p.valid_from && Date.parse(p.valid_from) > now) return false;
    return true;
  }

  /** Demo Mode: switch an obstacle on in the local copy (the server is updated separately). */
  activateLocally(id: number) {
    const f = this.bundle.layers.obstacles.features.find((o) => o.properties.id === id);
    if (f && !f.properties.active) {
      f.properties.active = true;
      this.localActive.add(id);
    }
  }

  resetLocal() {
    for (const f of this.bundle.layers.obstacles.features) if (this.localActive.has(f.properties.id)) f.properties.active = false;
    this.bundle.layers.obstacles.features = this.bundle.layers.obstacles.features.filter((f) => f.properties.id > 0);
    this.localActive.clear();
  }

  /** Merge server obstacle changes (from /map/obstacles?since=...). Returns newly active ones. */
  mergeObstacles(features: Feature<ObstacleProps>[]): Feature<ObstacleProps>[] {
    const byId = new Map(this.bundle.layers.obstacles.features.map((f) => [f.properties.id, f]));
    const fresh: Feature<ObstacleProps>[] = [];
    for (const f of features) {
      const before = byId.get(f.properties.id);
      const wasActive = before ? this.isObstacleActive(before) : false;
      byId.set(f.properties.id, f);
      if (!wasActive && this.isObstacleActive(f)) fresh.push(f);
    }
    this.bundle.layers.obstacles.features = [...byId.values()];
    return fresh;
  }

  hazards(): HazardInput[] {
    const out: HazardInput[] = [];
    for (const f of this.obstacles) {
      if (!this.isObstacleActive(f)) continue;
      out.push(obstacleHazard(f));
    }
    const zone = (f: Feature<ZoneProps>, source: 'danger_zone' | 'safe_zone'): HazardInput => ({
      key: `${source}:${f.properties.id}`,
      source,
      type: f.properties.type,
      severity: source === 'safe_zone' ? 'none' : f.properties.risk_level,
      geometry: f.geometry,
      warningRadius: f.properties.warning_radius_m ?? 15,
      blocks: false,
      name: f.properties.name,
      description: f.properties.description,
      voice: { ru: f.properties.voice_warning ?? null },
      isDemo: f.properties.is_demo,
    });
    for (const f of this.bundle.layers.danger_zones.features) if (f.properties.active) out.push(zone(f, 'danger_zone'));
    for (const f of this.bundle.layers.safe_zones.features) if (f.properties.active) out.push(zone(f, 'safe_zone'));
    return out;
  }

  poiById(id: number): Feature<PoiProps> | undefined {
    return this.bundle.layers.pois.features.find((f) => f.properties.id === id);
  }

  entrancesForPoi(poi: Feature<PoiProps>): Feature<EntranceProps>[] {
    const p = poi.properties;
    return this.bundle.layers.entrances.features
      .filter((e) => e.properties.active && (e.properties.poi_id === p.id || (p.building_id != null && e.properties.building_id === p.building_id)))
      .sort((a, b) => Number(b.properties.is_primary) - Number(a.properties.is_primary) || (ENTRANCE_ORDER[a.properties.entrance_type] ?? 2) - (ENTRANCE_ORDER[b.properties.entrance_type] ?? 2) || a.properties.id - b.properties.id);
  }

  resolve(dest: Destination, preference: 'main' | 'side' | 'any' = 'main') {
    if (dest.entrance_id) {
      const ent = this.bundle.layers.entrances.features.find((e) => e.properties.id === dest.entrance_id);
      if (!ent) throw new RoutingError('no_route', 'entrance not found');
      const poi = ent.properties.poi_id ? this.poiById(ent.properties.poi_id) : undefined;
      return { point: ent.geometry.coordinates as LonLat, name: dest.name ?? poi?.properties.name ?? ent.properties.name ?? '', poi, entrance: ent, entrances: poi ? this.entrancesForPoi(poi) : [ent] };
    }
    if (dest.poi_id) {
      const poi = this.poiById(dest.poi_id);
      if (!poi) throw new RoutingError('no_route', 'poi not found');
      const ents = this.entrancesForPoi(poi);
      const chosen = ents.length ? (preference === 'side' ? (ents.find((e) => e.properties.entrance_type === 'side') ?? ents[0]) : ents[0]) : undefined;
      return { point: (chosen ? chosen.geometry.coordinates : poi.geometry.coordinates) as LonLat, name: dest.name ?? poi.properties.name ?? '', poi, entrance: chosen, entrances: ents };
    }
    if (dest.lat != null && dest.lon != null) return { point: [dest.lon, dest.lat] as LonLat, name: dest.name ?? '', poi: undefined, entrance: undefined, entrances: [] };
    throw new RoutingError('no_route', 'destination required');
  }

  /** Offline equivalent of POST /routes/calculate. Same response shape as the server. */
  plan(start: LonLat, dest: Destination, preference: 'main' | 'side' | 'any' = 'main'): RoutePlan {
    if (!this.inCoverage(start)) throw new RoutingError('out_of_coverage', 'outside the pilot zone');
    const target = this.resolve(dest, preference);
    const hazards = this.hazards();
    const res = planWithComparison(this.graph, start, target.point, hazards);
    let coords = planCoords(res.plan);
    let approach = 0;
    if (target.entrance || target.poi) {
      approach = haversine(coords[coords.length - 1], target.point);
      if (approach > 0.5) coords = [...coords, target.point];
    }
    const maneuvers = buildManeuvers(this.graph, res.plan);
    if (approach > 0.5 && maneuvers.length) maneuvers[maneuvers.length - 1].distance_along_m = Math.round((res.plan.length + approach) * 10) / 10;
    const distance = res.plan.length + approach;
    const speed = Number(this.bundle.region.config?.walking_speed_mps ?? 1.1);
    return {
      route_id: null,
      region: this.bundle.region.slug,
      distance_m: Math.round(distance * 10) / 10,
      duration_s: Math.round(distance / speed),
      approach_m: Math.round(approach * 10) / 10,
      start_snap_m: Math.round(res.plan.startSnap * 10) / 10,
      geometry: { type: 'LineString', coordinates: coords },
      destination: {
        name: target.name,
        lat: target.point[1],
        lon: target.point[0],
        poi_id: target.poi?.properties.id ?? null,
        entrance: target.entrance ? entranceInfo(target.entrance) : null,
        entrances: target.entrances.map(entranceInfo),
      },
      maneuvers,
      hazards: routeHazards(planCoords(res.plan), hazards),
      comparison: {
        baseline_distance_m: Math.round(res.baseline.length * 10) / 10,
        baseline_risk: res.baseline.risk,
        safest_distance_m: Math.round(res.plan.length * 10) / 10,
        safest_risk: res.plan.risk,
        extra_m: res.extra,
        safer_alternative_chosen: res.saferChosen,
        message: null,
      },
      computed_offline: true,
    };
  }
}

export function obstacleHazard(f: Feature<ObstacleProps>): HazardInput {
  const p = f.properties;
  return {
    key: `obstacle:${p.id}`,
    source: 'obstacle',
    type: p.type,
    severity: p.risk_level,
    geometry: f.geometry,
    warningRadius: p.warning_radius_m ?? 20,
    blocks: p.blocks_passage,
    name: p.name,
    description: p.description,
    voice: { ru: p.voice_warning, kk: p.voice_warning_kk, en: p.voice_warning_en },
    isDemo: p.is_demo,
  };
}

/** Ray casting point-in-polygon for one lon/lat ring. */
export function inRing(p: LonLat, ring: LonLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function nearestFeatures<T extends Feature>(features: T[], p: LonLat, radius: number): { f: T; d: number }[] {
  return features
    .map((f) => ({ f, d: haversine(p, featurePoint(f)) }))
    .filter((x) => x.d <= radius)
    .sort((a, b) => a.d - b.d);
}
