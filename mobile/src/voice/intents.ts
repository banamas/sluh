// Rule-based command understanding for ru / kk / en. Runs fully offline.
import { CATEGORY_WORDS, categoryFor, normalize } from './vocabulary';

export type Intent =
  | { type: 'navigate'; query: string; category: string | null; nearest: boolean }
  | { type: 'where_to_go' }
  | { type: 'where_am_i' }
  | { type: 'nearby' }
  | { type: 'repeat' }
  | { type: 'next_turn' }
  | { type: 'stop' }
  | { type: 'sos' }
  | { type: 'call_helper' }
  | { type: 'describe' }
  | { type: 'report' }
  | { type: 'entrance'; which: 'main' | 'side' }
  | { type: 'yes' }
  | { type: 'no' }
  | { type: 'help' }
  | { type: 'unknown'; text: string };

// Short phrases ("стоп", "call") must be the whole utterance or its start, so that
// "take me to the bus stop" is not mistaken for "stop".
const has = (t: string, phrases: string[]) =>
  phrases.some((p) => t === p || t.startsWith(`${p} `) || (p.length > 7 && t.includes(p)));

const YES = ['да', 'давай', 'конечно', 'построй', 'поехали', 'пошли', 'иә', 'ия', 'әрине', 'yes', 'yeah', 'ok', 'okay', 'sure'];
const NO = ['нет', 'не надо', 'отмена', 'отменить', 'жоқ', 'керек емес', 'болдырма', 'no', 'cancel', 'nope'];

// Order matters: specific commands first, navigation (catch-all for places) last.
const RULES: [Intent['type'], string[]][] = [
  ['sos', ['sos', 'сос', 'помогите', 'помощь срочно', 'спасите', 'көмектесіңдер', 'көмек керек', 'help me', 'emergency']],
  ['call_helper', ['позвони помощнику', 'позвонить помощнику', 'позвони опекуну', 'позвони маме', 'позвони брату', 'позвони', 'көмекшіге қоңырау', 'қоңырау шал', 'call helper', 'call my helper', 'call']],
  ['stop', ['останови навигацию', 'остановить навигацию', 'стоп навигация', 'хватит', 'закончить маршрут', 'стоп', 'навигацияны тоқтат', 'тоқтат', 'stop navigation', 'stop']],
  ['next_turn', ['следующий поворот', 'какой следующий поворот', 'келесі бұрылыс', 'next turn']],
  ['repeat', ['повтори', 'повторить', 'еще раз', 'что ты сказал', 'қайтала', 'тағы айт', 'repeat', 'say again']],
  ['where_am_i', ['где я', 'где я нахожусь', 'где мы', 'мое местоположение', 'мен қайдамын', 'мен қай жердемін', 'where am i']],
  ['nearby', ['что рядом', 'что находится рядом', 'что вокруг', 'что поблизости', 'жақын маңда не бар', 'айналада не бар', 'what is nearby', "what's nearby", 'what is around']],
  ['describe', ['опиши окружение', 'что передо мной', 'что впереди', 'посмотри', 'камера', 'айналаны сипатта', 'алдымда не бар', 'describe surroundings', 'what is in front of me', "what's in front of me", 'describe']],
  ['report', ['сообщить о препятствии', 'сообщи о препятствии', 'препятствие здесь', 'кедергі туралы хабарла', 'report obstacle', 'report an obstacle']],
  ['where_to_go', ['куда мне идти', 'куда идти', 'куда дальше', 'қайда бару керек', 'қайда барамын', 'where do i go', 'where should i go', 'which way']],
  ['help', ['помощь', 'что ты умеешь', 'команды', 'көмек', 'командалар', 'help', 'commands']],
];

const ENTRANCE: [RegExp, 'main' | 'side'][] = [
  [/(главн\p{L}* вход|центральн\p{L}* вход|бас кіреберіс|main entrance|front entrance)/u, 'main'],
  [/(боков\p{L}* вход|запасн\p{L}* вход|другой вход|бүйір кіреберіс|side entrance|other entrance)/u, 'side'],
];

