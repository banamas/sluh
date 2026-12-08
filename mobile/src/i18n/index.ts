import type { Lang } from '../types';
import { dictionaries, type Strings } from './strings';

export type { Strings };

export function S(lang: Lang): Strings {
  return dictionaries[lang] ?? dictionaries.ru;
}

export function fmt(tpl: string, params: Record<string, string | number> = {}): string {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => (params[k] !== undefined ? String(params[k]) : ''));
}

export function plural(n: number, forms: string[]): string {
  const a = Math.abs(Math.round(n));
  if (a % 10 === 1 && a % 100 !== 11) return forms[0];
  if (a % 10 >= 2 && a % 10 <= 4 && !(a % 100 >= 12 && a % 100 <= 14)) return forms[1];
  return forms[2];
}

/** Rounds a distance the way people say it: 8, 15, 30, 120, 450 metres. */
export function roundDistance(m: number): number {
  if (m < 10) return Math.max(1, Math.round(m));
  if (m < 100) return Math.round(m / 5) * 5;
  if (m < 1000) return Math.round(m / 10) * 10;
  return Math.round(m / 50) * 50;
}

export function distanceText(m: number, lang: Lang): string {
  const n = roundDistance(m);
  return fmt(S(lang).meters, { n, m: plural(n, S(lang).metersForms) });
}

export function inMetersText(m: number, lang: Lang): string {
  const n = roundDistance(m);
  return fmt(S(lang).inMeters, { n, m: plural(n, S(lang).metersForms) });
}

export function minutesText(seconds: number, lang: Lang): { min: number; minw: string } {
  const min = Math.max(1, Math.round(seconds / 60));
  return { min, minw: plural(min, S(lang).minutes) };
}

export function hazardName(type: string, lang: Lang): string {
  const h = S(lang).hazards;
  return h[type] ?? h.other;
}

export function entranceLabel(type: string | undefined | null, lang: Lang): string {
  const s = S(lang);
  if (type === 'main') return s.entranceMain;
  if (type === 'side') return s.entranceSide;
  if (type === 'service') return s.entranceService;
  return s.entranceGeneric;
}

// OSM street names already carry their type ("улица Абая", "проспект Назарбаева", "Абай көшесі").
// Russian needs the type word in the right case; a name with the type inside ("Береговая улица") is read
// after a pause instead of producing "улицы Береговая улица".
const RU_STREET_TYPES: [RegExp, string, string][] = [
  [/^(улица|ул\.)\s*/i, 'на улице ', 'недалеко от улицы '],
  [/^проспект\s+/i, 'на проспекте ', 'недалеко от проспекта '],
  [/^переулок\s+/i, 'в переулке ', 'недалеко от переулка '],
  [/^бульвар\s+/i, 'на бульваре ', 'недалеко от бульвара '],
  [/^площадь\s+/i, 'на площади ', 'недалеко от площади '],
  [/^шоссе\s+/i, 'на шоссе ', 'недалеко от шоссе '],
];
const STREET_WORD = /(улица|проспект|переулок|бульвар|площадь|шоссе|набережная|тупик|көшесі|даңғылы|тұйығы|street|avenue)/i;

/** "на улице Абая" / "недалеко от улицы Абая" (ru), with the type word never repeated. */
export function streetLocation(name: string, near: boolean, lang: Lang): string {
  const s = S(lang);
  const n = name.trim();
  if (lang === 'ru') {
    for (const [re, on, nearW] of RU_STREET_TYPES) if (re.test(n)) return (near ? nearW : on) + n.replace(re, '');
    if (STREET_WORD.test(n)) return `${near ? 'недалеко от объекта' : 'у объекта'} «${n}»`;
    return fmt(near ? s.nearStreetLoc : s.onStreetLoc, { s: n });
  }
  if (lang === 'kk') {
    const bare = n.replace(/^(улица|ул\.)\s*/i, '').replace(/\s+көшесі$/i, '');
    return fmt(near ? s.nearStreetLoc : s.onStreetLoc, { s: bare });
  }
  return fmt(near ? s.nearStreetLoc : s.onStreetLoc, { s: n });
}

export function sttLocale(lang: Lang): string {
  return lang === 'kk' ? 'kk-KZ' : lang === 'en' ? 'en-US' : 'ru-RU';
}
