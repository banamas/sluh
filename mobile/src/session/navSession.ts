// One active navigation: engine + position source (GPS or demo simulator) + beacons + live obstacle
// updates + server logging. Created by the controller when the user confirms a route.
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import type { BeaconEvent } from '../beacons/ibeacon';
import { keyOf } from '../beacons/ibeacon';
import { OBSTACLE_POLL_MS } from '../config';
import { DemoSimulator } from '../demo/simulator';
import { haversine, pointAlong, projectOnLine } from '../geo/geo';
import { fmt, S } from '../i18n';
import { type EngineEvent, NavigationEngine } from '../navigation/engine';
import { obstacleHazard } from '../routing/regionData';
import { app } from '../state/app';
import { settings } from '../state/settings';
import type { Feature, Fix, LonLat, ObstacleProps, RoutePlan } from '../types';
import { api } from '../services/api';
import { beaconScanner } from '../services/beaconScanner';
import { vibrate } from '../services/haptics';
import { history, type RouteRecord } from '../services/history';
import { location } from '../services/location';
import { regionStore } from '../services/regionStore';
import { tts } from '../services/tts';

export interface SessionCallbacks {
  planFrom(position: LonLat, reason: string, preference: 'main' | 'side', routeId: number | null): Promise<RoutePlan>;
  onFinished(status: 'completed' | 'cancelled'): void;
}

export class NavSession {
  engine: NavigationEngine;
  readonly demo: boolean;
  simulator: DemoSimulator | null = null;
  private unsubs: (() => void)[] = [];
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private trackTimer: ReturnType<typeof setInterval> | null = null;
  private track: Fix[] = [];
  private lastPoll = new Date().toISOString();
  private record: RouteRecord;
  private routeId: number | null;
  private liveTriggered = new Set<number>();
  private rerouting = false;
  private preference: 'main' | 'side' = 'main';
  private finished = false;

  constructor(
    route: RoutePlan,
    opts: { demo: boolean; startLabel?: string | null },
    private cb: SessionCallbacks,
  ) {
    this.demo = opts.demo;
    this.routeId = route.route_id;
    const s = settings();
    this.engine = new NavigationEngine(
      route,
      {
        lang: s.lang,
        warningFrequency: s.warningFrequency,
        lastMetersRadius: Number(regionStore.get()?.region.config?.last_meters_radius_m ?? 40),
        arrivalRadius: Number(regionStore.get()?.region.config?.arrival_radius_m ?? 4),
        offRouteThreshold: Number(regionStore.get()?.region.config?.off_route_threshold_m ?? 18),
      },
      (e) => this.onEngine(e),
    );
    const start = route.geometry.coordinates[0];
    this.record = {
      id: `local-${Date.now()}`,
      serverId: route.route_id,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      startLabel: opts.startLabel ?? null,
      start,
      destination: { name: route.destination.name, lon: route.destination.lon, lat: route.destination.lat, poiId: route.destination.poi_id, entranceType: route.destination.entrance?.entrance_type ?? null },
      distanceM: route.distance_m,
      durationS: null,
      deviations: 0,
      warnings: 0,
      reroutes: 0,
      status: 'active',
      isDemo: opts.demo,
    };
  }

  async begin() {
    const route = this.engine.currentRoute;
    app().set({ nav: { active: true, route, state: this.engine.snapshot(), demo: this.demo, offline: !!route.computed_offline } });
    void history.upsert(this.record);
    this.serverEvent('route_started', {});
    await activateKeepAwakeAsync('sluh-nav').catch(() => undefined);
    this.engine.start(true);

    this.unsubs.push(location.subscribe((f) => this.onFix(f)));
    this.unsubs.push(
      location.onSignalLost((lost) => {
        if (lost) this.engine.signalLost();
        else void tts.speak(S(settings().lang).gpsRestored, 'normal');
      }),
    );
    this.unsubs.push(beaconScanner.onEvent((e) => this.onBeacon(e)));
    if (this.demo) {
      this.simulator = new DemoSimulator((f) => location.injectDemoFix(f), { speed: 1.4 });
      this.simulator.setRoute(route.geometry.coordinates);
      this.simulator.teleport(route.geometry.coordinates[0]);
      setTimeout(() => this.simulator?.start(), 4500); // let the route summary finish first
    } else {
      if (settings().beaconScanning) void beaconScanner.start();
      if (settings().backgroundNavigation) void location.startBackground();
      const f = app().fix;
      if (f) this.onFix(f);
    }
    this.pollTimer = setInterval(() => void this.pollObstacles(), OBSTACLE_POLL_MS);
    this.trackTimer = setInterval(() => void this.flushTrack(), 10_000);
  }

