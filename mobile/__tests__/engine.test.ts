import { DemoSimulator } from '../src/demo/simulator';
import { haversine, pointAlong, projectOnLine } from '../src/geo/geo';
import { DEFAULT_ENGINE_OPTIONS, type EngineEvent, NavigationEngine } from '../src/navigation/engine';
import { obstacleHazard } from '../src/routing/regionData';
import type { Fix, RoutePlan } from '../src/types';
import { freshRegion, STOP_UNIVERMAG, universityPoiId } from './helpers';

function harness(route: RoutePlan) {
  let clock = 0;
  const events: EngineEvent[] = [];
  const engine = new NavigationEngine(route, { ...DEFAULT_ENGINE_OPTIONS }, (e) => events.push(e), () => clock);
  const speech = () => events.filter((e) => e.type === 'speak').map((e) => (e as any).text as string);
  return { engine, events, speech, tick: (ms: number) => (clock += ms), now: () => clock };
}

const fixAt = (route: RoutePlan, along: number, t: number, extra: Partial<Fix> = {}): Fix => {
  const p = pointAlong(route.geometry.coordinates, along);
  const ahead = pointAlong(route.geometry.coordinates, along + 3);
  const heading = (Math.atan2(ahead[0] - p[0], ahead[1] - p[1]) * 180) / Math.PI;
  return { lon: p[0], lat: p[1], accuracy: 4, speed: 1.3, heading: (heading + 360) % 360, timestamp: t, source: 'demo', ...extra };
};

describe('NavigationEngine', () => {
  const region = freshRegion();
  const uni = universityPoiId(region);
  const route = region.plan(STOP_UNIVERMAG, { poi_id: uni });

  it('announces the route, turns, crossings, last metres and arrival in order', () => {
    const h = harness(route);
    h.engine.start();
    for (let d = 0; d <= route.distance_m + 2; d += 1.3) {
      h.tick(1000);
      h.engine.update(fixAt(route, d, h.now()));
    }
    const said = h.speech();
    const all = said.join(' | ');
    expect(said[0]).toMatch(/^Маршрут построен\. Расстояние \d+ метр/);
    expect(said[0]).toContain('Есть более безопасный маршрут по доступным данным');
    expect(all).toMatch(/Через \d+ метр\p{L}* (поворот|держитесь)/u);
    expect(all).toMatch(/Через 20 метров переход/);
    expect(all).toContain('Переход дороги');
    expect(all).toContain('Режим последних метров включён');
    expect(all).toMatch(/Главный вход (прямо впереди|впереди справа|впереди слева|справа|слева), \d+ метр/u);
    expect(said[said.length - 1]).toBe('Вы прибыли. Перед вами главный вход.');
    expect(h.engine.currentMode).toBe('arrived');
    const order = ['Маршрут построен', 'переход', 'Режим последних метров', 'Вы прибыли'].map((k) => said.findIndex((s) => s.includes(k)));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(all).not.toMatch(/гарантир|абсолютно безопас/i);
    const logs = h.events.filter((e) => e.type === 'log').map((e: any) => e.event);
    expect(logs).toEqual(expect.arrayContaining(['last_meters', 'arrived']));
  });

  it('vibrates with distinct patterns for turns, warnings and arrival', () => {
    const h = harness(route);
    h.engine.start();
    for (let d = 0; d <= route.distance_m + 2; d += 1.3) {
      h.tick(1000);
      h.engine.update(fixAt(route, d, h.now()));
    }
    const patterns = new Set(h.events.filter((e) => e.type === 'haptic').map((e: any) => e.pattern));
        for (const p of ['notify', 'turn', 'warning', 'arrival']) expect(patterns.has(p)).toBe(true);
  });

  it('detects deviation and asks for a reroute once', () => {
    const h = harness(route);
    h.engine.start();
    for (let d = 0; d < 100; d += 1.3) {
      h.tick(1000);
      h.engine.update(fixAt(route, d, h.now()));
    }
    // Walk 40 m off to the side for a few fixes.
    const base = pointAlong(route.geometry.coordinates, 100);
    for (let i = 0; i < 4; i++) {
      h.tick(1000);
      h.engine.update({ lon: base[0], lat: base[1] + 0.00036, accuracy: 5, timestamp: h.now(), source: 'gps', speed: 1, heading: 0 });
    }
    const reroutes = h.events.filter((e) => e.type === 'reroute');
    expect(reroutes).toHaveLength(1);
    expect((reroutes[0] as any).reason).toBe('deviation');
    expect(h.speech()).toContain('Вы отклонились от маршрута. Перестраиваю.');
  });

  it('ignores single GPS jumps and warns about low accuracy', () => {
    const h = harness(route);
    h.engine.start();
    h.tick(1000);
    h.engine.update(fixAt(route, 10, h.now(), { source: 'gps' }));
    h.tick(1000);
    h.engine.update({ ...fixAt(route, 10, h.now(), { source: 'gps' }), lat: 53.29 }); // ~900 m jump
    expect(h.events.some((e) => e.type === 'reroute')).toBe(false);
    h.tick(1000);
    h.engine.update(fixAt(route, 12, h.now(), { source: 'gps', accuracy: 30 }));
    expect(h.speech()).toContain('Точность местоположения низкая. Подождите несколько секунд.');
  });

  it('full demo scenario: live obstacle appears, route is rebuilt and guidance continues to the door', () => {
    const r = freshRegion();
    let current = r.plan(STOP_UNIVERMAG, { poi_id: uni });
    let clock = 0;
    const events: EngineEvent[] = [];
    let pendingReroute: EngineEvent | null = null;
    const engine = new NavigationEngine(current, { ...DEFAULT_ENGINE_OPTIONS }, (e) => {
      events.push(e);
      if (e.type === 'reroute') pendingReroute = e;
    }, () => clock);
    const sim = new DemoSimulator((f) => engine.update(f), { speed: 1.4, now: () => clock });
    sim.setRoute(current.geometry.coordinates);
    sim.teleport(STOP_UNIVERMAG);
    engine.start();
    const live = r.obstacles.find((o) => o.properties.demo_role === 'live')!;
    const livePt = live.geometry.coordinates as [number, number];
    let triggered = false;
    for (let i = 0; i < 1500 && engine.currentMode !== 'arrived'; i++) {
      clock += 1000;
      sim.tick(1);
      if (!triggered) {
        const proj = projectOnLine(current.geometry.coordinates, livePt);
        if (proj.offset < 6 && proj.along - sim.progress <= 18 && proj.along > sim.progress) {
          triggered = true;
          r.activateLocally(live.properties.id);
          expect(engine.obstacleAppeared(obstacleHazard(live))).toBe(true);
        }
      }
      if (pendingReroute) {
        const pos = (pendingReroute as any).position;
        pendingReroute = null;
        current = r.plan(pos, { poi_id: uni });
        engine.replaceRoute(current, 'obstacle');
        sim.setRoute(current.geometry.coordinates);
      }
    }
    const said = events.filter((e) => e.type === 'speak').map((e: any) => e.text as string);
    const all = said.join(' | ');
    expect(triggered).toBe(true);
    expect(all).toMatch(/Внимание\. Через \d+ метр\p{L}* строительное ограждение\. Перестраиваю маршрут\./u);
    expect(all).toMatch(/Новый маршрут (на \d+ метр\p{L}* длиннее|примерно такой же длины)/u);
    expect(all).toContain('Режим последних метров включён');
    expect(engine.currentMode).toBe('arrived');
    const end = current.geometry.coordinates[current.geometry.coordinates.length - 1];
    expect(haversine(sim.current!, end)).toBeLessThan(8);
  });
});
