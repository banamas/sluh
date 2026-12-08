// SLUH v2: destination disambiguation, coverage polygon (Lake Kopa embankment), beacon statuses,
// honest SOS wording and deep links.
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

import { Assistant, type AssistantDeps, pickDestination } from '../src/assistant/assistant';
import { BeaconTracker } from '../src/beacons/ibeacon';
import { S } from '../src/i18n';
import { parseSluhUrl } from '../src/session/links';
import type { BeaconProps, Feature, Fix, PoiProps, RoutePlan } from '../src/types';
import { resolveDestination } from '../src/voice/resolver';
import { freshRegion, STOP_UNIVERMAG } from './helpers';

function deps(overrides: Partial<AssistantDeps> = {}) {
  const region = freshRegion();
  const spoken: string[] = [];
  const started: RoutePlan[] = [];
  const choices: any[][] = [];
  const fix: Fix = { lon: STOP_UNIVERMAG[0], lat: STOP_UNIVERMAG[1], accuracy: 5, timestamp: 0, source: 'gps' };
  const d: AssistantDeps = {
    lang: () => 'ru',
    speak: async (t) => void spoken.push(t),
    listen: () => undefined,
    autoListen: () => false,
    position: () => fix,
    region: () => region,
    planRoute: async (start, dest, pref) => region.plan(start, dest, pref),
    startNavigation: (r) => void started.push(r),
    stopNavigation: () => undefined,
    engine: () => null,
    whereAmI: async () => '',
    openScreen: () => undefined,
    sos: () => undefined,
    callHelper: () => undefined,
    changeEntrance: async () => false,
    onChoices: (c) => void choices.push(c),
    ...overrides,
  };
  return { d, spoken, started, choices, region };
}

function poi(id: number, name: string, category: string, lon: number, lat: number): Feature<PoiProps> {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: { id, name, category, name_kk: null, name_en: null, aliases: [], address: null, building_id: null, type: 'poi', description: null, risk_level: 'none', source: 'osm', is_demo: false, active: true, accessibility: {}, layer: 'pois', updated_at: '' },
  };
}

describe('destination disambiguation', () => {
  it('asks to choose between different places with equal evidence and accepts "второй"', async () => {
    const t = deps();
    const pois = t.region.bundle.layers.pois.features;
    // Invented names (no such place in OSM): since v3 the centre has a real pharmacy named exactly
    // «Здоровье», which rightly wins over partial matches, so the test uses its own pair.
    pois.push(poi(-1, 'Аптека Жасмин', 'pharmacy', 69.3740, 53.2830), poi(-2, 'Жасмин плюс', 'pharmacy', 69.3700, 53.2840));
    const a = new Assistant(t.d);
    await a.handle('Мне нужно в жасмин');
    expect(a.state).toBe('choose_destination');
    expect(t.spoken[0]).toMatch(/^Нашёл несколько подходящих мест: 1 — .*; 2 — .*\. Скажите номер или название\.$/);
    expect(t.choices.at(-1)).toHaveLength(2);
    const second = t.choices.at(-1)![1].name;
    await a.handle('второй');
    expect(a.state).toBe('confirm_route');
    expect(a.pendingRoute?.destination.name).toBe(second);
    expect(t.spoken.at(-1)).toMatch(/Начать навигацию\?$/);
  });

  it('does not ask when the spoken category settles it ("университет" vs the bus stop "Университет")', async () => {
    const t = deps();
    const cands = resolveDestination(t.region.pois, 'университет', 'university', STOP_UNIVERMAG, false);
    const r = pickDestination(cands, 'university', false);
    expect(r.pick?.poi.properties.category).toBe('university');
  });

  it('"ближайшая аптека" is not ambiguous: the nearest one wins', () => {
    const t = deps();
    const cands = resolveDestination(t.region.pois, 'аптека', 'pharmacy', STOP_UNIVERMAG, true);
    expect(pickDestination(cands, 'pharmacy', true).pick).toBeTruthy();
  });

  it('never invents an address: asks to clarify when nothing matches', async () => {
    const t = deps();
    const a = new Assistant(t.d);
    await a.handle('Мне нужно в центр помощи незрячим');
    expect(t.spoken[0]).toBe('Не нашёл «центр помощи незрячим» в зоне покрытия SLUH. Уточните название или адрес.');
    expect(a.state).toBe('awaiting_destination');
  });

  it('cancelling a choice returns to waiting for a destination', async () => {
    const t = deps();
    t.region.bundle.layers.pois.features.push(poi(-1, 'Кафе Ромашка', 'cafe', 69.374, 53.283), poi(-2, 'Ромашка', 'cafe', 69.372, 53.284));
    const a = new Assistant(t.d);
    await a.handle('Мне нужно в ромашку');
    expect(a.state).toBe('choose_destination');
    await a.handle('отмена');
    expect(a.state).toBe('awaiting_destination');
  });

  it('confirmation names the trusted contact who will be notified', async () => {
    const t = deps({ routeWatchers: () => ['Ержан'] });
    const a = new Assistant(t.d);
    await a.handle('В университет');
    expect(t.spoken[0]).toContain('Ержан получит уведомление о начале маршрута.');
  });
});

