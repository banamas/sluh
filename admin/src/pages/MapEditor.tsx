// Visual editor for the safety layer: add / move / edit / disable / delete obstacles, entrances,
// beacons, zones and POIs directly on the map, plus a route preview to check the safety router.
import type { Map as MlMap } from 'maplibre-gl';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, del, type Feature, type FeatureCollection, post, put } from '../api';
import { MapBase, setData } from '../components/MapBase';
import { type FieldDef, LAYERS, layerById, RISK, RISK_LABEL, TYPE_LABEL } from '../layers';

type Mode = { kind: 'idle' } | { kind: 'add'; layer: string; geom: 'Point' | 'LineString' | 'Polygon'; pts: [number, number][] } | { kind: 'move'; feature: Feature } | { kind: 'route'; pts: [number, number][] };

interface Draft {
  layer: string;
  id?: number;
  geometry: { type: string; coordinates: any };
  type: string;
  name: string;
  description: string;
  risk_level: string;
  active: boolean;
  is_demo: boolean;
  verified: boolean;
  verifiedAt?: string | null;
  attributes: Record<string, any>;
}

const CENTER: [number, number] = [69.3712, 53.2835];

export function MapEditor() {
  const mapRef = useRef<MlMap | null>(null);
  const [data, setLayerData] = useState<Record<string, FeatureCollection>>({});
  const [visible, setVisible] = useState<Record<string, boolean>>(Object.fromEntries(LAYERS.map((l) => [l.id, l.id !== 'pois' && l.id !== 'street_features'])));
  const [mode, setMode] = useState<Mode>({ kind: 'idle' });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [route, setRoute] = useState<any>(null);

  const load = useCallback(async () => {
    const out: Record<string, FeatureCollection> = {};
    await Promise.all(LAYERS.map(async (l) => (out[l.id] = await api<FeatureCollection>(`/admin/${l.id}`))));
    setLayerData(out);
  }, []);

  useEffect(() => {
    void load().catch((e) => setMsg(e.message));
  }, [load]);

  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;
    for (const l of LAYERS) setData(m, l.id, visible[l.id] ? data[l.id] : null);
  }, [data, visible]);

  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;
    const pts = mode.kind === 'add' || mode.kind === 'route' ? mode.pts : [];
    setData(m, 'sketch', { type: 'FeatureCollection', features: [...pts.map((c) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: {} })), ...(pts.length > 1 ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: pts }, properties: {} }] : [])] });
  }, [mode]);

  useEffect(() => {
    setData(mapRef.current, 'route', route ? { type: 'Feature', geometry: route.geometry, properties: {} } : null);
  }, [route]);

  const onReady = (m: MlMap) => {
    mapRef.current = m;
    m.addSource('paths', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    m.addLayer({ id: 'paths', type: 'line', source: 'paths', paint: { 'line-color': ['match', ['get', 'type'], 'crosswalk', '#ffffff', 'road_main', '#5b6675', '#8fa3b8'], 'line-width': 1.5, 'line-opacity': 0.7 } });
    void api('/map/layers/path_segments').then((fc) => setData(m, 'paths', fc));
    m.addSource('coverage', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    m.addLayer({ id: 'coverage', type: 'line', source: 'coverage', paint: { 'line-color': '#ffc93c', 'line-width': 2, 'line-dasharray': [3, 2] } });
    void api<any[]>('/map/regions').then((rs) => {
      const b = rs[0]?.boundary;
      if (b) setData(m, 'coverage', { type: 'Feature', geometry: b, properties: {} });
    });
    m.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    m.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffc93c', 'line-width': 6 } });
    for (const l of LAYERS) {
      m.addSource(l.id, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      const opacity = ['case', ['==', ['get', 'active'], false], 0.35, 1] as any;
      if (l.geometry.includes('Polygon')) {
        m.addLayer({ id: `${l.id}-fill`, type: 'fill', source: l.id, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': l.color, 'fill-opacity': 0.25 } });
        m.addLayer({ id: `${l.id}-outline`, type: 'line', source: l.id, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'line-color': l.color, 'line-width': 2, 'line-opacity': opacity } });
      }
      if (l.geometry.includes('LineString')) m.addLayer({ id: `${l.id}-line`, type: 'line', source: l.id, filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': l.color, 'line-width': 5, 'line-opacity': opacity } });
      m.addLayer({
        id: `${l.id}-pt`,
        type: 'circle',
        source: l.id,
        filter: ['==', ['geometry-type'], 'Point'],
        paint: { 'circle-radius': l.id === 'pois' ? 4 : 8, 'circle-color': l.color, 'circle-opacity': opacity, 'circle-stroke-width': ['case', ['==', ['get', 'is_demo'], true], 3, 1.5], 'circle-stroke-color': ['case', ['==', ['get', 'is_demo'], true], '#ffc93c', '#000000'] },
      });
    }
    m.addSource('sketch', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    m.addLayer({ id: 'sketch-line', type: 'line', source: 'sketch', paint: { 'line-color': '#ffffff', 'line-width': 2, 'line-dasharray': [2, 1] } });
    m.addLayer({ id: 'sketch-pt', type: 'circle', source: 'sketch', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 5, 'circle-color': '#ffffff' } });
    setLayerData((d) => ({ ...d }));
  };

  const startDraft = (layer: string, geometry: Draft['geometry']) => {
    const def = layerById(layer);
    setDraft({ layer, geometry, type: def.types[0], name: '', description: '', risk_level: layer === 'obstacles' ? 'medium' : 'none', active: true, is_demo: false, verified: false, attributes: layer === 'beacons' ? { installation_status: 'planned', beacon_type: 'ibeacon' } : {} });
  };

  const onClick = (e: any, m: MlMap) => {
    const lngLat: [number, number] = [e.lngLat.lng, e.lngLat.lat];
    if (mode.kind === 'add') {
      if (mode.geom === 'Point') {
        startDraft(mode.layer, { type: 'Point', coordinates: lngLat });
        setMode({ kind: 'idle' });
      } else setMode({ ...mode, pts: [...mode.pts, lngLat] });
      return;
    }
    if (mode.kind === 'move') {
      void put(`/admin/${mode.feature.properties.layer}/${mode.feature.properties.id}`, { geometry: { type: 'Point', coordinates: lngLat } }).then(() => {
        setMsg('Объект перемещён');
        setMode({ kind: 'idle' });
        void load();
      });
      return;
    }
    if (mode.kind === 'route') {
      const pts = [...mode.pts, lngLat];
      if (pts.length === 2) {
        setMode({ kind: 'idle' });
        void post('/admin/routes/preview', { start: { lon: pts[0][0], lat: pts[0][1] }, destination: { lon: pts[1][0], lat: pts[1][1] } })
          .then(setRoute)
          .catch((er) => setMsg(er.message));
      } else setMode({ kind: 'route', pts });
      return;
    }
    const ids = LAYERS.flatMap((l) => [`${l.id}-pt`, `${l.id}-line`, `${l.id}-fill`]).filter((id) => m.getLayer(id));
    const hit = m.queryRenderedFeatures(e.point, { layers: ids })[0];
    if (hit) {
      const p = hit.properties as Record<string, any>;
      const layer = String(p.layer);
      const full = data[layer]?.features.find((f) => f.properties.id === Number(p.id));
      if (!full) return;
      const def = layerById(layer);
      const fp = full.properties;
      setDraft({
        layer,
        id: fp.id,
        geometry: full.geometry,
        type: fp.type,
        name: fp.name ?? '',
        description: fp.description ?? '',
        risk_level: fp.risk_level,
        active: fp.active,
        is_demo: fp.is_demo,
        verified: !!fp.last_verified_at,
        verifiedAt: fp.last_verified_at,
        attributes: Object.fromEntries(def.fields.map((f) => [f.key, fp[f.key]])),
      });
    }
  };

  const finishShape = () => {
    if (mode.kind !== 'add') return;
    const pts = mode.pts;
    if (mode.geom === 'LineString' && pts.length >= 2) startDraft(mode.layer, { type: 'LineString', coordinates: pts });
    if (mode.geom === 'Polygon' && pts.length >= 3) startDraft(mode.layer, { type: 'Polygon', coordinates: [[...pts, pts[0]]] });
    setMode({ kind: 'idle' });
  };

  const save = async () => {
    if (!draft) return;
    const def = layerById(draft.layer);
    const attributes = Object.fromEntries(
      def.fields
        .filter((f) => draft.attributes[f.key] !== undefined && draft.attributes[f.key] !== '' && draft.attributes[f.key] !== null)
        .map((f) => [f.key, f.kind === 'number' ? Number(draft.attributes[f.key]) : f.kind === 'list' && typeof draft.attributes[f.key] === 'string' ? String(draft.attributes[f.key]).split(',').map((x) => x.trim()).filter(Boolean) : draft.attributes[f.key]]),
    );
    const body = { type: draft.type, name: draft.name || null, description: draft.description || null, risk_level: draft.risk_level, active: draft.active, geometry: draft.geometry, attributes, verified: draft.verified };
    try {
      if (draft.id) await put(`/admin/${draft.layer}/${draft.id}`, body);
      else await post(`/admin/${draft.layer}`, { ...body, is_demo: draft.is_demo });
      setMsg('Сохранено. Мобильные приложения получат изменение при следующей синхронизации (во время навигации — в течение 15 секунд).');
      setDraft(null);
      void load();
    } catch (e: any) {
      setMsg(e.message);
    }
  };

  const remove = async () => {
    if (!draft?.id || !confirm('Удалить объект?')) return;
    await del(`/admin/${draft.layer}/${draft.id}`).catch((e) => setMsg(e.message));
    setDraft(null);
    void load();
  };

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h1>Карта и инфраструктура</h1>
        <div className="legend">
          {LAYERS.map((l) => (
            <label key={l.id} className="check">
              <input type="checkbox" checked={visible[l.id]} onChange={(e) => setVisible({ ...visible, [l.id]: e.target.checked })} />
              <span>
                <i style={{ background: l.color }} />
                {l.label} ({data[l.id]?.features.length ?? 0})
              </span>
            </label>
          ))}
        </div>
      </div>
      <div className="toolbar" role="toolbar" aria-label="Инструменты">
        {LAYERS.flatMap((l) =>
          l.geometry.map((g) => (
            <button key={`${l.id}-${g}`} className={mode.kind === 'add' && mode.layer === l.id && mode.geom === g ? 'on' : ''} onClick={() => setMode({ kind: 'add', layer: l.id, geom: g, pts: [] })}>
              + {l.label}
              {l.geometry.length > 1 ? ` (${g === 'Point' ? 'точка' : g === 'LineString' ? 'линия' : 'полигон'})` : ''}
            </button>
          )),
        )}
        {mode.kind === 'add' && mode.geom !== 'Point' ? (
          <button className="primary" onClick={finishShape}>
            Завершить фигуру ({mode.pts.length})
          </button>
        ) : null}
        <button className={mode.kind === 'route' ? 'on' : ''} onClick={() => setMode({ kind: 'route', pts: [] })}>
          Проверить маршрут (старт → финиш)
        </button>
        {mode.kind !== 'idle' ? <button onClick={() => setMode({ kind: 'idle' })}>Отмена</button> : null}
      </div>
      {msg ? (
        <div className="card" role="status">
          {msg} <button onClick={() => setMsg(null)}>×</button>
        </div>
      ) : null}
      <div className="grid2">
        <MapBase center={CENTER} onReady={onReady} onClick={onClick} cursor={mode.kind === 'idle' ? '' : 'crosshair'} />
        <div className="panel">
          {mode.kind === 'add' ? <div className="card">Кликните по карте, чтобы {mode.geom === 'Point' ? 'поставить точку' : 'добавить вершины, затем «Завершить фигуру»'}.</div> : null}
          {mode.kind === 'route' ? <div className="card">Кликните старт, затем финиш.</div> : null}
          {draft ? <FeatureForm draft={draft} onChange={setDraft} onSave={save} onDelete={remove} onMove={() => draft.id && draft.geometry.type === 'Point' && setMode({ kind: 'move', feature: { type: 'Feature', id: '', geometry: draft.geometry, properties: { id: draft.id, layer: draft.layer } } })} onClose={() => setDraft(null)} /> : null}
          {route ? <RoutePreview route={route} onClose={() => setRoute(null)} /> : null}
          {!draft && !route && mode.kind === 'idle' ? (
            <div className="card muted">
              Выберите инструмент «+ …» и кликните по карте, или кликните по существующему объекту, чтобы изменить его. Объекты с жёлтой обводкой — демонстрационные данные пилотной зоны.
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}

function FieldInput({ f, value, onChange }: { f: FieldDef; value: any; onChange: (v: any) => void }) {
  if (f.kind === 'bool')
    return (
      <label className="check">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} /> {f.label}
      </label>
    );
  if (f.kind === 'select')
    return (
      <label>
        {f.label}
        <select value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
          <option value="">—</option>
          {f.options!.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      </label>
    );
  return (
    <label>
      {f.label}
      {f.required ? ' *' : ''}
      <input
        type={f.kind === 'number' ? 'number' : f.kind === 'datetime' ? 'datetime-local' : 'text'}
        value={Array.isArray(value) ? value.join(', ') : f.kind === 'datetime' && value ? String(value).slice(0, 16) : (value ?? '')}
        onChange={(e) => onChange(f.kind === 'datetime' && e.target.value ? new Date(e.target.value).toISOString() : e.target.value)}
      />
    </label>
  );
}

function FeatureForm({ draft, onChange, onSave, onDelete, onMove, onClose }: { draft: Draft; onChange: (d: Draft) => void; onSave: () => void; onDelete: () => void; onMove: () => void; onClose: () => void }) {
  const def = layerById(draft.layer);
  return (
    <div className="card" style={{ display: 'grid', gap: 10 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>
          {draft.id ? 'Изменить' : 'Новый объект'}: {def.label}
        </h2>
        {draft.is_demo ? <span className="pill demo">DEMO</span> : null}
      </div>
      <label>
        Тип
        <select value={draft.type} onChange={(e) => onChange({ ...draft, type: e.target.value })}>
          {(def.types.includes(draft.type) ? def.types : [draft.type, ...def.types]).map((t) => (
            <option key={t} value={t}>
              {TYPE_LABEL[t] ? `${TYPE_LABEL[t]} (${t})` : t}
            </option>
          ))}
        </select>
      </label>
      <label>
        Название
        <input value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} />
      </label>
      <label>
        Описание
        <textarea rows={2} value={draft.description} onChange={(e) => onChange({ ...draft, description: e.target.value })} />
      </label>
      <label>
        Уровень риска
        <select value={draft.risk_level} onChange={(e) => onChange({ ...draft, risk_level: e.target.value })}>
          {RISK.map((r) => (
            <option key={r} value={r}>
              {RISK_LABEL[r]}
            </option>
          ))}
        </select>
      </label>
      {def.fields.map((f) => (
        <FieldInput key={f.key} f={f} value={draft.attributes[f.key]} onChange={(v) => onChange({ ...draft, attributes: { ...draft.attributes, [f.key]: v } })} />
      ))}
      <label className="check">
        <input type="checkbox" checked={draft.active} onChange={(e) => onChange({ ...draft, active: e.target.checked })} /> Активен (учитывается в маршрутах)
      </label>
      {!draft.id ? (
        <label className="check">
          <input type="checkbox" checked={draft.is_demo} onChange={(e) => onChange({ ...draft, is_demo: e.target.checked })} /> Демонстрационные данные
        </label>
      ) : null}
      <label className="check">
        <input type="checkbox" checked={draft.verified} onChange={(e) => onChange({ ...draft, verified: e.target.checked })} /> Проверено на месте (сохраняются дата и автор)
      </label>
      {draft.verifiedAt ? (
        <div className="muted">Последняя проверка: {new Date(draft.verifiedAt).toLocaleString('ru-RU')}</div>
      ) : (
        <div className="muted">Не проверялось на месте — объект не считается подтверждёнными accessibility-данными.</div>
      )}
      <div className="row">
        <button className="primary" onClick={onSave}>
          Сохранить
        </button>
        {draft.id && draft.geometry.type === 'Point' ? <button onClick={onMove}>Переместить</button> : null}
        {draft.id ? (
          <button className="danger" onClick={onDelete}>
            Удалить
          </button>
        ) : null}
        <button onClick={onClose}>Закрыть</button>
      </div>
    </div>
  );
}

function RoutePreview({ route, onClose }: { route: any; onClose: () => void }) {
  return (
    <div className="card" style={{ display: 'grid', gap: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>Маршрут: {Math.round(route.distance_m)} м</h2>
        <button onClick={onClose}>×</button>
      </div>
      {route.comparison?.message ? <div className="pill good">{route.comparison.message}</div> : <div className="muted">Безопасный маршрут совпадает с кратчайшим.</div>}
      <div className="muted">
        Кратчайший: {Math.round(route.comparison.baseline_distance_m)} м (риск {route.comparison.baseline_risk}); выбранный: риск {route.comparison.safest_risk}
      </div>
      <ol style={{ margin: 0, paddingLeft: 18 }}>
        {route.maneuvers.map((m: any, i: number) => (
          <li key={i}>
            {Math.round(m.distance_along_m)} м — {m.text}
          </li>
        ))}
      </ol>
      {route.hazards.length ? (
        <>
          <h3>Предупреждения на маршруте</h3>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {route.hazards.map((h: any) => (
              <li key={h.key}>
                {Math.round(h.distance_along_m)} м — {h.text} ({h.severity}, {h.side})
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <div className="muted">{route.safety_note}</div>
    </div>
  );
}
