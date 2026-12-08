import { haversine, projectOnLine } from '../src/geo/geo';
import { obstacleHazard } from '../src/routing/regionData';
import { freshRegion, KU_MAIN_ENTRANCE, STOP_UNIVERMAG, universityPoiId } from './helpers';

describe('offline safety routing on the real pilot data', () => {
  const region = freshRegion();
  const uni = universityPoiId(region);
  const route = region.plan(STOP_UNIVERMAG, { poi_id: uni });

  it('builds a route to the main entrance door, not the building centroid', () => {
    expect(route.distance_m).toBeGreaterThan(550);
    expect(route.distance_m).toBeLessThan(900);
    const end = route.geometry.coordinates[route.geometry.coordinates.length - 1];
    expect(haversine(end, KU_MAIN_ENTRANCE)).toBeLessThan(1);
    expect(route.destination.entrance?.entrance_type).toBe('main');
    expect(route.destination.entrances.length).toBeGreaterThanOrEqual(2);
    expect(route.maneuvers[0].type).toBe('depart');
    expect(route.maneuvers.some((m) => m.type === 'cross_road')).toBe(true);
    expect(route.computed_offline).toBe(true);
  });

  it('prefers the safer route around the known demo barrier and reports the extra length', () => {
    expect(route.comparison.safer_alternative_chosen).toBe(true);
    expect(route.comparison.extra_m).toBeGreaterThan(5);
    expect(route.comparison.safest_risk).toBeLessThan(route.comparison.baseline_risk);
  });

  it('matches the backend planner (same algorithm, same data)', () => {
    // Backend: network 683.4 m + 17.0 m approach to the door (see backend tests).
    expect(route.distance_m).toBeCloseTo(700.4, 0);
  });

  it('reroutes around a live obstacle that blocks the passage', () => {
    const live = region.obstacles.find((o) => o.properties.demo_role === 'live')!;
    expect(live.properties.is_demo).toBe(true);
    const [lon, lat] = live.geometry.coordinates as [number, number];
    const before = projectOnLine(route.geometry.coordinates, [lon, lat]);
    expect(before.offset).toBeLessThan(6); // the live obstacle sits on the demo route
    region.activateLocally(live.properties.id);
    const from = route.geometry.coordinates[Math.max(0, before.segmentIndex - 3)];
    const rerouted = region.plan(from, { poi_id: uni });
    const after = projectOnLine(rerouted.geometry.coordinates, [lon, lat]);
    expect(after.offset).toBeGreaterThan(3);
    expect(obstacleHazard(live).blocks).toBe(true);
    region.resetLocal();
  });

  it('can target the side entrance', () => {
    const side = region.plan(STOP_UNIVERMAG, { poi_id: uni }, 'side');
    expect(side.destination.entrance?.entrance_type).toBe('side');
    expect(side.destination.entrance?.is_demo).toBe(true);
  });

  it('refuses points outside the pilot zone with a coverage error', () => {
    expect(() => region.plan([71.4491, 51.1694], { poi_id: uni })).toThrow(/pilot zone/);
  });
});
