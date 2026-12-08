// Wording for the helper cabinet: short, human, always with the real age of the data.

export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(Math.round(n));
  if (a % 10 === 1 && a % 100 !== 11) return one;
  if (a % 10 >= 2 && a % 10 <= 4 && !(a % 100 >= 12 && a % 100 <= 14)) return few;
  return many;
}

/** "только что", "2 минуты назад", "1 ч 5 мин назад". */
export function ago(sec: number): string {
  if (sec < 20) return 'только что';
  if (sec < 60) return `${Math.round(sec)} с назад`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} ${plural(m, 'минуту', 'минуты', 'минут')} назад`;
  const h = Math.floor(m / 60);
  return `${h} ч ${m % 60} мин назад`;
}

export const time = (v?: string | null) => (v ? new Date(v).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '—');

export function dayLabel(v: string): string {
  const d = new Date(v);
  const today = new Date();
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Сегодня';
  if (d.toDateString() === y.toDateString()) return 'Вчера';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
}

export function meters(m?: number | null): string {
  if (m == null) return '—';
  if (m < 1000) return `${Math.round(m / 10) * 10 || Math.round(m)} м`;
  return `${(m / 1000).toFixed(1).replace('.', ',')} км`;
}

export function initials(name?: string | null): string {
  const parts = (name ?? '?').replace(/\(.*?\)/g, '').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
}

/** First name only for headings: "Айгерим (демо-пользователь)" -> "Айгерим". */
export const shortName = (name?: string | null) => (name ?? '').replace(/\(.*?\)/g, '').trim().split(/\s+/)[0] || name || '';

export type Fresh = { state: 'live' | 'recent' | 'stale' | 'paused' | 'none'; text: string; short: string; age: number | null };

/** Freshness from the fix time itself, recomputed on the client every few seconds. */
export function freshness(u: any, now: number): Fresh {
  if (u.permissions?.location === false) return { state: 'paused', text: 'Местоположение вам не передаётся', short: 'не передаётся', age: null };
  if (u.sharing_paused) return { state: 'paused', text: 'Передача местоположения выключена пользователем', short: 'передача на паузе', age: null };
  const at = u.location?.updated_at ? Date.parse(u.location.updated_at) : null;
  if (!at) return { state: 'none', text: 'Местоположение ещё не передавалось', short: 'нет данных', age: null };
  const age = Math.max(0, (now - at) / 1000);
  const state = age <= 30 ? 'live' : age <= 120 ? 'recent' : 'stale';
  const short = state === 'live' ? 'на связи' : state === 'recent' ? 'недавно' : 'данные устарели';
  return { state, text: `Обновлено ${ago(age)}`, short, age };
}

/** What the person is doing, in one line, for the big status card. */
export function statusLine(u: any): { tone: 'ok' | 'go' | 'sos' | 'off'; title: string } {
  if (u.active_sos || u.nav_status === 'sos') return { tone: 'sos', title: 'Подан сигнал SOS' };
  const dest = u.active_route?.destination?.name;
  switch (u.nav_status) {
    case 'navigating':
      return { tone: 'go', title: dest ? `Идёт в «${dest}»` : 'Идёт по маршруту' };
    case 'last_meters':
      return { tone: 'go', title: dest ? `Последние метры до «${dest}»` : 'Последние метры до входа' };
    case 'arrived':
      return { tone: 'ok', title: dest ? `На месте: «${dest}»` : 'На месте' };
    default:
      // The phone has not reported a status yet, but the route was never finished.
      if (u.active_route) return { tone: 'go', title: dest ? `Маршрут в «${dest}» не завершён` : 'Маршрут не завершён' };
      return { tone: 'off', title: 'Сейчас не в пути' };
  }
}

export const EVENT_KIND: Record<string, { icon: 'alert' | 'play' | 'flag' | 'stop' | 'clock' | 'check' | 'bell'; cls: string }> = {
  sos: { icon: 'alert', cls: 'sos' },
  sos_acknowledged: { icon: 'check', cls: 'arrive' },
  route_started: { icon: 'play', cls: 'start' },
  arrived: { icon: 'flag', cls: 'arrive' },
  route_cancelled: { icon: 'stop', cls: '' },
  location_stale: { icon: 'clock', cls: 'stale' },
};
