// Helper (trusted contact) cabinet: confirmed users only, with exactly what each user shares.
// The page answers, top to bottom: is something wrong (SOS), where is the person and are they fine,
// where are they going, what happened, and what am I allowed to see. Live data comes over the
// WebSocket (with reconnects) and is re-read every 20 s; ages are always computed from the fix time.
import maplibregl, { type Map as MlMap } from 'maplibre-gl';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, getToken, post, wsUrl } from '../api';
import { useAuth } from '../auth';
import { MapBase, setData } from '../components/MapBase';
import './caregiver/caregiver.css';
import { freshness, shortName } from './caregiver/format';
import { Icon } from './caregiver/icons';
import { Avatar, EventsFeed, FreshChip, InviteCard, PersonHero, RouteCard, SharedCard, SosAlert, Welcome } from './caregiver/parts';

const EMPTY = { type: 'FeatureCollection', features: [] };

function beep() {
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator();
    o.frequency.value = 880;
    o.connect(ctx.destination);
    o.start();
    setTimeout(() => {
      o.stop();
      void ctx.close();
    }, 600);
  } catch {
    // audio blocked until the page is interacted with
  }
}

function notifyBrowser(title: string, body: string) {
  try {
    if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body, tag: title });
  } catch {
    // not supported (e.g. iOS Safari outside a home-screen app)
  }
}

function greeting(name?: string | null): string {
  const h = new Date().getHours();
  const part = h < 5 ? 'Доброй ночи' : h < 12 ? 'Доброе утро' : h < 18 ? 'Добрый день' : 'Добрый вечер';
  const first = shortName(name);
  return first ? `${part}, ${first}` : part;
}

/** Street / landmark in words for a point, cached per ~10 m so the server is asked rarely. */
const placeCache = new Map<string, string | null>();
async function placeOf(lat: number, lon: number): Promise<string | null> {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  if (placeCache.has(key)) return placeCache.get(key)!;
  try {
    const w = await api(`/map/where?lat=${lat}&lon=${lon}`);
    const parts: string[] = [];
    if (!w.in_coverage) parts.push('за пределами пилотной зоны SLUH');
    else if (w.street) parts.push(w.street);
    else if (w.address) parts.push(w.address);
    if (w.landmark?.name) parts.push(`рядом: ${w.landmark.name}`);
    const text = parts.join(' · ') || null;
    placeCache.set(key, text);
    return text;
  } catch {
    return null;
  }
}

