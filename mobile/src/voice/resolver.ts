// Destination resolution over the offline POI index: exact name/alias > category nearest > fuzzy.
import { haversine } from '../geo/geo';
import type { Feature, LonLat, PoiProps } from '../types';
import { CATEGORY_WORDS, normalize } from './vocabulary';

export interface Candidate {
  poi: Feature<PoiProps>;
  score: number;
  distance: number | null;
  reason: 'exact' | 'category' | 'fuzzy';
}

function trigrams(s: string): Set<string> {
  const t = `  ${s} `;
  const out = new Set<string>();
  for (let i = 0; i < t.length - 2; i++) out.add(t.slice(i, i + 3));
  return out;
}

export function similarity(a: string, b: string): number {
  const A = trigrams(a);
  const B = trigrams(b);
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter || 1);
}

/** Best similarity of the query to any word window of the name (like pg_trgm word_similarity). */
export function wordSimilarity(query: string, text: string): number {
  const words = text.split(' ');
  const n = query.split(' ').length;
  let best = similarity(query, text);
  for (let i = 0; i < words.length; i++) best = Math.max(best, similarity(query, words.slice(i, i + n).join(' ')));
  return best;
}

/** The query without the words that named the category: "дворец болашак" -> "болашак". */
function withoutCategoryWords(q: string, category: string): string {
  let rest = ` ${q} `;
  for (const w of CATEGORY_WORDS[category] ?? []) rest = rest.split(` ${w} `).join(' ');
  return rest.replace(/\s+/g, ' ').trim();
}

export function resolveDestination(pois: Feature<PoiProps>[], query: string, category: string | null, position: LonLat | null, nearest = false): Candidate[] {
  const q = normalize(query);
  const out: Candidate[] = [];
  for (const poi of pois) {
    const p = poi.properties;
    const names = [p.name, p.name_kk, p.name_en, ...(p.aliases ?? [])].filter(Boolean).map((n) => normalize(n as string));
    const d = position ? haversine(position, poi.geometry.coordinates as LonLat) : null;
    let score = 0;
    let reason: Candidate['reason'] = 'fuzzy';
    if (names.some((n) => n === q)) {
      score = 3;
      reason = 'exact';
    } else if (category && p.category === category) {
      score = 2;
      reason = 'category';
      // "дворец Болашак": among the palaces, the one whose name matches the rest of the phrase wins.
      const rest = withoutCategoryWords(q, category);
      if (rest) {
        const sim = Math.max(0, ...names.map((n) => wordSimilarity(rest, n)));
        if (sim >= 0.45) score = 2 + 0.9 * sim;
      }
    } else {
      const sim = Math.max(0, ...names.map((n) => wordSimilarity(q, n)));
      if (sim >= 0.45) score = 1 + sim;
    }
    if (score > 0) out.push({ poi, score, distance: d, reason });
  }
  // Within the same tier prefer the nearer place; "ближайшая аптека" is purely by distance.
  return out.sort((a, b) => {
    if (nearest && category) {
      const ac = a.poi.properties.category === category ? 0 : 1;
      const bc = b.poi.properties.category === category ? 0 : 1;
      if (ac !== bc) return ac - bc;
      return (a.distance ?? 0) - (b.distance ?? 0);
    }
    const tier = Math.floor(b.score) - Math.floor(a.score);
    if (tier) return tier;
    // "университет" matches both the university and a bus stop named "Университет": the place
    // of the spoken category wins.
    if (category) {
      const ac = a.poi.properties.category === category ? 0 : 1;
      const bc = b.poi.properties.category === category ? 0 : 1;
      if (ac !== bc) return ac - bc;
    }
    // Exact alias beats category even if farther; within a tier prefer named over generic.
    return (a.distance ?? 0) - (b.distance ?? 0) || b.score - a.score;
  });
}