describe('coverage polygon v3 (University + Lake Kopa embankment + centre + Bolashak)', () => {
  const region = freshRegion();
  it('bundle carries the exact boundary', () => {
    expect(region.region.boundary?.type).toMatch(/Polygon/);
    expect(region.region.dataset_version).toMatch(/^v3/);
  });
  it('the city centre and «Болашак сарайы» are covered and the palace is found by name', () => {
    expect(region.inCoverage([69.3829, 53.2857])).toBe(true); // regional akimat
    expect(region.inCoverage([69.3923628, 53.2888292])).toBe(true); // ЦОН №1
    expect(region.inCoverage([69.3813, 53.313])).toBe(true); // Болашак сарайы
    expect(region.inCoverage([69.4223, 53.2885])).toBe(false); // railway station: not in v3
    const palace = region.pois.find((p) => p.properties.name === 'Болашак сарайы')!;
    expect(palace.properties.category).toBe('community_centre');
    const r = region.plan([69.37935, 53.29845], { poi_id: palace.properties.id });
    expect(r.distance_m).toBeGreaterThan(1200);
    expect(r.distance_m).toBeLessThan(3000);
  });
  it('the embankment footway "Жагалау" is inside, the lake is outside', () => {
    expect(region.inCoverage([69.37935, 53.29845])).toBe(true);
    expect(region.inCoverage([69.362, 53.3005])).toBe(false); // inside the bbox, but water
    expect(region.inCoverage(STOP_UNIVERMAG)).toBe(true);
    expect(region.inCoverage([69.30, 53.25])).toBe(false);
  });
  it('routes offline from the embankment to the university', () => {
    const uni = region.pois.find((p) => (p.properties.aliases ?? []).includes('университет'))!;
    const r = region.plan([69.37935, 53.29845], { poi_id: uni.properties.id });
    expect(r.distance_m).toBeGreaterThan(1500);
    expect(r.distance_m).toBeLessThan(3500);
  });
});

describe('beacon statuses', () => {
  const base = (status: BeaconProps['installation_status'], minor: number, is_demo = false): Feature<BeaconProps> => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [69.37, 53.28] },
    properties: { id: minor, uuid: 'E2C56DB5-DFFB-48D2-B060-D0F5A71096E0', major: 1, minor, tx_power: -59, zone: null, purpose: 'entrance', entrance_id: null, poi_id: null, announcement: null, announcement_kk: null, announcement_en: null, installation_status: status, type: 'ibeacon', name: `b${minor}`, description: null, risk_level: 'none', source: 'admin', is_demo, active: true, accessibility: {}, layer: 'beacons', updated_at: '' },
  });
  const frame = (minor: number) => ({ uuid: 'E2C56DB5-DFFB-48D2-B060-D0F5A71096E0', major: 1, minor, txPower: -59 });

  it('a real BLE scan only matches installed or verified beacons', () => {
    const tr = new BeaconTracker([base('installed', 1), base('verified', 2), base('planned', 3), base('virtual_demo', 4, true), base('inactive', 5)]);
    expect(tr.sighting(frame(1), -55, 'ble')).not.toBeNull();
    expect(tr.sighting(frame(2), -55, 'ble')).not.toBeNull();
    expect(tr.sighting(frame(3), -55, 'ble')).toBeNull();
    expect(tr.sighting(frame(4), -55, 'ble')).toBeNull();
    expect(tr.sighting(frame(5), -55, 'ble')).toBeNull();
  });

  it('virtual demo beacons fire only from the Demo Mode simulator', () => {
    const tr = new BeaconTracker([base('virtual_demo', 4, true)]);
    expect(tr.sighting(frame(4), -60, 'demo', 2)).not.toBeNull();
  });
});

