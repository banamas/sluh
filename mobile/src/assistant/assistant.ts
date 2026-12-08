// Voice dialogue: "Здравствуйте. Куда вам нужно?" -> destination -> (choice if ambiguous) ->
// distance, time, known obstacles, who will be notified -> "Начать навигацию?" -> navigation.
// UI-agnostic; all side effects go through AssistantDeps so the flow is unit-tested.
import { distanceText, fmt, minutesText, plural, S } from '../i18n';
import { featurePoint, nearestFeatures, type RegionData } from '../routing/regionData';
import type { DestinationChoice } from '../state/app';
import type { Destination, Feature, Fix, Lang, LonLat, PoiProps, RoutePlan, SpeechPriority } from '../types';
import { type Intent, parseIntent } from '../voice/intents';
import { type Candidate, resolveDestination, wordSimilarity } from '../voice/resolver';
import { normalize } from '../voice/vocabulary';
import { bearing } from '../geo/geo';
import { relativeDirection, targetLabel } from '../navigation/phrases';
import type { NavigationEngine } from '../navigation/engine';

export interface AssistantDeps {
  lang(): Lang;
  speak(text: string, priority?: SpeechPriority): Promise<void>;
  listen(): void;
  autoListen(): boolean;
  position(): Fix | null;
  region(): RegionData | null;
  planRoute(start: LonLat, dest: Destination, preference?: 'main' | 'side'): Promise<RoutePlan>;
  startNavigation(route: RoutePlan): void;
  stopNavigation(): void;
  engine(): NavigationEngine | null;
  whereAmI(fix: Fix): Promise<string>;
  openScreen(name: 'Camera' | 'Report' | 'Destination'): void;
  sos(): void;
  callHelper(): void;
  changeEntrance(which: 'main' | 'side'): Promise<boolean>;
  showMessage?(text: string): void;
  onState?(state: DialogState, pending: RoutePlan | null): void;
  onChoices?(choices: DestinationChoice[]): void;
  /** Names of trusted contacts who will be told that a route started (consent given earlier). */
  routeWatchers?(): string[];
}

export type DialogState = 'idle' | 'awaiting_destination' | 'choose_destination' | 'confirm_route' | 'confirm_sos' | 'confirm_call';

const MAX_CHOICES = 3;
const NUMBER_WORDS: Record<string, number> = {
  '1': 1, один: 1, одна: 1, первый: 1, первая: 1, первое: 1, первую: 1, бір: 1, бірінші: 1, one: 1, first: 1,
  '2': 2, два: 2, две: 2, второй: 2, вторая: 2, второе: 2, вторую: 2, екі: 2, екінші: 2, two: 2, second: 2,
  '3': 3, три: 3, третий: 3, третья: 3, третье: 3, третью: 3, үш: 3, үшінші: 3, three: 3, third: 3,
};

/** Pick the destination or return a short list to ask about. Never guesses between different
 * places with equal evidence; "ближайшая аптека" is not ambiguous (nearest wins). */