export function Caregiver() {
  const { me } = useAuth();
  const [users, setUsers] = useState<any[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [sos, setSos] = useState<any[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [unread, setUnread] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [active, setActive] = useState<any>(null);
  const [lastRoute, setLastRoute] = useState<any>(null);
  const [history, setHistory] = useState<any>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [live, setLive] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [code, setCode] = useState(() => new URLSearchParams(window.location.search).get('invite') ?? '');
  const [inviteMsg, setInviteMsg] = useState<string | null>(null);
  const [notifPerm, setNotifPerm] = useState<string>(() => ('Notification' in window ? Notification.permission : 'unsupported'));
  const [places, setPlaces] = useState<Record<string, string | null>>({});
  const [mapReady, setMapReady] = useState(false);
  const mapRef = useRef<MlMap | null>(null);
  const selectedRef = useRef<number | null>(null);
  selectedRef.current = selected;

  const load = useCallback(async () => {
    try {
      const [u, s, ev] = await Promise.all([api('/caregiver/users'), api('/caregiver/sos'), api('/caregiver/events?limit=40')]);
      setUsers(u);
      setSos(s);
      setEvents(ev.events);
      setUnread(ev.has_unread);
      setErr(null);
      setLoaded(true);
      if ((selectedRef.current == null || !u.some((x: any) => x.user_id === selectedRef.current)) && u.length) setSelected(u[0].user_id);
    } catch (e: any) {
      setErr(e.message);
    }
  }, []);

  const loadRoute = useCallback(async (uid: number) => {
    const u = await api(`/caregiver/users/${uid}/active-route`).catch(() => ({ active: false }));
    setActive(u.active ? u : null);
    if (!u.active) {
      const rs = await api(`/caregiver/users/${uid}/routes?limit=1`).catch(() => []);
      setLastRoute(rs[0] ?? null);
    } else setLastRoute(null);
  }, []);

  // Data: first load, polling as a safety net, and a WebSocket that reconnects by itself.
  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), 20_000);
    const tick = setInterval(() => setNow(Date.now()), 5_000);
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let delay = 2000;
    let closed = false;
    const connect = () => {
      const url = wsUrl();
      if (!url || closed) return;
      ws = new WebSocket(url);
      ws.onopen = () => ws?.send(JSON.stringify({ type: 'auth', token: getToken() }));
      ws.onclose = () => {
        setLive(false);
        if (!closed) retry = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 30_000);
      };
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.type === 'hello') {
          setLive(true);
          delay = 2000;
        } else if (m.type === 'location') {
          setUsers((us) =>
            us.map((u) =>
              u.user_id === m.user_id
                ? { ...u, nav_status: m.nav_status, client_state: m.client_state, battery_level: m.battery_level ?? u.battery_level, location: { ...(u.location ?? {}), lat: m.lat, lon: m.lon, accuracy_m: m.accuracy_m, source: m.source, updated_at: m.at } }
                : u,
            ),
          );
          if (m.user_id === selectedRef.current && m.route_id) void loadRoute(m.user_id);
        } else if (m.type === 'presence') {
          setUsers((us) => us.map((u) => (u.user_id === m.user_id ? { ...u, client_state: m.client_state } : u)));
        } else if (m.type === 'event') {
          const e = m.event;
          setEvents((es) => [e, ...es.filter((x) => x.id !== e.id)].slice(0, 60));
          setUnread(true);
          notifyBrowser(e.title, e.body);
          if (e.event_type === 'sos') beep();
          void load();
          if (e.user_id === selectedRef.current) void loadRoute(e.user_id);
        } else if (['sos_update', 'sharing_paused', 'link_confirmed', 'link_removed'].includes(m.type)) {
          void load();
        }
      };
    };
    connect();
    return () => {
      closed = true;
      clearInterval(poll);
      clearInterval(tick);
      if (retry) clearTimeout(retry);
      ws?.close();
    };
  }, [load, loadRoute]);

  useEffect(() => {
    if (selected == null) return;
    void loadRoute(selected);
    setHistory(null);
  }, [selected, loadRoute]);

  useEffect(() => {
    if (selected == null || !showHistory) return;
    api(`/caregiver/users/${selected}/history?hours=24`).then(setHistory).catch((e) => setErr(e.message));
  }, [selected, showHistory]);

  const sel = users.find((x) => x.user_id === selected);
  const activeSos = sos.filter((s) => s.status === 'active' || s.status === 'acknowledged');

  // Places in words for the selected person and for active SOS points.
  useEffect(() => {
    const pts: [string, number, number][] = [];
    if (sel?.location) pts.push([`u${sel.user_id}`, sel.location.lat, sel.location.lon]);
    for (const s of activeSos) if (s.lat != null) pts.push([`s${s.id}`, s.lat, s.lon]);
    for (const [k, lat, lon] of pts) void placeOf(lat, lon).then((t) => setPlaces((p) => (p[k] === t ? p : { ...p, [k]: t })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel?.user_id, sel?.location?.lat, sel?.location?.lon, activeSos.map((s) => s.id).join(',')]);

  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;
    setData(m, 'people', {
      type: 'FeatureCollection',
      features: users
        .filter((u) => u.location)
        .map((u) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [u.location.lon, u.location.lat] },
          properties: { name: u.name, sos: !!u.active_sos || u.nav_status === 'sos', stale: ['stale', 'paused'].includes(freshness(u, now).state), selected: u.user_id === selected },
        })),
    });
    setData(m, 'passed', active?.passed ? { type: 'Feature', geometry: active.passed, properties: {} } : EMPTY);
    setData(m, 'remaining', active?.remaining ? { type: 'Feature', geometry: active.remaining, properties: {} } : active?.geometry ? { type: 'Feature', geometry: active.geometry, properties: {} } : EMPTY);
    setData(m, 'track', active?.track ? { type: 'Feature', geometry: active.track, properties: {} } : EMPTY);
    setData(m, 'last-route', !active && lastRoute?.geometry ? { type: 'Feature', geometry: lastRoute.geometry, properties: {} } : EMPTY);
    const dest = active?.destination;
    setData(m, 'dest', dest ? { type: 'Feature', geometry: { type: 'Point', coordinates: [dest.lon, dest.lat] }, properties: { name: dest.name } } : EMPTY);
    const pts = history?.points ?? [];
    setData(m, 'history', showHistory && pts.length > 1 ? { type: 'Feature', geometry: { type: 'LineString', coordinates: pts.map((p: any) => [p.lon, p.lat]) }, properties: {} } : EMPTY);
  }, [users, active, lastRoute, history, showHistory, selected, now]);

  const center = useCallback(() => {
    const m = mapRef.current;
    if (m && sel?.location) m.easeTo({ center: [sel.location.lon, sel.location.lat], zoom: Math.max(m.getZoom(), 16), duration: 600 });
  }, [sel?.location]);

  /** The whole remaining way: the person, the line still ahead and the destination. */
  const fitRoute = useCallback(() => {
    const m = mapRef.current;
    if (!m || !active) return;
    const pts: [number, number][] = [...(active.remaining?.coordinates ?? active.geometry?.coordinates ?? [])];
    if (sel?.location) pts.push([sel.location.lon, sel.location.lat]);
    if (active.destination) pts.push([active.destination.lon, active.destination.lat]);
    if (pts.length < 2) return center();
    const b = pts.reduce((acc, p) => acc.extend(p), new maplibregl.LngLatBounds(pts[0], pts[0]));
    m.fitBounds(b, { padding: { top: 70, bottom: 40, left: 40, right: 60 }, maxZoom: 17, duration: 600 });
  }, [active, sel?.location, center]);

  // Frame the map when the person or the route changes; afterwards only follow when the dot leaves the view,
  // so the helper can look around without the map jumping back on every position update.
  const routeId = active?.route?.id ?? null;
  useEffect(() => {
    if (routeId != null) fitRoute();
    else center();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, routeId, mapReady]);

  useEffect(() => {
    const m = mapRef.current;
    if (!m || !sel?.location) return;
    if (!m.getBounds().contains([sel.location.lon, sel.location.lat])) center();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel?.location?.lat, sel?.location?.lon]);

  const ack = async (id: number, status: 'acknowledged' | 'resolved') => {
    await api(`/sos/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) }).catch((e) => setErr(e.message));
    void load();
  };

  const accept = async () => {
    setInviteMsg(null);
    try {
      const r = await post('/trusted/accept', { code });
      setInviteMsg(r.message);
      setCode('');
    } catch (e: any) {
      setInviteMsg(e.message);
    }
  };

  const leave = async (u: any) => {
    if (!confirm(`Отключиться от пользователя ${u.name}? Вы перестанете получать его данные.`)) return;
    await api(`/caregiver/links/${u.user_id}`, { method: 'DELETE' }).catch((e) => setErr(e.message));
    setSelected(null);
    void load();
  };

  const f = sel ? freshness(sel, now) : null;
  const invite = (title: string) => <InviteCard code={code} setCode={setCode} onAccept={() => void accept()} msg={inviteMsg} title={title} />;

  return (
    <div className="cg">
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h1 style={{ fontSize: 24, fontWeight: 800 }}>{greeting(me?.full_name)}</h1>
          <div className="muted" style={{ fontSize: 14 }}>
            {users.length
              ? users.length === 1
                ? `Вы помогаете: ${users[0].name}`
                : `Вы помогаете ${users.length} людям`
              : 'Кабинет доверенного контакта SLUH'}
          </div>
        </div>
        <span className={`cg-chip ${live ? 'live' : 'recent'}`} role="status">
          <span className={`cg-dot${live ? ' pulse' : ''}`} />
          {live ? 'Онлайн: события приходят сразу' : 'Переподключение… данные обновляются раз в 20 с'}
        </span>
      </div>

      {notifPerm === 'default' ? (
        <div className="cg-banner">
          <Icon name="bell" />
          <div className="txt">Разрешите уведомления браузера, чтобы не пропустить SOS, даже если эта вкладка свёрнута.</div>
          <button className="cg-btn small primary" onClick={() => void Notification.requestPermission().then(setNotifPerm)}>
            Включить уведомления
          </button>
        </div>
      ) : null}

      {err ? (
        <div className="cg-error" role="alert">
          {err}
        </div>
      ) : null}

      {activeSos.map((s) => (
        <SosAlert key={s.id} s={s} now={now} place={places[`s${s.id}`]} onAck={() => void ack(s.id, 'acknowledged')} onResolve={() => void ack(s.id, 'resolved')} />
      ))}

      {users.length > 1 ? (
        <nav className="cg-people" aria-label="Подопечные">
          {users.map((u) => {
            const fu = freshness(u, now);
            const sosNow = !!u.active_sos || u.nav_status === 'sos';
            return (
              <button key={u.user_id} className="cg-person-tab" aria-pressed={u.user_id === selected} onClick={() => setSelected(u.user_id)}>
                <Avatar name={u.name} state={sosNow ? 'sos' : fu.state === 'live' ? 'live' : fu.state === 'recent' ? 'recent' : ''} small />
                {shortName(u.name)}
                {sosNow ? <span className="cg-chip sos">SOS</span> : null}
              </button>
            );
          })}
        </nav>
      ) : null}

      {loaded && !users.length ? (
        <Welcome invite={invite('Подключиться по коду')} />
      ) : sel && f ? (
        <div className="cg-grid">
          <div className="cg-col">
            <PersonHero u={sel} f={f} place={places[`u${sel.user_id}`] ?? null} onCenter={center} />
            <RouteCard u={sel} active={active} />
            <section className="cg-card cg-map-card" aria-label="Карта">
              <MapBase
                center={sel.location ? [sel.location.lon, sel.location.lat] : [69.3712, 53.2835]}
                onReady={(m) => {
                  mapRef.current = m;
                  // A dimmed basemap keeps the yellow route and the blue dot readable in the dark theme.
                  if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
                    m.setPaintProperty('osm', 'raster-brightness-max', 0.8);
                    m.setPaintProperty('osm', 'raster-contrast', 0.08);
                  } else {
                    m.setPaintProperty('bg', 'background-color', '#e8ecf0'); // no black squares while tiles load
                  }
                  const src = (id: string) => m.addSource(id, { type: 'geojson', data: EMPTY as any });
                  ['history', 'last-route', 'passed', 'remaining', 'track', 'dest', 'people'].forEach(src);
                  m.addLayer({ id: 'history', type: 'line', source: 'history', paint: { 'line-color': '#c58cff', 'line-width': 3, 'line-opacity': 0.85 } });
                  m.addLayer({ id: 'last-route', type: 'line', source: 'last-route', paint: { 'line-color': '#aeb9c6', 'line-width': 4, 'line-dasharray': [2, 1] } });
                  m.addLayer({ id: 'passed', type: 'line', source: 'passed', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#6b7785', 'line-width': 7 } });
                  m.addLayer({ id: 'remaining-casing', type: 'line', source: 'remaining', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#0b0f14', 'line-width': 10, 'line-opacity': 0.6 } });
                  m.addLayer({ id: 'remaining', type: 'line', source: 'remaining', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffc93c', 'line-width': 6 } });
                  m.addLayer({ id: 'track', type: 'line', source: 'track', paint: { 'line-color': '#3ddc97', 'line-width': 2, 'line-dasharray': [1, 1] } });
                  m.addLayer({ id: 'dest', type: 'circle', source: 'dest', paint: { 'circle-radius': 10, 'circle-color': '#3ddc97', 'circle-stroke-color': '#0b0f14', 'circle-stroke-width': 3 } });
                  m.addLayer({ id: 'people-halo', type: 'circle', source: 'people', paint: { 'circle-radius': ['case', ['get', 'selected'], 26, 0], 'circle-color': ['case', ['get', 'sos'], '#ff3b3b', '#7cc2ff'], 'circle-opacity': 0.18 } });
                  m.addLayer({ id: 'people', type: 'circle', source: 'people', paint: { 'circle-radius': ['case', ['get', 'selected'], 11, 8], 'circle-color': ['case', ['get', 'sos'], '#ff3b3b', ['get', 'stale'], '#8a94a3', '#7cc2ff'], 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3 } });
                  m.on('click', 'people', (e) => {
                    const ft = e.features?.[0];
                    if (ft) new maplibregl.Popup().setLngLat(e.lngLat).setText(String(ft.properties?.name ?? '')).addTo(m);
                  });
                  setUsers((u) => [...u]);
                  setMapReady(true);
                }}
              >
                <div className="cg-map-overlay">
                  <FreshChip f={f} />
                  {sel.location ? (
                    <button className="cg-btn small" onClick={center}>
                      <Icon name="target" size={18} /> К {shortName(sel.name)}
                    </button>
                  ) : null}
                  {active ? (
                    <button className="cg-btn small" onClick={fitRoute}>
                      <Icon name="nav" size={18} /> Весь путь
                    </button>
                  ) : null}
                </div>
              </MapBase>
              <div className="cg-map-foot">
                <span>
                  <i className="dot" style={{ background: '#7cc2ff' }} />
                  сейчас (серым — устарело)
                </span>
                <span>
                  <i style={{ background: '#ffc93c' }} />
                  осталось
                </span>
                <span>
                  <i style={{ background: '#6b7785' }} />
                  пройдено
                </span>
                <span>
                  <i className="dot" style={{ background: '#3ddc97' }} />
                  цель
                </span>
                <span className="spacer" />
                {sel.permissions?.location && !sel.sharing_paused ? (
                  <label className="cg-toggle">
                    <input type="checkbox" checked={showHistory} onChange={(e) => setShowHistory(e.target.checked)} />
                    Путь за 24 ч{history ? ` (${history.points.length} точек, хранится ${history.retention_days} дн.)` : ''}
                  </label>
                ) : null}
              </div>
            </section>
          </div>
          <div className="cg-col">
            <EventsFeed events={events} unread={unread} onMarkRead={() => void post('/caregiver/events/read', {}).then(() => load())} />
            <SharedCard u={sel} onLeave={() => void leave(sel)} />
            {invite('Подключить ещё одного человека')}
          </div>
        </div>
      ) : !loaded ? (
        <div className="cg-card muted" aria-busy="true">
          Загружаю данные…
        </div>
      ) : null}
    </div>
  );
}