describe('honest SOS wording', () => {
  const s = S('ru');
  it('never says "delivered" before a helper confirmed it', () => {
    const { sosStatusText } = require('../src/screens/SosScreen');
    const base = { at: Date.now(), signedIn: true, serverAccepted: true, helperReached: false, pushSent: true, serverDelivered: true, caregiversLinked: 1, queued: false, deliveryText: null, sosId: 1, smsOpened: false, smsResult: null, position: null, mapUrl: null, error: null };
    expect(sosStatusText(base, s)).toBe(`${s.sosAccepted} ${s.sosPushSent}`);
    expect(sosStatusText({ ...base, helperReached: true }, s)).toBe(s.sosSentOnline);
    expect(sosStatusText({ ...base, serverAccepted: false, queued: true }, s)).toBe(s.sosQueued);
    expect(s.sosPushSent).toContain('Подтверждения пока нет');
    // Without an account nothing reached the server: never "sent", never "server unavailable".
    expect(sosStatusText({ ...base, signedIn: false, serverAccepted: false, pushSent: false }, s)).toBe(s.sosNotSignedIn);
  });
});

describe('deep links for shortcuts, Siri and invites', () => {
  it.each([
    ['sluh://listen', { action: 'listen' }],
    ['sluh://where', { action: 'where' }],
    ['sluh://sos', { action: 'sos' }],
    ['exp://192.168.1.5:8081/--/listen', { action: 'listen' }],
    ['sluh://invite/abcd2345', { action: 'invite', code: 'ABCD2345' }],
    ['https://cabinet.example/caregiver?invite=ABCD-2345', { action: 'invite', code: 'ABCD-2345' }],
    ['https://sluh.example/?action=listen', { action: 'listen' }],
    ['sluh://repeat', { action: 'repeat' }],
    ['sluh://route', { action: 'route', to: null }],
    ['sluh://route?to=%D0%B0%D0%BF%D1%82%D0%B5%D0%BA%D0%B0', { action: 'route', to: 'аптека' }],
    ['sluh://route?to=Kokshetau+University', { action: 'route', to: 'Kokshetau University' }],
    ['https://sluh.example/?action=route&to=%D0%B2%D0%BE%D0%BA%D0%B7%D0%B0%D0%BB', { action: 'route', to: 'вокзал' }],
    ['sluh://route?to=%0A%0D', { action: 'route', to: null }],
    ['sluh://route?to=%E0%A4%A', { action: 'route', to: null }],
    ['sluh://unknown', null],
    ['sluh://invite/', null],
  ])('%s', (url, expected) => {
    expect(parseSluhUrl(url)).toEqual(expected);
  });
});

describe('route link text is bounded', () => {
  it('cuts Shortcuts input to one line of 120 characters', () => {
    const long = encodeURIComponent('а'.repeat(500));
    const link = parseSluhUrl(`sluh://route?to=${long}`) as { action: 'route'; to: string };
    expect(link.to.length).toBe(120);
  });
});

describe('voice: AQMOLA POWER venue', () => {
  it('"Отведи меня в Болашак" names the palace and asks to confirm (the «Болашақ» hospital matches only partly)', async () => {
    const t = deps();
    const a = new Assistant(t.d);
    await a.handle('Отведи меня в Болашак');
    expect(a.state).toBe('confirm_route');
    expect(a.pendingRoute?.destination.name).toBe('Болашак сарайы');
    expect(t.spoken.at(-1)).toMatch(/^Нашёл: Болашак сарайы[\s\S]*Начать навигацию\?$/);
  });

  it('"Отведи меня во дворец Болашак" goes straight to the palace', async () => {
    const t = deps();
    const a = new Assistant(t.d);
    await a.handle('Отведи меня во дворец Болашак');
    expect(a.state).toBe('confirm_route');
    expect(a.pendingRoute?.destination.name).toBe('Болашак сарайы');
    expect(t.spoken.at(-1)).toMatch(/Начать навигацию\?$/);
  });
});
