// Turn-by-turn navigation engine. Pure logic (no React, no native modules): it receives GPS/demo
// fixes and emits speech, haptics, log events and reroute requests. Fully unit-tested.
import { bearing, cumulative, haversine, projectOnLine } from '../geo/geo';
import { distanceText, entranceLabel, fmt, hazardName, plural, roundDistance, S } from '../i18n';
import type { HazardInput } from '../routing/graph';
import { routeHazards } from '../routing/guidance';
import type { EntranceInfo, Fix, HapticPattern, Lang, LonLat, Maneuver, RouteHazard, RoutePlan, SpeechPriority } from '../types';
import { entranceChoiceText, entranceGuidance, hazardWarning, maneuverNow, maneuverPrepare, newRouteDelta, routeSummary } from './phrases';

export type WarningFrequency = 'minimal' | 'normal' | 'frequent';
export type Mode = 'navigating' | 'last_meters' | 'arrived' | 'rerouting' | 'stopped';

export interface EngineOptions {
  lang: Lang;
  warningFrequency: WarningFrequency;
  lastMetersRadius: number;
  arrivalRadius: number;
  offRouteThreshold: number;
}

export const DEFAULT_ENGINE_OPTIONS: EngineOptions = {
  lang: 'ru',
  warningFrequency: 'normal',
  lastMetersRadius: 40,
  arrivalRadius: 4,
  offRouteThreshold: 18,
};

export interface EngineState {
  mode: Mode;
  progress: number;
  remaining: number;
  total: number;
  offset: number;
  position: LonLat | null;
  heading: number | null;
  accuracy: number | null;
  nextManeuver: Maneuver | null;
  distanceToNext: number | null;
  instruction: string;
  upcomingHazard: (RouteHazard & { distance: number }) | null;
  entrance: EntranceInfo | null;
  entranceDistance: number | null;
}

export type EngineEvent =
  | { type: 'speak'; text: string; priority: SpeechPriority }
  | { type: 'haptic'; pattern: HapticPattern }
  | { type: 'state'; state: EngineState }
  | { type: 'reroute'; reason: 'deviation' | 'obstacle'; position: LonLat; hazardKey?: string }
  | { type: 'log'; event: 'warning' | 'last_meters' | 'arrived' | 'low_accuracy' | 'gps_lost' | 'obstacle_detected'; payload: Record<string, unknown>; position: LonLat | null };

const MAX_WALK_SPEED = 8; // m/s; anything faster between fixes is a GPS jump
const BAD_ACCURACY = 40;
const LOW_ACCURACY = 25;

export class NavigationEngine {
  private route!: RoutePlan;
  private coords!: LonLat[];
  private cum!: number[];
  private total = 0;
  private networkEnd = 0;
  private progress = 0;
  private offset = 0;
  private mode: Mode = 'navigating';
  private position: LonLat | null = null;
  private heading: number | null = null;
  private compass: number | null = null;
  private accuracy: number | null = null;
  private lastFix: Fix | null = null;
  private jumpCount = 0;
  private offCount = 0;
  private lastRerouteAt = 0;
  private lastLowAccAt = -Infinity;
  private lastSpokenAt = 0;
  private prepared = new Set<number>();
  private executed = new Set<number>();
  private announcedHazards = new Set<string>();
  private lastMeterMarks = new Set<number>();
  private lastInstruction = '';
  private lastLastMeterSpeechAt = 0;
  private continuePending: number | null = null;
  private now: () => number;

  constructor(
    route: RoutePlan,
    private opts: EngineOptions,
    private emit: (e: EngineEvent) => void,
    clock: () => number = () => Date.now(),
  ) {
    this.now = clock;
    this.load(route);
  }

  private load(route: RoutePlan) {
    this.route = route;
    this.coords = route.geometry.coordinates;
    this.cum = cumulative(this.coords);
    this.total = this.cum[this.cum.length - 1];
    this.networkEnd = Math.max(0, this.total - (route.approach_m ?? 0));
    this.progress = 0;
    this.offset = 0;
    this.prepared.clear();
    this.executed.clear();
    this.lastMeterMarks.clear();
    this.offCount = 0;
    this.continuePending = null;
    this.mode = 'navigating';
  }