export function pickDestination(cands: Candidate[], category: string | null, nearest: boolean): { pick?: Candidate; options?: Candidate[] } {
  if (!cands.length) return {};
  if (nearest && category) return { pick: cands[0] };
  const top = Math.floor(cands[0].score);
  let tier = cands.filter((c) => Math.floor(c.score) === top);
  if (category) {
    const inCat = tier.filter((c) => c.poi.properties.category === category);
    if (inCat.length) tier = inCat;
  }
  // Two platforms of the same stop, or a node and an area of one shop: same place for the user.
  const seen = new Set<string>();
  tier = tier.filter((c) => {
    const k = `${normalize(c.poi.properties.name ?? '')}|${c.poi.properties.category}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (tier.length === 1) return { pick: tier[0] };
  if (top === 1 && tier[0].score - tier[1].score > 0.12) return { pick: tier[0] };
  if (top === 2) {
    // Same category: a place whose name also matches ("дворец Болашак") is chosen; equal ones are asked.
    const byScore = [...tier].sort((a, b) => b.score - a.score);
    if (byScore[0].score - byScore[1].score > 0.12) return { pick: byScore[0] };
  }
  return { options: tier.slice(0, MAX_CHOICES) };
}

export class Assistant {
  private _state: DialogState = 'idle';
  private _pending: RoutePlan | null = null;
  private choices: Candidate[] = [];
  private choiceQuery = '';
  lastSpoken = '';

  get state(): DialogState {
    return this._state;
  }

  set state(v: DialogState) {
    this._state = v;
    if (v !== 'choose_destination' && this.choices.length) {
      this.choices = [];
      this.deps.onChoices?.([]);
    }
    this.deps.onState?.(v, this._pending);
  }

  get pendingRoute(): RoutePlan | null {
    return this._pending;
  }

  set pendingRoute(v: RoutePlan | null) {
    this._pending = v;
    this.deps.onState?.(this._state, v);
  }

  constructor(private deps: AssistantDeps) {}

  private async say(text: string, priority: SpeechPriority = 'normal') {
    this.lastSpoken = text;
    this.deps.showMessage?.(text);
    await this.deps.speak(text, priority);
  }

  async greet() {
    this.state = 'awaiting_destination';
    await this.say(S(this.deps.lang()).greeting, 'high');
    if (this.deps.autoListen()) this.deps.listen();
  }

  async handle(text: string): Promise<Intent> {
    if (this.state === 'choose_destination') {
      const idx = this.parseChoice(text);
      if (idx != null) {
        await this.choose(idx);
        return { type: 'navigate', query: text, category: null, nearest: false };
      }
    }
    const intent = parseIntent(text, {
      awaitingConfirmation: this.state === 'confirm_route' || this.state === 'confirm_sos' || this.state === 'confirm_call' || this.state === 'choose_destination',
      awaitingDestination: this.state === 'awaiting_destination',
    });
    if (this.state === 'choose_destination' && intent.type === 'yes') {
      await this.say(fmt(S(this.deps.lang()).choiceNotUnderstood, { n: this.choices.length }), 'high');
      this.deps.listen();
      return intent;
    }
    await this.dispatch(intent);
    return intent;
  }

  /** 0-based index of the option the user named ("второй", "2", or the place's name). */
  parseChoice(text: string): number | null {
    const t = normalize(text);
    if (!t || !this.choices.length) return null;
    for (const w of t.split(' ')) {
      const n = NUMBER_WORDS[w];
      if (n && n <= this.choices.length) return n - 1;
    }
    const ords = S(this.deps.lang()).ordinalWords;
    const o = ords.findIndex((stem) => t.includes(stem));
    if (o >= 0 && o < this.choices.length) return o;
    let best = -1;
    let bestSim = 0.5;
    this.choices.forEach((c, i) => {
      const sim = wordSimilarity(t, normalize(c.poi.properties.name ?? ''));
      if (sim > bestSim) {
        bestSim = sim;
        best = i;
      }
    });
    return best >= 0 ? best : null;
  }

  /** Screen buttons call this too (same path as voice). */
  async choose(index: number) {
    const c = this.choices[index];
    if (!c) return;
    this.state = 'awaiting_destination';
    await this.routeTo(c.poi, this.choiceQuery);
  }

  /** After SOS: "Позвонить доверенному контакту?" -> "да" places the call. */
  async offerCall() {
    this.state = 'confirm_call';
    await this.say(S(this.deps.lang()).callPrompt, 'high');
    this.deps.listen();
  }

  async sttFailed() {
    await this.say(S(this.deps.lang()).notUnderstood, 'high');
  }

  async dispatch(intent: Intent) {
    const s = S(this.deps.lang());
    const engine = this.deps.engine();
    switch (intent.type) {
      case 'yes':
        if (this.state === 'confirm_route' && this.pendingRoute) {
          const route = this.pendingRoute;
          this.pendingRoute = null;
          this.state = 'idle';
          this.deps.startNavigation(route);
        } else if (this.state === 'confirm_sos') {
          this.state = 'idle';
          this.deps.sos();
        } else if (this.state === 'confirm_call') {
          this.state = 'idle';
          this.deps.callHelper();
        }
        return;
      case 'no':
        this.pendingRoute = null;
        this.state = 'awaiting_destination';
        await this.say(s.cancelled);
        return;
      case 'navigate':
        await this.navigateTo(intent.query, intent.category, intent.nearest);
        return;
      case 'where_to_go':
        if (engine && engine.currentMode !== 'arrived') await this.say(engine.repeat(), 'high');
        else {
          this.state = 'awaiting_destination';
          await this.say(s.notNavigating);
          if (this.deps.autoListen()) this.deps.listen();
        }
        return;
      case 'where_am_i': {
        const fix = this.deps.position();
        if (!fix) return this.say(s.gpsUnavailable, 'high');
        await this.say(await this.deps.whereAmI(fix), 'high');
        return;
      }
      case 'nearby':
        await this.say(this.describeNearby(), 'high');
        return;
      case 'repeat':
        await this.say(engine ? engine.repeat() : this.lastSpoken || s.greeting, 'high');
        return;
      case 'next_turn':
        await this.say(engine ? engine.nextTurn() : s.notNavigating, 'high');
        return;
      case 'stop':
        this.state = 'idle';
        this.pendingRoute = null;
        this.deps.stopNavigation();
        await this.say(engine ? s.navStopped : s.notNavigating, 'high');
        return;
      case 'sos':
        this.state = 'confirm_sos';
        await this.say(s.sosAsk, 'critical');
        this.deps.listen();
        return;
      case 'call_helper':
        this.deps.callHelper();
        return;
      case 'describe':
        this.deps.openScreen('Camera');
        return;
      case 'report':
        this.deps.openScreen('Report');
        return;
      case 'entrance':
        if (!(await this.deps.changeEntrance(intent.which))) await this.say(s.notNavigating);
        return;
      case 'help':
        await this.say(s.help);
        return;
      default:
        await this.say(s.notUnderstood, 'high');
        if (this.deps.autoListen()) this.deps.listen();
    }
  }

  async navigateTo(query: string, category: string | null, nearest: boolean, poiId?: number) {
    const lang = this.deps.lang();
    const s = S(lang);
    const region = this.deps.region();
    const fix = this.deps.position();
    if (!fix) {
      await this.say(s.gpsUnavailable, 'high');
      return;
    }
    if (!region) {
      await this.say(s.routeFailed, 'high');
      return;
    }
    const here: LonLat = [fix.lon, fix.lat];
    if (poiId) {
      const poi = region.poiById(poiId);
      if (poi) return this.routeTo(poi, query);
    }
    const { pick, options } = pickDestination(resolveDestination(region.pois, query, category, here, nearest), category, nearest);
    if (pick) return this.routeTo(pick.poi, query);
    if (options?.length) {
      this.choices = options;
      this.choiceQuery = query;
      this.state = 'choose_destination';
      const list = options
        .map((c, i) =>
          fmt(s.chooseItem, {
            n: i + 1,
            name: this.poiName(c.poi),
            address: c.poi.properties.address ? fmt(s.foundAddress, { a: c.poi.properties.address }) : '',
            d: c.distance != null ? distanceText(c.distance, lang) : '',
          }),
        )
        .join('; ');
      this.deps.onChoices?.(
        options.map((c) => ({ poiId: c.poi.properties.id, name: this.poiName(c.poi), address: c.poi.properties.address, category: c.poi.properties.category, distance: c.distance })),
      );
      await this.say(fmt(s.chooseDestination, { list }), 'high');
      this.deps.listen();
      return;
    }
    // Nothing matched: never invent an address — ask to clarify.
    this.state = 'awaiting_destination';
    await this.say(fmt(s.notFound, { q: query }), 'high');
    if (this.deps.autoListen()) this.deps.listen();
  }

  private poiName(poi: Feature<PoiProps>): string {
    const lang = this.deps.lang();
    const p = poi.properties;
    return (lang === 'kk' && p.name_kk) || (lang === 'en' && p.name_en) || p.name || '';
  }

  private async routeTo(poi: Feature<PoiProps>, query: string) {
    const lang = this.deps.lang();
    const s = S(lang);
    const fix = this.deps.position();
    if (!fix) {
      await this.say(s.gpsUnavailable, 'high');
      return;
    }
    let route: RoutePlan;
    try {
      route = await this.deps.planRoute([fix.lon, fix.lat], { poi_id: poi.properties.id, name: poi.properties.name });
    } catch (e: any) {
      this.state = 'awaiting_destination';
      await this.say(e?.userMessage ?? s.routeFailed, 'high');
      return;
    }
    this.pendingRoute = route;
    this.state = 'confirm_route';
    await this.say(this.confirmText(route, poi, query), 'high');
    this.deps.listen();
  }

  confirmText(route: RoutePlan, poi: Feature<PoiProps>, query = ''): string {
    const lang = this.deps.lang();
    const s = S(lang);
    const { min, minw } = minutesText(route.duration_s, lang);
    const real = route.hazards.filter((h) => !h.avoided);
    let hazards = '';
    if (route.comparison.safer_alternative_chosen && route.comparison.extra_m > 5) {
      const n = Math.round(route.comparison.extra_m);
      hazards = fmt(s.routeAvoidsHazard, { n, m: plural(n, s.metersForms) });
    } else if (real.length) hazards = fmt(s.routeHazardsKnown, { n: real.length });
    const watchers = this.deps.routeWatchers?.() ?? [];
    const share = watchers.length === 1 ? fmt(s.routeShareNotice, { names: watchers[0] }) : watchers.length > 1 ? fmt(s.routeShareNoticeMany, { names: watchers.join(', ') }) : '';
    return fmt(s.foundDestination, {
      name: this.poiName(poi) || query,
      address: poi.properties.address ? fmt(s.foundAddress, { a: poi.properties.address }) : '',
      target: targetLabel(route, lang),
      d: distanceText(route.distance_m, lang),
      min,
      minw,
      hazards,
      share,
    });
  }

  describeNearby(radius = 120): string {
    const lang = this.deps.lang();
    const s = S(lang);
    const region = this.deps.region();
    const fix = this.deps.position();
    if (!fix || !region) return s.gpsUnavailable;
    const here: LonLat = [fix.lon, fix.lat];
    const heading = this.deps.engine()?.snapshot().heading ?? fix.heading ?? null;
    const items = nearestFeatures(region.pois, here, radius).slice(0, 4);
    if (!items.length) return fmt(s.nearbyNone, { r: radius });
    const list = items.map(({ f, d }) => {
      const dir = relativeDirection(heading, bearing(here, featurePoint(f))).dir;
      const label = f.properties.name ?? s.categories[f.properties.category] ?? '';
      return fmt(s.nearbyItem, { name: label, d: distanceText(d, lang), dir: heading == null ? '' : s.dir[dir] }).replace(/,\s*$/, '');
    });
    return fmt(s.nearbyList, { list: list.join('; ') });
  }
}