// Phrases that introduce a destination: we strip them and keep the place.
const NAV_PREFIXES = [
  'отведи меня во', 'отведи меня в', 'отведи меня на', 'отведи меня к', 'отведи во', 'отведи в', 'отведи на', 'отведи к', 'отведи меня до', 'отведи',
  'веди меня во', 'веди меня в', 'веди меня к', 'веди во', 'веди в', 'веди к', 'проводи меня во', 'проводи меня в', 'проводи меня к', 'проводи во', 'проводи в', 'проводи до', 'проводи',
  'мне нужно во', 'мне нужно в', 'мне нужно на', 'мне нужно к', 'мне надо во', 'мне надо в', 'мне надо на', 'мне надо к', 'нужно во', 'нужно в', 'надо в',
  'как дойти до', 'как пройти в', 'как пройти к', 'как пройти до', 'маршрут до', 'маршрут в', 'построй маршрут до', 'построй маршрут в',
  'хочу в', 'хочу на', 'пойдем в', 'идем в', 'идём в', 'в сторону',
  'найди ближайшую', 'найди ближайший', 'найди ближайшее', 'найди', 'где ближайшая', 'где ближайший', 'ближайшая', 'ближайший', 'ближайшее',
  'мені апар', 'апар', 'бару керек', 'барамын', 'ең жақын', 'тап',
  'take me to the', 'take me to', 'navigate to the', 'navigate to', 'go to the', 'go to', 'find the nearest', 'find nearest', 'nearest', 'find a', 'find',
];
const NEAREST_MARKERS = ['ближайш', 'ең жақын', 'nearest', 'closest'];
const TRAILING = [' пожалуйста', ' please', ' өтінемін'];

export function parseIntent(raw: string, context: { awaitingConfirmation?: boolean; awaitingDestination?: boolean } = {}): Intent {
  const t = normalize(raw);
  if (!t) return { type: 'unknown', text: raw };
  if (context.awaitingConfirmation) {
    if (YES.some((w) => t === w || t.startsWith(`${w} `))) return { type: 'yes' };
    if (NO.some((w) => t === w || t.startsWith(`${w} `))) return { type: 'no' };
  }
  for (const [re, which] of ENTRANCE) if (re.test(t)) return { type: 'entrance', which };
  for (const [type, phrases] of RULES) {
    if (has(t, phrases)) return { type } as Intent;
  }
  return parseDestination(t, raw, context.awaitingDestination ?? false);
}

function parseDestination(t: string, raw: string, awaiting: boolean): Intent {
  const nearest = NEAREST_MARKERS.some((m) => t.includes(m));
  let q = t;
  for (const p of NAV_PREFIXES.slice().sort((a, b) => b.length - a.length)) {
    if (q.startsWith(`${p} `)) {
      q = q.slice(p.length + 1);
      break;
    }
  }
  for (const tail of TRAILING) if (q.endsWith(tail)) q = q.slice(0, -tail.length);
  // Leading prepositions left over ("в университет", "к главному входу").
  q = q.replace(/^(в|во|на|к|ко|до|the|to)\s+/u, '').trim();
  const category = categoryFor(q) ?? categoryFor(t);
  const looksLikeCommand = q !== t || awaiting || !!category;
  if (!q || !looksLikeCommand) return { type: 'unknown', text: raw };
  return { type: 'navigate', query: q, category, nearest: nearest || (!!category && isOnlyCategory(q)) };
}

// "аптека", "ближайшая аптека" -> nearest of the category; "дворец болашак" names one place -> not "nearest".
function isOnlyCategory(q: string): boolean {
  const cat = categoryFor(q);
  if (cat === null || q.split(' ').length > 2) return false;
  let rest = ` ${q} `;
  for (const w of CATEGORY_WORDS[cat] ?? []) rest = rest.split(` ${w} `).join(' ');
  return rest.trim().split(' ').every((w) => !w || NEAREST_MARKERS.some((m) => w.startsWith(m)));
}
