import { Assistant, type AssistantDeps } from '../src/assistant/assistant';
import { BeaconTracker, parseIBeacon } from '../src/beacons/ibeacon';
import type { Fix, RoutePlan } from '../src/types';
import { freshRegion, STOP_UNIVERMAG } from './helpers';

function b64(bytes: number[]): string {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b = 0, c = 0] = bytes.slice(i, i + 3);
    const n = (a << 16) | (b << 8) | c;
    out += A[(n >> 18) & 63] + A[(n >> 12) & 63] + (i + 1 < bytes.length ? A[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? A[n & 63] : '=');
  }
  return out;
}

const UUID_BYTES = [0xe2, 0xc5, 0x6d, 0xb5, 0xdf, 0xfb, 0x48, 0xd2, 0xb0, 0x60, 0xd0, 0xf5, 0xa7, 0x10, 0x96, 0xe0];

describe('iBeacon support', () => {
  it('parses Android manufacturer data (company id + iBeacon frame)', () => {
    const frame = parseIBeacon(b64([0x4c, 0x00, 0x02, 0x15, ...UUID_BYTES, 0x00, 0x64, 0x00, 0x01, 0xc5]));
    expect(frame).toEqual({ uuid: 'E2C56DB5-DFFB-48D2-B060-D0F5A71096E0', major: 100, minor: 1, txPower: -59 });
  });

  it('rejects non-iBeacon payloads', () => {
    expect(parseIBeacon(b64([0x06, 0x00, 0x01, 0x09, 0x20]))).toBeNull();
    expect(parseIBeacon(null)).toBeNull();
  });

  it('reports beacons when they get closer and respects the cooldown', () => {
    const region = freshRegion();
    let t = 0;
    const tracker = new BeaconTracker(region.beacons, 30_000, () => t);
    const frame = { uuid: 'E2C56DB5-DFFB-48D2-B060-D0F5A71096E0', major: 100, minor: 1, txPower: -59 };
    expect(tracker.sighting(frame, -90, 'demo', 20)).toBeNull(); // far
    const near = tracker.sighting(frame, -70, 'demo', 3);
    expect(near?.proximity).toBe('near');
    expect(near?.beacon.properties.purpose).toBe('entrance');
    t += 1000;
    expect(tracker.sighting(frame, -70, 'demo', 3)).toBeNull(); // same band, cooling down
    const imm = tracker.sighting(frame, -50, 'demo', 0.3);
    expect(imm?.proximity).toBe('immediate');
  });

  it('never treats a real BLE packet as a demo (virtual) beacon', () => {
    const region = freshRegion();
    const tracker = new BeaconTracker(region.beacons);
    const frame = { uuid: 'E2C56DB5-DFFB-48D2-B060-D0F5A71096E0', major: 100, minor: 1, txPower: -59 };
    expect(tracker.sighting(frame, -50, 'ble')).toBeNull();
  });
});

describe('voice destination dialogue', () => {
  function deps(overrides: Partial<AssistantDeps> = {}) {
    const region = freshRegion();
    const spoken: string[] = [];
    const started: RoutePlan[] = [];
    let listens = 0;
    const fix: Fix = { lon: STOP_UNIVERMAG[0], lat: STOP_UNIVERMAG[1], accuracy: 5, timestamp: 0, source: 'gps' };
    const d: AssistantDeps = {
      lang: () => 'ru',
      speak: async (t) => void spoken.push(t),
      listen: () => void listens++,
      autoListen: () => true,
      position: () => fix,
      region: () => region,
      planRoute: async (start, dest, pref) => region.plan(start, dest, pref),
      startNavigation: (r) => void started.push(r),
      stopNavigation: () => undefined,
      engine: () => null,
      whereAmI: async () => 'Вы находитесь на улице Ауельбекова.',
      openScreen: () => undefined,
      sos: () => undefined,
      callHelper: () => undefined,
      changeEntrance: async () => false,
      ...overrides,
    };
    return { d, spoken, started, listens: () => listens };
  }

  it('greets, finds the university, asks for confirmation and starts navigation on "да"', async () => {
    const t = deps();
    const a = new Assistant(t.d);
    await a.greet();
    expect(t.spoken[0]).toBe('Здравствуйте. Куда вам нужно?');
    await a.handle('В университет');
    expect(t.spoken[1]).toMatch(/^Нашёл: .*Уалиханова.*Расстояние до главного входа — \d+ метр\p{L}*\. По доступным данным маршрут занимает около \d+ минут\p{L}*\..* Начать навигацию\?$/u);
    expect(a.state).toBe('confirm_route');
    await a.handle('Да');
    expect(t.started).toHaveLength(1);
    expect(t.started[0].destination.entrance?.entrance_type).toBe('main');
    expect(t.listens()).toBeGreaterThanOrEqual(2);
  });

  it('says it could not recognise the address for unknown speech', async () => {
    const t = deps();
    const a = new Assistant(t.d);
    await a.handle('кхм');
    expect(t.spoken[0]).toBe('Не удалось распознать адрес. Повторите.');
  });

  it('asks for confirmation before voice SOS', async () => {
    let sos = 0;
    const t = deps({ sos: () => void sos++ });
    const a = new Assistant(t.d);
    await a.handle('SOS');
    expect(sos).toBe(0);
    expect(t.spoken[0]).toBe('Отправить SOS? Скажите «да» для отправки.');
    await a.handle('да');
    expect(sos).toBe(1);
  });

  it('reports a GPS problem instead of guessing a position', async () => {
    const t = deps({ position: () => null });
    const a = new Assistant(t.d);
    await a.handle('Отведи меня в аптеку');
    expect(t.spoken[0]).toBe('Геолокация недоступна. Включите определение местоположения.');
  });

  it('describes what is nearby using real POIs', async () => {
    const t = deps();
    const a = new Assistant(t.d);
    await a.handle('Что рядом?');
    expect(t.spoken[0]).toMatch(/^Рядом: /);
  });
});

describe('SOS follow-up', () => {
  it('offers to call the trusted contact and calls on "да"', async () => {
    let calls = 0;
    const region = freshRegion();
    const spoken: string[] = [];
    const a = new Assistant({
      lang: () => 'ru', speak: async (t) => void spoken.push(t), listen: () => undefined, autoListen: () => false,
      position: () => null, region: () => region, planRoute: async () => { throw new Error('unused'); },
      startNavigation: () => undefined, stopNavigation: () => undefined, engine: () => null,
      whereAmI: async () => '', openScreen: () => undefined, sos: () => undefined, callHelper: () => void calls++,
      changeEntrance: async () => false,
    });
    await a.offerCall();
    expect(spoken[0]).toBe('Позвонить доверенному контакту?');
    await a.handle('да');
    expect(calls).toBe(1);
  });
});
