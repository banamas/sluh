// Turning structured route data into short spoken phrases.
import { angleDiff } from '../geo/geo';
import { distanceText, entranceLabel, fmt, hazardName, inMetersText, minutesText, plural, roundDistance, S } from '../i18n';
import type { EntranceInfo, Lang, Maneuver, RouteHazard, RoutePlan } from '../types';

type TurnKey = keyof ReturnType<typeof S>['turnNow'];

export function streetPart(street: string | null | undefined, lang: Lang): string {
  if (!street) return '';
  // "на улица Абая" -> "на улицу Абая" (accusative after "на").
  const name = lang === 'ru' ? street.replace(/^улица /i, 'улицу ').replace(/^площадь /i, 'площадь ') : street;
  return fmt(S(lang).onStreet, { s: name });
}

export function maneuverPrepare(m: Maneuver, distance: number, lang: Lang): string {
  const s = S(lang);
  const n = roundDistance(distance);
  if (m.type === 'cross_road') return `${fmt(s.crossingPrepare, { n, m: plural(n, s.metersForms) })}${m.has_traffic_signals ? s.signals : ''}`;
  if (m.type === 'stairs') return `${inMetersText(distance, lang)} ${hazardName('stairs', lang)}`;
  if (m.type === 'road_section') return `${inMetersText(distance, lang)} ${hazardName('no_sidewalk', lang)}`;
  const turn = s.turnPrepare[m.type as TurnKey];
  if (!turn) return s.continueStraight;
  return `${inMetersText(distance, lang)} ${turn}${streetPart(m.street, lang)}`;
}

export function maneuverNow(m: Maneuver, lang: Lang): string {
  const s = S(lang);
  if (m.type === 'cross_road') return fmt(s.crossingNow, { signals: m.has_traffic_signals ? s.signals : m.has_traffic_signals === false ? s.noSignals : '' });
  if (m.type === 'stairs') return s.stairsNow;
  if (m.type === 'road_section') return s.roadSectionNow;
  if (m.type === 'depart') return fmt(s.departStreet, { street: streetPart(m.street, lang) });
  if (m.type === 'arrive') return s.arrived;
  const turn = s.turnNow[m.type as TurnKey];
  return turn ? `${turn}${streetPart(m.street, lang)}` : s.continueStraight;
}

export function hazardWarning(h: RouteHazard, distance: number, lang: Lang): string {
  const s = S(lang);
  const custom = h.voice?.[lang];
  const name = custom && custom.length < 60 && !custom.includes('.') ? custom : hazardName(h.type, lang);
  const n = roundDistance(Math.max(1, distance));
  let text = fmt(s.hazardAhead, { n, m: plural(n, s.metersForms), h: name });
  if (h.side !== 'ahead' && h.offset_m > 2) text += `, ${s.hazardSide[h.side]}`;
  if (custom && name !== custom) text += `. ${custom}`;
  return `${text}.`;
}

export function routeSummary(route: RoutePlan, lang: Lang, saferMessage = true): string {
  const s = S(lang);
  const { min, minw } = minutesText(route.duration_s, lang);
  let text = fmt(s.routeBuilt, { d: distanceText(route.distance_m, lang), min, minw });
  if (saferMessage && route.comparison?.safer_alternative_chosen && route.comparison.extra_m > 5) {
    const n = Math.round(route.comparison.extra_m);
    text += ` ${fmt(s.saferRoute, { n, m: plural(n, s.metersForms) })}`;
  }
  return text;
}

export function targetLabel(route: RoutePlan, lang: Lang): string {
  const s = S(lang);
  const e = route.destination.entrance;
  if (!e) return s.targetPlace;
  if (e.entrance_type === 'main') return s.targetMainEntrance;
  if (e.entrance_type === 'side') return s.targetSideEntrance;
  return s.targetEntrance;
}

export type DirKey = keyof ReturnType<typeof S>['dir'];

/** Relative direction of a target given the user's heading. */
export function relativeDirection(heading: number | null, bearingTo: number): { rel: number | null; dir: DirKey; hint: keyof ReturnType<typeof S>['turnHint'] | null } {
  if (heading == null || Number.isNaN(heading)) return { rel: null, dir: 'ahead', hint: null };
  const rel = angleDiff(heading, bearingTo);
  const a = Math.abs(rel);
  const right = rel > 0;
  let dir: DirKey;
  if (a <= 15) dir = 'ahead';
  else if (a <= 60) dir = right ? 'aheadRight' : 'aheadLeft';
  else if (a <= 120) dir = right ? 'right' : 'left';
  else if (a <= 160) dir = right ? 'behindRight' : 'behindLeft';
  else dir = 'behind';
  let hint: keyof ReturnType<typeof S>['turnHint'] | null = null;
  if (a > 150) hint = 'around';
  else if (a > 60) hint = right ? 'right' : 'left';
  else if (a > 25) hint = right ? 'slightRight' : 'slightLeft';
  return { rel, dir, hint };
}

export function entranceGuidance(entrance: EntranceInfo | null, distance: number, heading: number | null, bearingTo: number, lang: Lang): string {
  const s = S(lang);
  const { dir, hint } = relativeDirection(heading, bearingTo);
  const label = entranceLabel(entrance?.entrance_type, lang);
  let text = fmt(s.entranceIs, { entrance: label, dir: s.dir[dir], d: distanceText(distance, lang) });
  if (hint) text += ` ${s.turnHint[hint]}`;
  return text;
}

export function entranceChoiceText(route: RoutePlan, lang: Lang): string | null {
  const s = S(lang);
  const list = route.destination.entrances;
  if (list.length < 2) return null;
  const labels = [...new Set(list.map((e) => entranceLabel(e.entrance_type, lang).toLowerCase()))];
  const current = entranceLabel(route.destination.entrance?.entrance_type, lang).toLowerCase();
  let text = fmt(s.entrancesChoice, { n: list.length, list: labels.join(', '), current });
  if (list.some((e) => e.is_demo)) text += ` ${s.entranceDemoNote}`;
  return text;
}

export function newRouteDelta(oldRemaining: number, newDistance: number, lang: Lang): string {
  const s = S(lang);
  const extra = Math.round(newDistance - oldRemaining);
  if (extra < 5) return s.newRouteSimilar;
  const n = roundDistance(extra);
  return fmt(s.newRouteLonger, { n, m: plural(n, s.metersForms) });
}

export function bearingDelta(a: number, b: number): number {
  return Math.abs(angleDiff(a, b));
}
