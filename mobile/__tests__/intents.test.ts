import { parseIntent } from '../src/voice/intents';
import { resolveDestination } from '../src/voice/resolver';
import { freshRegion, STOP_UNIVERMAG } from './helpers';

describe('voice command understanding', () => {
  it.each([
    ['Отведи меня в университет', 'университет', 'university'],
    ['Мне нужно в аптеку', 'аптеку', 'pharmacy'],
    ['найди ближайший магазин', 'магазин', 'shop'],
    ['Take me to the university', 'university', 'university'],
    ['мені университетке апар', 'мені университетке апар', 'university'],
  ])('"%s" -> navigate', (text, query, category) => {
    const i = parseIntent(text);
    expect(i.type).toBe('navigate');
    if (i.type === 'navigate') {
      expect(i.category).toBe(category);
      expect(i.query.length).toBeGreaterThan(0);
      if (!text.startsWith('мені')) expect(i.query).toBe(query);
    }
  });

  it('marks "nearest" requests', () => {
    const i = parseIntent('Найди ближайшую аптеку');
    expect(i).toMatchObject({ type: 'navigate', category: 'pharmacy', nearest: true });
  });

  it.each([
    ['Где я нахожусь?', 'where_am_i'],
    ['Что находится рядом?', 'nearby'],
    ['Повтори', 'repeat'],
    ['Следующий поворот', 'next_turn'],
    ['Останови навигацию', 'stop'],
    ['SOS', 'sos'],
    ['Позвони помощнику', 'call_helper'],
    ['Опиши окружение', 'describe'],
    ['Что передо мной', 'describe'],
    ['Куда мне идти?', 'where_to_go'],
    ['мен қайдамын', 'where_am_i'],
    ['where am I', 'where_am_i'],
  ])('"%s" -> %s', (text, type) => {
    expect(parseIntent(text).type).toBe(type);
  });

  it('does not confuse "bus stop" with "stop"', () => {
    expect(parseIntent('take me to the bus stop').type).toBe('navigate');
  });

  it('understands entrance selection and confirmations', () => {
    expect(parseIntent('главный вход')).toEqual({ type: 'entrance', which: 'main' });
    expect(parseIntent('боковой вход')).toEqual({ type: 'entrance', which: 'side' });
    expect(parseIntent('да', { awaitingConfirmation: true }).type).toBe('yes');
    expect(parseIntent('иә', { awaitingConfirmation: true }).type).toBe('yes');
    expect(parseIntent('нет', { awaitingConfirmation: true }).type).toBe('no');
  });

  it('treats a bare place name as a destination when SLUH asked "Куда направляемся?"', () => {
    expect(parseIntent('В университет', { awaitingDestination: true })).toMatchObject({ type: 'navigate', category: 'university' });
  });

  it('returns unknown for gibberish', () => {
    expect(parseIntent('бла бла').type).toBe('unknown');
  });
});

describe('destination resolution', () => {
  const region = freshRegion();

  it('"университет" resolves to the university, not the bus stop named "Университет"', () => {
    const c = resolveDestination(region.pois, 'университет', 'university', STOP_UNIVERMAG);
    expect(c[0].poi.properties.category).toBe('university');
    expect(c[0].poi.properties.aliases).toContain('университет');
  });

  it('"ближайшая аптека" returns pharmacies sorted by distance', () => {
    const c = resolveDestination(region.pois, 'аптека', 'pharmacy', STOP_UNIVERMAG, true);
    const ph = c.filter((x) => x.poi.properties.category === 'pharmacy');
    expect(ph.length).toBeGreaterThan(2);
    expect(c[0].poi.properties.category).toBe('pharmacy');
    const d = ph.map((x) => x.distance!);
    expect([...d].sort((a, b) => a - b)).toEqual(d);
  });

  it('finds a named place with a typo-tolerant match', () => {
    const c = resolveDestination(region.pois, 'уалиханова', null, STOP_UNIVERMAG);
    expect(c[0].poi.properties.category).toBe('university');
  });
});
