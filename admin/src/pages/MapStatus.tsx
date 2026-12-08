// "Состояние карты SLUH": real coverage, object counts, beacons by status, verified accessibility data.
// Ordinary map objects and objects verified on site are shown in separate blocks and never summed.
import type { Map as MlMap } from 'maplibre-gl';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { MapBase, setData } from '../components/MapBase';
import { BEACON_STATUS_LABEL } from '../layers';

const km2 = (a?: { km2: number; m2: number } | null) => (a ? `${a.km2.toFixed(4)} км²` : '—');
const m2 = (a?: { m2: number } | null) => (a ? `${Math.round(a.m2).toLocaleString('ru-RU')} м²` : '');
const n = (v: number | null | undefined) => (v == null ? '—' : v.toLocaleString('ru-RU'));
const date = (v?: string | null) => (v ? new Date(v).toLocaleDateString('ru-RU') : '—');

function Kpi({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="card kpi">
      <div className="v">{value}</div>
      <div className="l">{label}</div>
      {sub ? <div className="muted" style={{ fontSize: 12 }}>{sub}</div> : null}
    </div>
  );
}

const APPROACH_LABEL: Record<string, string> = { entrance: 'Входы в здания', bus_stop: 'Остановки', crossing_point: 'Переходы' };

function Table({ rows }: { rows: [string, string | number, string?][] }) {
  return (
    <table>
      <tbody>
        {rows.map(([k, v, note]) => (
          <tr key={k}>
            <th scope="row" style={{ width: '55%' }}>
              {k}
            </th>
            <td style={{ fontVariantNumeric: 'tabular-nums' }}>
              {v}
              {note ? <div className="muted" style={{ fontSize: 12 }}>{note}</div> : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function MapStatus() {
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const mapRef = useRef<MlMap | null>(null);

  useEffect(() => {
    api('/admin/map/status').then(setS).catch((e) => setErr(e.message));
  }, []);

  useEffect(() => {
    const m = mapRef.current;
    if (!m || !s) return;
    const zones = s.coverage.zones ?? {};
    setData(m, 'cov', s.coverage.boundary ? { type: 'Feature', geometry: s.coverage.boundary, properties: {} } : null);
    setData(m, 'prev', zones.previous?.geometry ? { type: 'Feature', geometry: zones.previous.geometry, properties: {} } : null);
    setData(m, 'emb', zones.embankment?.geometry ? { type: 'Feature', geometry: zones.embankment.geometry, properties: {} } : null);
    setData(m, 'centre', zones.centre?.geometry ? { type: 'Feature', geometry: zones.centre.geometry, properties: {} } : null);
    const ring: [number, number][] = (s.coverage.boundary?.type === 'Polygon' ? s.coverage.boundary.coordinates[0] : s.coverage.boundary?.coordinates?.flat(1)[0]) ?? [];
    if (ring.length) {
      const xs = ring.map((p) => p[0]);
      const ys = ring.map((p) => p[1]);
      m.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: 20, duration: 0 });
    }
  }, [s]);

  const onReady = (m: MlMap) => {
    mapRef.current = m;
    m.addSource('net', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    m.addLayer({ id: 'net', type: 'line', source: 'net', paint: { 'line-color': '#7cc2ff', 'line-width': 1.2, 'line-opacity': 0.8 } });
    void api('/map/layers/path_segments').then((fc) => setData(m, 'net', fc));
    for (const [id, color, dash] of [
      ['emb', '#3ddc97', null],
      ['centre', '#c58cff', null],
      ['prev', '#aeb9c6', [2, 2]],
      ['cov', '#ffc93c', null],
    ] as const) {
      m.addSource(id, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      if (id !== 'prev') m.addLayer({ id: `${id}-fill`, type: 'fill', source: id, paint: { 'fill-color': color, 'fill-opacity': id === 'cov' ? 0.08 : 0.22 } });
      m.addLayer({ id: `${id}-line`, type: 'line', source: id, paint: { 'line-color': color, 'line-width': id === 'cov' ? 3 : 2, ...(dash ? { 'line-dasharray': dash as any } : {}) } });
    }
    setS((x: any) => (x ? { ...x } : x));
  };

  if (err) return <div className="error">{err}</div>;
  const c = s?.coverage;
  const mo = s?.map_objects ?? {};
  const hz = s?.hazards ?? {};
  const b = s?.beacons ?? {};
  const v = s?.verified_accessibility;
  const net = s?.network;
  const conn = net?.connectivity;
  const topo = net?.topology;
  const prev = c?.previous;
  const inc = prev && c ? c.area.m2 - prev.area.m2 : null;

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h1>Состояние карты SLUH</h1>
        <span className="muted" style={{ fontSize: 13 }}>
          {s ? `${s.region.name} · датасет ${s.region.dataset_version ?? '—'} · расчёт ${new Date(s.computed_at).toLocaleString('ru-RU')}` : 'Загрузка…'}
        </span>
      </div>
      {s ? (
        <>
          <div className="kpis">
            <Kpi label="Площадь покрытия" value={km2(c.area)} sub={`${m2(c.area)} · геодезическая, WGS 84`} />
            {prev ? <Kpi label={`До расширения (${String(prev.dataset_version ?? '').split('-')[0] || 'пред. версия'})`} value={km2(prev.area)} sub={inc != null ? `прирост +${(inc / 1e6).toFixed(4)} км² (+${((100 * inc) / prev.area.m2).toFixed(1)} %)` : ''} /> : null}
            <Kpi label="Суша / вода" value={`${c.land_area?.km2.toFixed(3)} / ${c.water_area?.km2.toFixed(3)}`} sub="км², вода — оз. Копа по OSM" />
            <Kpi label="Пешеходная сеть" value={`${(net.length_m / 1000).toFixed(1)} км`} sub={conn ? `связность: ${(conn.main_component_share * 100).toFixed(1)} % в основной компоненте` : ''} />
            <Kpi label="Объектов на карте (OSM)" value={n(mo.buildings + mo.pois + mo.entrances)} sub="здания + POI + входы" />
            <Kpi label="Входов" value={n(mo.entrances)} sub={`OSM ${mo.entrances_osm}, демо ${mo.entrances_demo}`} />
            <Kpi label="Маячков физических" value={n(b.physical_total)} sub={`план ${b.planned} · виртуальных ${b.virtual_demo}`} />
            <Kpi label="Активных препятствий" value={n(hz.obstacles_active)} sub={`реальных ${hz.obstacles_active_real}, демо ${hz.obstacles_active_demo}`} />
            <Kpi label="Маршрутов в базе" value={n(s.routes.total)} sub={`завершено ${s.routes.completed}, демо ${s.routes.demo}`} />
            <Kpi label="Проверено на месте" value={n(v.total)} sub="accessibility-объектов (отдельно от карты)" />
          </div>
          <div className="grid2" style={{ flex: 'none' }}>
            <div style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
              <MapBase center={[69.3715, 53.2895]} onReady={onReady} />
              <div className="legend">
                <span>
                  <i style={{ background: '#ffc93c' }} />
                  граница покрытия {c.boundary_kind === 'polygon' ? '(многоугольник)' : '(прямоугольник)'}
                </span>
                <span>
                  <i style={{ background: '#aeb9c6' }} />
                  зона до расширения{prev?.dataset_version ? ` (${String(prev.dataset_version).split('-')[0]})` : ''}
                </span>
                <span>
                  <i style={{ background: '#3ddc97' }} />
                  набережная оз. Копа
                </span>
                <span>
                  <i style={{ background: '#c58cff' }} />
                  центр, пр. Назарбаева и «Болашак сарайы» (v3)
                </span>
                <span>
                  <i style={{ background: '#7cc2ff' }} />
                  пешеходная сеть (данные маршрутизации)
                </span>
              </div>
            </div>
            <div className="panel">
              <div className="card">
                <h2>Источник и даты</h2>
                <Table
                  rows={[
                    ['Источник', 'OpenStreetMap (ODbL)', s.region.attribution],
                    ['Снимок данных OSM', date(s.region.data_updated_at)],
                    ['Последняя правка в данных OSM', date(c.latest_osm_edit)],
                    ['Последнее изменение объектов в SLUH', date(s.region.last_object_change)],
                    ['Версия данных (для синхронизации)', s.region.data_version],
                    ...(c.extracts ?? []).map((e: any) => [`Выгрузка ${e.file}`, `${e.downloaded_at ?? '—'}`, e.area] as [string, string, string]),
                  ]}
                />
              </div>
              <div className="card">
                <h2>Границы пилотной зоны</h2>
                <Table
                  rows={[
                    ['Тип границы', c.boundary_kind === 'polygon' ? 'многоугольник (boundary.geojson)' : 'прямоугольник'],
                    ...Object.entries(c.zones ?? {}).map(([k, z]: [string, any]) => [z.name ?? k, km2(z.area), m2(z.area)] as [string, string, string]),
                  ]}
                />
              </div>
            </div>
          </div>
          <div className="charts">
            <div className="card">
              <h2>Картографические объекты (OSM и демо)</h2>
              <Table
                rows={[
                  ['Здания', n(mo.buildings), `с адресом: ${n(mo.buildings_with_address)}`],
                  ['Входы', n(mo.entrances)],
                  ['Тротуары (сегменты)', n(mo.sidewalks)],
                  ['Прочие пешеходные дорожки', n(mo.footways)],
                  ['Переходы (линии / точки)', `${n(mo.crossings)} / ${n(mo.crossing_points)}`, `со светофором: ${n(mo.crossings_with_signals)}`],
                  ['Остановки', n(mo.bus_stops)],
                  ['POI', n(mo.pois)],
                  ['Лестницы', n(mo.stairs)],
                  ['Пандусы', n(mo.ramps)],
                  ['Скамейки', n(mo.benches)],
                  ['Участки проезжей части в сети', n(mo.road_segments)],
                ]}
              />
            </div>
            <div className="card">
              <h2>Препятствия и зоны</h2>
              <Table
                rows={[
                  ['Активные препятствия', n(hz.obstacles_active), `реальные: ${hz.obstacles_active_real}, демо: ${hz.obstacles_active_demo}`],
                  ['Истёкшие препятствия', n(hz.obstacles_expired)],
                  ['Всего препятствий в базе', n(hz.obstacles_total)],
                  ['Опасные зоны', n(hz.danger_zones)],
                  ['Безопасные зоны', n(hz.safe_zones)],
                ]}
              />
            </div>
            <div className="card">
              <h2>Маячки по статусам</h2>
              <Table
                rows={[
                  ...['planned', 'map_checked', 'virtual_demo', 'installed', 'verified', 'inactive'].map((k) => [BEACON_STATUS_LABEL[k], n(b[k])] as [string, string]),
                  ['Выключены администратором', n(b.switched_off)],
                ]}
              />
              <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                Числа не суммируются: «запланирован», «проверен на карте» и «виртуальный» — не радиопередатчики. Физические — только «установлен» и «проверен на месте».
              </div>
            </div>
            <div className="card">
              <h2>Проверенные accessibility-данные</h2>
              <Table rows={Object.entries(v.by_layer).map(([k, val]) => [s.labels[k] ?? k, n(val as number)] as [string, string])} />
              <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                Доля территории с проверенными данными: {v.territory_share == null ? 'не вычисляется' : `${(v.territory_share * 100).toFixed(1)} %`}. {v.territory_share_note}
              </div>
              <div style={{ marginTop: 6 }}>
                Пешеходная сеть с OSM-атрибутами доступности: <strong>{net.with_osm_accessibility_tags_share != null ? `${(net.with_osm_accessibility_tags_share * 100).toFixed(1)} %` : '—'}</strong> длины
                <div className="muted" style={{ fontSize: 12 }}>покрытие, освещение, тактильная плитка, ширина, уклон и т. п. — теги OSM, не полевая проверка</div>
              </div>
            </div>
            {conn ? (
              <div className="card">
                <h2>Связность пешеходного графа</h2>
                <Table
                  rows={[
                    ['Компонент связности', n(conn.components)],
                    ['Доля сети в основной компоненте', `${(conn.main_component_share * 100).toFixed(1)} %`],
                    ['Изолированные фрагменты', `${n(conn.isolated_fragments)} (${n(Math.round(conn.isolated_length_m))} м)`],
                    ...conn.largest_isolated.map((f: any, i: number) => [`Фрагмент ${i + 1}`, `${Math.round(f.length_m)} м`, `${f.lat}, ${f.lon}`] as [string, string, string]),
                  ]}
                />
              </div>
            ) : null}
            {topo ? (
              <div className="card">
                <h2>Возможные разрывы сети</h2>
                <Table
                  rows={[
                    ['Кандидатов в разрывы', n(topo.gaps.total), 'тупик ближе 60 м к другому участку, но по сети до него больше 200 м'],
                    ['— вероятно, пропущен общий узел (≤ 15 м)', n(topo.gaps.probable_missing_junction)],
                    ['— не связаны вообще', n(topo.gaps.not_connected)],
                    ...topo.gaps.top.map(
                      (g: any, i: number) =>
                        [
                          `${i + 1}. ${g.dead_end.ref ?? g.dead_end.type} → ${g.near.ref ?? g.near.type}`,
                          `зазор ${g.gap_m} м · ${g.walk_m == null ? (g.kind === 'not_connected' ? 'не связаны' : 'обход > 5 км') : `обход ${n(g.walk_m)} м`}`,
                          `${g.lat}, ${g.lon}${g.near.street ? ` · ${g.near.street}` : ''}`,
                        ] as [string, string, string],
                    ),
                  ]}
                />
                <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                  Разрывы не соединяются автоматически: это может быть забор, бордюр или вода. Проверьте на месте и добавьте участок в OSM или на вкладке «Карта и объекты» с отметкой «Проверено на месте».
                </div>
                <h2 style={{ marginTop: 12 }}>Подходы к объектам</h2>
                <Table
                  rows={Object.entries(topo.approaches).map(
                    ([k, r]: [string, any]) =>
                      [
                        APPROACH_LABEL[k] ?? k,
                        `${n(r.near)} из ${n(r.total)} ближе 15 м к сети`,
                        r.far || r.unreachable ? `15–40 м: ${r.far}; дальше 40 м: ${r.unreachable}` : '',
                      ] as [string, string, string],
                  )}
                />
              </div>
            ) : null}
          </div>
          <div className="card muted" style={{ fontSize: 13 }}>
            Полный отчёт с проверками качества — <code>SLUH_MAP_AUDIT.md</code> в корне репозитория (генерируется командой <code>python -m app.scripts.map_audit --db</code>).
          </div>
        </>
      ) : null}
    </>
  );
}