  private onFix(fix: Fix) {
    if (this.finished) return;
    this.engine.setCompassHeading(app().compass);
    this.engine.update(fix);
    if (fix.source === 'gps') this.track.push(fix);
    if (this.demo) {
      this.demoBeacons(fix);
      this.demoLiveObstacle();
    }
  }

  private onEngine(e: EngineEvent) {
    switch (e.type) {
      case 'speak':
        void tts.speak(e.text, e.priority);
        app().set({ message: e.text });
        break;
      case 'haptic':
        vibrate(e.pattern);
        break;
      case 'state':
        app().set({ nav: { ...app().nav, active: e.state.mode !== 'stopped', state: e.state, route: this.engine.currentRoute } });
        if (e.state.mode === 'arrived') void this.finish('completed');
        break;
      case 'reroute':
        void this.reroute(e.reason, e.position);
        break;
      case 'log':
        if (e.event === 'warning' || e.event === 'obstacle_detected') this.record.warnings++;
        this.serverEvent(e.event === 'obstacle_detected' ? 'obstacle_detected' : e.event, e.payload, e.position);
        break;
    }
  }

  private serverEvent(type: string, payload: Record<string, unknown>, position?: LonLat | null) {
    if (!this.routeId || !app().online) return;
    void api.routeEvent(this.routeId, { event_type: type, payload, lat: position?.[1], lon: position?.[0], is_demo: this.demo }).catch(() => undefined);
  }

  private async reroute(reason: 'deviation' | 'obstacle' | 'entrance_change' | 'manual', position: LonLat) {
    if (this.rerouting) return;
    this.rerouting = true;
    try {
      const plan = await this.cb.planFrom(position, reason, this.preference, this.routeId);
      if (plan.route_id) this.routeId = plan.route_id;
      if (plan.computed_offline && this.routeId) this.serverEvent('reroute', { reason, offline: true }, position);
      this.record.reroutes++;
      if (reason === 'deviation') this.record.deviations++;
      this.engine.replaceRoute(plan, reason);
      this.simulator?.setRoute(plan.geometry.coordinates);
      app().set({ nav: { ...app().nav, route: plan, offline: !!plan.computed_offline } });
    } catch (err: any) {
      void tts.speak(err?.userMessage ?? S(settings().lang).routeFailedObstacles, 'high');
      this.engine.rerouteFailed();
    } finally {
      this.rerouting = false;
    }
  }

  async changeEntrance(which: 'main' | 'side'): Promise<boolean> {
    const route = this.engine.currentRoute;
    if (!route.destination.entrances.some((e) => e.entrance_type === which)) return false;
    this.preference = which;
    const pos = app().fix;
    await this.reroute('entrance_change', pos ? [pos.lon, pos.lat] : route.geometry.coordinates[0]);
    return true;
  }

  private async pollObstacles() {
    const region = regionStore.get();
    if (!region || !app().online || this.finished) return;
    try {
      const res = await api.obstaclesSince(this.lastPoll);
      this.lastPoll = res.server_time;
      const fresh = region.mergeObstacles(res.features);
      if (res.features.length) regionStore.touch();
      for (const f of fresh) if (this.engine.obstacleAppeared(obstacleHazard(f))) break;
    } catch {
      // offline or server down: keep the data we have
    }
  }

  private async flushTrack() {
    if (!this.routeId || !this.track.length || !app().online) return;
    const pts = this.track.splice(0, this.track.length).map((f) => ({ lat: f.lat, lon: f.lon, accuracy_m: f.accuracy }));
    await api.routeTrack(this.routeId, pts).catch(() => undefined);
  }

  private onBeacon(e: BeaconEvent) {
    const lang = settings().lang;
    const p = e.beacon.properties;
    const text = (lang === 'kk' ? p.announcement_kk : lang === 'en' ? p.announcement_en : p.announcement) ?? fmt(S(lang).beaconDetected, { name: p.name ?? '' });
    void tts.speak(text, 'high');
    vibrate('notify');
    this.serverEvent('beacon', { beacon: keyOf(p.uuid, p.major, p.minor), proximity: e.proximity, source: e.source });
    if (p.purpose === 'entrance' && (e.proximity === 'immediate' || e.proximity === 'near')) this.engine.beaconAtEntrance(p.entrance_id);
  }

