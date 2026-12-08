import { useEffect, useState } from 'react';
import { api } from '../api';
import { BarChart } from '../components/BarChart';

const REPORT_LABEL: Record<string, string> = { construction_barrier: 'Ограждение', pit: 'Яма', closed_passage: 'Закрытый проход', broken_pavement: 'Тротуар', stairs: 'Лестница', other: 'Другое' };

export function Stats() {
  const [days, setDays] = useState(30);
  const [demo, setDemo] = useState(true);
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api(`/stats/overview?days=${days}&include_demo=${demo}`)
      .then(setS)
      .catch((e) => setErr(e.message));
  }, [days, demo]);

  const k = s?.totals ?? {};
  const kpis: [string, string | number][] = [
    ['Маршрутов', k.routes ?? '—'],
    ['Завершено', k.routes_completed ?? '—'],
    ['Предупреждений', k.warnings ?? '—'],
    ['Обнаружено препятствий', k.obstacles_detected ?? '—'],
    ['Сообщений (reports)', k.reports ?? '—'],
    ['Ожидают проверки', k.reports_pending ?? '—'],
    ['SOS', k.sos ?? '—'],
    ['Перестроений', k.reroutes ?? '—'],
    ['Отклонений', k.deviations ?? '—'],
    ['Выбран более безопасный путь', k.safer_routes_chosen ?? '—'],
    ['Среднее время маршрута', k.avg_route_duration_s != null ? (k.avg_route_duration_s < 60 ? '<1 мин' : `${Math.round(k.avg_route_duration_s / 60)} мин`) : '—'],
    ['Активных препятствий', k.active_obstacles ?? '—'],
  ];
  const series = (key: string) => (s?.daily ?? []).map((d: any) => ({ label: d.date, value: d[key] ?? 0 }));

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h1>Статистика</h1>
        <div className="row">
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Период">
            <option value={7}>7 дней</option>
            <option value={30}>30 дней</option>
            <option value={90}>90 дней</option>
          </select>
          <label className="check">
            <input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> Включая демо-данные
          </label>
        </div>
      </div>
      {err ? <div className="error">{err}</div> : null}
      <div className="kpis">
        {kpis.map(([l, v]) => (
          <div key={l} className="card kpi">
            <div className="v">{v}</div>
            <div className="l">{l}</div>
          </div>
        ))}
      </div>
      <div className="charts">
        <BarChart title="Маршруты по дням" data={series('routes')} />
        <BarChart title="Предупреждения по дням" data={series('warnings')} />
        <BarChart title="Перестроения по дням" data={series('reroutes')} />
        <BarChart title="SOS по дням" data={series('sos')} />
        <BarChart title="Сообщения по типам" horizontal data={Object.entries(s?.reports_by_type ?? {}).map(([t, n]) => ({ label: REPORT_LABEL[t] ?? t, value: n as number }))} />
      </div>
    </>
  );
}