  get currentRoute(): RoutePlan {
    return this.route;
  }

  get currentMode(): Mode {
    return this.mode;
  }

  get target(): LonLat {
    return this.coords[this.coords.length - 1];
  }

  private lastSaid = { text: '', at: -Infinity };

  private say(text: string, priority: SpeechPriority = 'normal', instruction = false) {
    // Never repeat the identical phrase within a few seconds (GPS jitter around a threshold).
    if (text === this.lastSaid.text && this.now() - this.lastSaid.at < 10_000 && priority !== 'critical') return;
    this.lastSaid = { text, at: this.now() };
    this.emit({ type: 'speak', text, priority });
    this.lastSpokenAt = this.now();
    if (instruction) this.lastInstruction = text;
  }

  private haptic(pattern: HapticPattern) {
    this.emit({ type: 'haptic', pattern });
  }

  /** First announcement after the user confirmed the route. */
  start(withSummary = true) {
    const s = S(this.opts.lang);
    const parts: string[] = [];
    if (withSummary) parts.push(routeSummary(this.route, this.opts.lang));
    const first = this.route.maneuvers.find((m) => m.type !== 'depart' && m.type !== 'arrive');
    const depart = this.route.maneuvers[0];
    if (depart) parts.push(maneuverNow(depart, this.opts.lang));
    if (first && first.distance_along_m > 40) parts.push(fmt(s.continueFor, { d: distanceText(first.distance_along_m, this.opts.lang) }) + '.');
    this.say(parts.join(' '), 'high', true);
    this.haptic('notify');
    this.publish();
  }

  setCompassHeading(deg: number | null) {
    this.compass = deg;
  }

  stop() {
    this.mode = 'stopped';
    this.publish();
  }

  update(fix: Fix) {
    if (this.mode === 'arrived' || this.mode === 'stopped') return;
    const t = this.now();
    const p: LonLat = [fix.lon, fix.lat];
    this.accuracy = fix.accuracy;

    if (fix.accuracy > LOW_ACCURACY && t - this.lastLowAccAt > 30_000) {
      this.lastLowAccAt = t;
      this.say(S(this.opts.lang).lowAccuracy, 'normal');
      this.emit({ type: 'log', event: 'low_accuracy', payload: { accuracy: fix.accuracy }, position: p });
    }
    if (fix.accuracy > BAD_ACCURACY) return; // too vague to guide by

    if (this.lastFix && fix.source === 'gps') {
      const dt = (fix.timestamp - this.lastFix.timestamp) / 1000;
      const dist = haversine([this.lastFix.lon, this.lastFix.lat], p);
      if (dt > 0 && dt < 10 && dist / dt > MAX_WALK_SPEED && dist > fix.accuracy + this.lastFix.accuracy) {
        this.jumpCount++;
        if (this.jumpCount < 3) return; // ignore isolated jumps; accept if they persist
      }
    }
    this.jumpCount = 0;
    this.lastFix = fix;
    this.position = p;
    if (fix.speed != null && fix.speed > 0.6 && fix.heading != null && fix.heading >= 0) this.heading = fix.heading;
    else if (this.compass != null) this.heading = this.compass;

    let proj = projectOnLine(this.coords, p, this.cum, this.progress - 30, this.progress + 150);
    if (proj.offset > 25) {
      const global = projectOnLine(this.coords, p, this.cum);
      if (global.offset < proj.offset - 5) proj = global;
    }
    this.offset = proj.offset;
    if (proj.along >= this.progress - 15) this.progress = Math.max(this.progress, proj.along);
    else this.progress = proj.along; // the user really walked back

    const distToTarget = haversine(p, this.target);
    if (this.mode === 'navigating' || this.mode === 'rerouting') {
      if (this.checkOffRoute(fix, p)) {
        this.publish();
        return;
      }
      if (this.mode === 'rerouting') {
        this.publish();
        return;
      }
      this.announceHazards(p);
      this.announceManeuvers();
      if (this.total - this.progress <= this.opts.lastMetersRadius || distToTarget <= this.opts.lastMetersRadius * 0.75) this.enterLastMeters(distToTarget);
      else this.reassure();
    } else if (this.mode === 'last_meters') {
      this.guideLastMeters(p, distToTarget, fix.accuracy);
    }
    this.publish();
  }