  // --- Demo Mode helpers -----------------------------------------------------------------------
  private demoBeacons(fix: Fix) {
    const region = regionStore.get();
    const tracker = beaconScanner.trackerInstance;
    if (!region || !tracker) return;
    for (const b of region.beacons) {
      if (!b.properties.is_demo) continue;
      const d = haversine([fix.lon, fix.lat], b.geometry.coordinates as LonLat);
      if (d > 8) continue;
      const p = b.properties;
      const ev = tracker.sighting({ uuid: p.uuid, major: p.major, minor: p.minor, txPower: p.tx_power }, -60, 'demo', d);
      if (ev) beaconScanner.emit(ev);
    }
  }

  private demoLiveObstacle() {
    const region = regionStore.get();
    const sim = this.simulator;
    if (!region || !sim) return;
    const trigger = Number(region.region.config?.demo?.live_obstacle_trigger_m ?? 18);
    for (const o of region.obstacles) {
      const p = o.properties;
      if (p.demo_role !== 'live' || this.liveTriggered.has(p.id) || region.isObstacleActive(o)) continue;
      const pt = o.geometry.coordinates as LonLat;
      const coords = this.engine.currentRoute.geometry.coordinates;
      const proj = projectOnLine(coords, pt);
      const ahead = proj.along - sim.progress;
      if (proj.offset < 6 && ahead > 0 && ahead <= trigger) {
        this.liveTriggered.add(p.id);
        void this.activateLive(o);
      }
    }
  }

  private async activateLive(o: Feature<ObstacleProps>) {
    const region = regionStore.get()!;
    region.activateLocally(o.properties.id);
    regionStore.touch();
    if (app().online && app().token && o.properties.id > 0) await api.activateDemoObstacle(o.properties.id).catch(() => undefined);
    this.engine.obstacleAppeared(obstacleHazard(o));
  }

  /** Demo button: put a demo barrier 20 m ahead on the current route. */
  demoObstacleAhead() {
    const region = regionStore.get();
    const sim = this.simulator;
    if (!region || !sim) return;
    const coords = this.engine.currentRoute.geometry.coordinates;
    const pt = pointAlong(coords, sim.progress + 20);
    const id = -Math.floor(Date.now() / 1000);
    const f: Feature<ObstacleProps> = {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: pt },
      properties: {
        id, type: 'construction_barrier', name: 'Демо-ограждение', description: 'Создано кнопкой демо-режима', risk_level: 'high', source: 'demo',
        is_demo: true, active: true, accessibility: {}, layer: 'obstacles', updated_at: new Date().toISOString(), warning_radius_m: 20,
        blocks_passage: true, voice_warning: null, voice_warning_kk: null, voice_warning_en: null, valid_from: null, valid_until: null, demo_role: 'manual',
      },
    };
    region.bundle.layers.obstacles.features.push(f);
    regionStore.touch();
    this.liveTriggered.add(id);
    this.engine.obstacleAppeared(obstacleHazard(f));
  }

  /** Demo button: emit the nearest virtual beacon (shown as DEMO BEACON). */
  demoBeaconNearby() {
    const region = regionStore.get();
    const fix = app().fix;
    if (!region || !fix) return;
    const near = region.beacons
      .filter((b) => b.properties.is_demo)
      .map((b) => ({ b, d: haversine([fix.lon, fix.lat], b.geometry.coordinates as LonLat) }))
      .sort((x, y) => x.d - y.d)[0];
    if (near) beaconScanner.emit({ beacon: near.b, distance: Math.min(near.d, 3), proximity: 'near', source: 'demo' });
  }

  async finish(status: 'completed' | 'cancelled') {
    if (this.finished) return;
    this.finished = true;
    this.engine.stop();
    this.simulator?.pause();
    for (const u of this.unsubs) u();
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.trackTimer) clearInterval(this.trackTimer);
    await this.flushTrack();
    deactivateKeepAwake('sluh-nav').catch(() => undefined);
    void location.stopBackground();
    void beaconScanner.stop();
    this.record.status = status;
    this.record.finishedAt = new Date().toISOString();
    this.record.durationS = Math.round((Date.parse(this.record.finishedAt) - Date.parse(this.record.startedAt)) / 1000);
    this.record.serverId = this.routeId;
    await history.upsert(this.record);
    if (this.routeId && app().online) await api.finishRoute(this.routeId, status).catch(() => undefined);
    if (this.demo) {
      regionStore.get()?.resetLocal();
      if (app().online && app().token) void api.resetDemo().catch(() => undefined);
    }
    app().set({ nav: { ...app().nav, active: false } });
    this.cb.onFinished(status);
  }
}