  private checkOffRoute(fix: Fix, p: LonLat): boolean {
    const threshold = Math.max(this.opts.offRouteThreshold, fix.accuracy * 1.2);
    if (this.offset <= threshold) {
      this.offCount = 0;
      if (this.mode === 'rerouting' && this.now() - this.lastRerouteAt > 15_000) this.mode = 'navigating';
      return false;
    }
    this.offCount++;
    if (this.offCount >= 2 && this.mode !== 'rerouting' && this.now() - this.lastRerouteAt > 10_000) {
      this.mode = 'rerouting';
      this.lastRerouteAt = this.now();
      this.say(S(this.opts.lang).offRoute, 'high');
      this.haptic('warning');
      this.emit({ type: 'reroute', reason: 'deviation', position: p });
      return true;
    }
    return false;
  }

  private prepareDistance(m: Maneuver): number {
    if (m.type === 'cross_road') return this.opts.warningFrequency === 'minimal' ? 15 : 20;
    return { minimal: 20, normal: 30, frequent: 40 }[this.opts.warningFrequency];
  }

  private announceManeuvers() {
    const ms = this.route.maneuvers;
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i];
      if (m.type === 'depart' || m.type === 'arrive' || this.executed.has(i)) continue;
      const d = m.distance_along_m - this.progress;
      if (d < -10) {
        this.executed.add(i);
        continue;
      }
      if (!this.prepared.has(i) && d <= this.prepareDistance(m) && d > 12) {
        this.prepared.add(i);
        this.say(maneuverPrepare(m, d, this.opts.lang), 'normal', true);
        this.haptic('notify');
      }
      if (d <= 8) {
        this.executed.add(i);
        this.prepared.add(i);
        this.say(maneuverNow(m, this.opts.lang), 'high', true);
        this.haptic(m.type === 'cross_road' || m.type === 'road_section' || m.type === 'stairs' ? 'warning' : 'turn');
        const next = ms.slice(i + 1).find((x) => x.type !== 'arrive');
        const gap = (next ? next.distance_along_m : this.networkEnd) - m.distance_along_m;
        if (gap > 60) this.continuePending = m.distance_along_m + 12;
      }
      if (d > 50) break;
    }
    if (this.continuePending != null && this.progress >= this.continuePending) {
      this.continuePending = null;
      const next = this.nextManeuver();
      const d = (next ? next.distance_along_m : this.networkEnd) - this.progress;
      if (d > 45) this.say(fmt(S(this.opts.lang).continueFor, { d: distanceText(d, this.opts.lang) }), 'low', true);
    }
  }

  private announceHazards(p: LonLat) {
    const warnCap = { minimal: 20, normal: 35, frequent: 45 }[this.opts.warningFrequency];
    for (const h of this.route.hazards) {
      if (this.announcedHazards.has(h.key)) continue;
      const d = h.distance_along_m - this.progress;
      if (d < -5) continue;
      if (d <= Math.min(Math.max(h.warning_radius_m, 10), warnCap)) {
        this.announcedHazards.add(h.key);
        if (this.opts.warningFrequency === 'minimal' && (h.severity === 'low' || h.severity === 'none')) continue;
        this.say(hazardWarning(h, Math.max(d, haversine(p, [h.lon, h.lat]) * 0.9), this.opts.lang), 'high');
        this.haptic(h.severity === 'high' || h.severity === 'critical' ? 'danger' : 'warning');
        this.emit({ type: 'log', event: 'warning', payload: { hazard: h.key, type: h.type, severity: h.severity, is_demo: !!h.is_demo }, position: p });
      }
    }
  }

  private reassure() {
    const gap = { minimal: Infinity, normal: 90_000, frequent: 45_000 }[this.opts.warningFrequency];
    if (this.now() - this.lastSpokenAt > gap) {
      const s = S(this.opts.lang);
      this.say(`${s.continueStraight}. ${fmt(s.toDestination, { d: distanceText(this.total - this.progress, this.opts.lang) })}.`, 'low');
    }
  }

  private enterLastMeters(distToTarget: number) {
    this.mode = 'last_meters';
    const s = S(this.opts.lang);
    const lang = this.opts.lang;
    const p = this.position!;
    const entrance = this.route.destination.entrance;
    const parts = [fmt(s.toBuilding, { d: distanceText(distToTarget, lang) }), s.lastMetersOn];
    parts.push(entranceGuidance(entrance, distToTarget, this.heading, bearing(p, this.target), lang));
    const choice = entranceChoiceText(this.route, lang);
    if (choice) parts.push(choice);
    this.say(parts.join(' '), 'high', true);
    this.haptic('notify');
    this.lastLastMeterSpeechAt = this.now();
    for (const m of MARKS) if (m >= distToTarget) this.lastMeterMarks.add(m);
    this.emit({ type: 'log', event: 'last_meters', payload: { distance: Math.round(distToTarget), entrance: entrance?.entrance_type ?? null }, position: p });
  }

  private guideLastMeters(p: LonLat, dist: number, accuracy: number) {
    const arrivalRadius = Math.max(this.opts.arrivalRadius, Math.min(accuracy, 6));
    if (dist <= arrivalRadius) {
      this.arrive('gps');
      return;
    }
    const crossed = MARKS.filter((m) => dist <= m && !this.lastMeterMarks.has(m));
    const stale = this.now() - this.lastLastMeterSpeechAt > 7000;
    if (crossed.length || stale) {
      for (const m of crossed) this.lastMeterMarks.add(m);
      this.lastLastMeterSpeechAt = this.now();
      this.say(entranceGuidance(this.route.destination.entrance, dist, this.heading, bearing(p, this.target), this.opts.lang), 'high', true);
      if (dist <= 10) this.haptic('proximity');
    }
  }

  /** Called by the beacon service when the destination entrance beacon is right here. */
  beaconAtEntrance(entranceId: number | null) {
    const e = this.route.destination.entrance;
    if (this.mode === 'last_meters' && e && entranceId === e.id) this.arrive('beacon');
  }

  private arrive(via: 'gps' | 'beacon') {
    this.mode = 'arrived';
    const s = S(this.opts.lang);
    const e = this.route.destination.entrance;
    this.say(e ? fmt(s.arrivedEntrance, { entrance: entranceLabel(e.entrance_type, this.opts.lang).toLowerCase() }) : s.arrived, 'critical', true);
    this.haptic('arrival');
    this.emit({ type: 'log', event: 'arrived', payload: { via, entrance: e?.id ?? null }, position: this.position });
    this.publish();
  }

  /** A newly reported/activated obstacle: if it lies on the remaining route, warn and ask for a reroute. */
  obstacleAppeared(h: HazardInput): boolean {
    if (this.mode === 'arrived' || this.mode === 'stopped') return false;
    const remaining = this.coords;
    const hits = routeHazards(remaining, [h]).filter((x) => x.distance_along_m >= this.progress - 3 && x.offset_m <= 6);
    if (!hits.length) return false;
    const hit = hits[0];
    const d = Math.max(1, hit.distance_along_m - this.progress);
    const s = S(this.opts.lang);
    const n = roundDistance(d);
    this.announcedHazards.add(h.key);
    this.mode = 'rerouting';
    this.lastRerouteAt = this.now();
    this.say(fmt(s.obstacleAhead, { n, m: plural(n, s.metersForms), h: hazardName(h.type, this.opts.lang) }), 'critical');
    this.haptic('danger');
    this.emit({ type: 'log', event: 'obstacle_detected', payload: { hazard: h.key, type: h.type, distance: Math.round(d), live: true, is_demo: !!h.isDemo }, position: this.position });
    this.emit({ type: 'reroute', reason: 'obstacle', position: this.position ?? this.coords[0], hazardKey: h.key });
    this.publish();
    return true;
  }

  /** Swap in a recalculated route (after deviation, obstacle or entrance change). */
  replaceRoute(route: RoutePlan, reason: 'deviation' | 'obstacle' | 'entrance_change' | 'manual') {
    const oldRemaining = this.total - this.progress;
    this.load(route);
    const s = S(this.opts.lang);
    const lang = this.opts.lang;
    if (reason === 'obstacle') this.say(`${newRouteDelta(oldRemaining, route.distance_m, lang)} ${fmt(s.toDestination, { d: distanceText(route.distance_m, lang) })}.`, 'high', true);
    else if (reason === 'deviation') this.say(fmt(s.rerouted, { d: distanceText(route.distance_m, lang) }), 'high', true);
    else this.say(routeSummary(route, lang, false), 'high', true);
    this.lastRerouteAt = this.now();
    if (this.position) {
      // Re-evaluate immediately from the current position without waiting for the next fix.
      const proj = projectOnLine(this.coords, this.position, this.cum);
      this.progress = proj.along;
      this.offset = proj.offset;
    }
    this.publish();
  }

  rerouteFailed() {
    if (this.mode === 'rerouting') this.mode = 'navigating';
    this.publish();
  }

  signalLost() {
    if (this.mode === 'arrived' || this.mode === 'stopped') return;
    this.say(S(this.opts.lang).gpsLost, 'high');
    this.haptic('warning');
    this.emit({ type: 'log', event: 'gps_lost', payload: {}, position: this.position });
  }

  nextManeuver(): Maneuver | null {
    return this.route.maneuvers.find((m, i) => m.type !== 'depart' && !this.executed.has(i) && m.distance_along_m > this.progress - 5) ?? null;
  }

  repeat(): string {
    if (this.mode === 'arrived') return S(this.opts.lang).arrived;
    const s = S(this.opts.lang);
    const next = this.nextManeuver();
    const lang = this.opts.lang;
    const remaining = fmt(s.toDestination, { d: distanceText(Math.max(0, this.total - this.progress), lang) });
    if (this.mode === 'last_meters' && this.position)
      return entranceGuidance(this.route.destination.entrance, haversine(this.position, this.target), this.heading, bearing(this.position, this.target), lang);
    if (!next || next.type === 'arrive') return `${s.continueStraight}. ${remaining}.`;
    return `${maneuverPrepare(next, Math.max(1, next.distance_along_m - this.progress), lang)}. ${remaining}.`;
  }

  nextTurn(): string {
    const lang = this.opts.lang;
    const turn = this.route.maneuvers.find((m, i) => !this.executed.has(i) && m.distance_along_m > this.progress && /turn|slight|sharp|cross_road|stairs/.test(m.type));
    if (!turn) return S(lang).noNextTurn;
    return maneuverPrepare(turn, turn.distance_along_m - this.progress, lang) + '.';
  }

  get lastText(): string {
    return this.lastInstruction;
  }

  snapshot(): EngineState {
    const next = this.nextManeuver();
    const upcoming = this.route.hazards
      .map((h) => ({ ...h, distance: h.distance_along_m - this.progress }))
      .filter((h) => h.distance >= -3 && h.distance <= 120)
      .sort((a, b) => a.distance - b.distance)[0];
    return {
      mode: this.mode,
      progress: this.progress,
      remaining: Math.max(0, this.total - this.progress),
      total: this.total,
      offset: this.offset,
      position: this.position,
      heading: this.heading,
      accuracy: this.accuracy,
      nextManeuver: next,
      distanceToNext: next ? Math.max(0, next.distance_along_m - this.progress) : null,
      instruction: this.lastInstruction,
      upcomingHazard: upcoming ?? null,
      entrance: this.route.destination.entrance,
      entranceDistance: this.position ? haversine(this.position, this.target) : null,
    };
  }

  private publish() {
    this.emit({ type: 'state', state: this.snapshot() });
  }
}

const MARKS = [30, 20, 15, 10, 8, 6];
