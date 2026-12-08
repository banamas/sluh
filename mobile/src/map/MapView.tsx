// Visual map for sighted and low-vision users: MapLibre GL in a WebView with the OSM basemap and
// SLUH layers (route, obstacles, danger/safe zones, entrances, beacons, POIs). The map is hidden
// from screen readers; the same information is spoken and listed elsewhere.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { MAP_ATTRIBUTION, MAP_TILE_URL } from '../config';
import type { RegionBundle } from '../types';
import { AppText } from '../ui/components';
import { useTheme } from '../ui/theme';
import { MAPLIBRE_CSS, MAPLIBRE_JS } from './maplibre.generated';

export interface MapFeatureTap {
  layer: string;
  props: Record<string, any>;
  lon: number;
  lat: number;
}

interface Props {
  bundle: RegionBundle | null;
  route?: [number, number][] | null;
  position?: { lon: number; lat: number; accuracy: number; heading?: number | null } | null;
  height?: number;
  follow?: boolean;
  onFeature?: (f: MapFeatureTap) => void;
  onMapPress?: (lon: number, lat: number) => void;
  accessibilityLabel: string;
  dataRev?: number;
}

const SCRIPT = `
const post = (m) => window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(m));
let map, ready = false, queue = [], follow = true, tileErr = false;
const empty = { type: 'FeatureCollection', features: [] };
function style(tiles, attribution, hc) {
  return {
    version: 8,
    sources: { osm: { type: 'raster', tiles: [tiles], tileSize: 256, attribution, maxzoom: 19 } },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': hc ? '#000' : '#10161E' } },
      { id: 'osm', type: 'raster', source: 'osm', paint: hc ? { 'raster-opacity': 0.55, 'raster-saturation': -1 } : { 'raster-opacity': 0.9, 'raster-saturation': -0.5, 'raster-brightness-max': 0.72, 'raster-contrast': 0.1 } },
    ],
  };
}
function addLayers(hc) {
  const src = (id) => map.addSource(id, { type: 'geojson', data: empty });
  ['buildings','paths','safe','danger','obstacles','entrances','beacons','pois','route','me','dest'].forEach(src);
  const accent = hc ? '#FFE600' : '#FFC93C';
  map.addLayer({ id: 'buildings', type: 'fill', source: 'buildings', paint: { 'fill-color': hc ? '#222' : '#2A3340', 'fill-opacity': 0.55, 'fill-outline-color': hc ? '#fff' : '#3A4656' } });
  map.addLayer({ id: 'paths', type: 'line', source: 'paths', paint: { 'line-color': ['match', ['get','type'], 'crosswalk', '#FFFFFF', 'stairs', '#FF9F43', 'road_main', '#5B6675', 'road_residential', '#5B6675', 'road_service', '#5B6675', hc ? '#BBBBBB' : '#8FA3B8'], 'line-width': ['match', ['get','type'], 'crosswalk', 4, 'road_main', 1, 2], 'line-dasharray': ['match', ['get','type'], 'crosswalk', ['literal',[1,1]], ['literal',[1,0]]] } });
  map.addLayer({ id: 'safe', type: 'fill', source: 'safe', paint: { 'fill-color': '#3DDC97', 'fill-opacity': 0.25 } });
  map.addLayer({ id: 'danger', type: 'fill', source: 'danger', paint: { 'fill-color': '#FF5C5C', 'fill-opacity': 0.35 } });
  map.addLayer({ id: 'danger-line', type: 'line', source: 'danger', paint: { 'line-color': '#FF5C5C', 'line-width': 3 } });
  map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#000', 'line-width': hc ? 16 : 13 } });
  map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': accent, 'line-width': hc ? 11 : 8 } });
  map.addLayer({ id: 'pois', type: 'circle', source: 'pois', paint: { 'circle-radius': 5, 'circle-color': '#AEB9C6', 'circle-stroke-color': '#000', 'circle-stroke-width': 1 } });
  map.addLayer({ id: 'obstacles-line', type: 'line', source: 'obstacles', filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': '#FF5C5C', 'line-width': 7 } });
  map.addLayer({ id: 'obstacles', type: 'circle', source: 'obstacles', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 11, 'circle-color': ['match', ['get','risk_level'], 'high', '#FF3B3B', 'critical', '#FF0000', 'medium', '#FF9F43', '#FFD166'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
  map.addLayer({ id: 'entrances', type: 'circle', source: 'entrances', paint: { 'circle-radius': 9, 'circle-color': '#3DDC97', 'circle-stroke-color': '#000', 'circle-stroke-width': 3 } });
  map.addLayer({ id: 'beacons', type: 'circle', source: 'beacons', paint: { 'circle-radius': 7, 'circle-color': '#7CC2FF', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'dest', type: 'circle', source: 'dest', paint: { 'circle-radius': 13, 'circle-color': accent, 'circle-stroke-color': '#000', 'circle-stroke-width': 4 } });
  map.addLayer({ id: 'me-acc', type: 'circle', source: 'me', paint: { 'circle-radius': ['get','accPx'], 'circle-color': '#7CC2FF', 'circle-opacity': 0.18 } });
  map.addLayer({ id: 'me', type: 'circle', source: 'me', paint: { 'circle-radius': 11, 'circle-color': '#FFFFFF', 'circle-stroke-color': '#1E88E5', 'circle-stroke-width': 5 } });
}
function set(id, data) { const s = map.getSource(id); if (s) s.setData(data || empty); }
function handle(m) {
  if (!ready) { queue.push(m); return; }
  if (m.type === 'data') {
    const L = m.layers;
    set('buildings', L.buildings); set('paths', L.path_segments); set('safe', L.safe_zones); set('danger', L.danger_zones);
    set('obstacles', { type: 'FeatureCollection', features: L.obstacles.features.filter(f => f.properties.active) });
    set('entrances', L.entrances); set('beacons', L.beacons); set('pois', L.pois);
  } else if (m.type === 'route') {
    set('route', m.coords ? { type: 'Feature', geometry: { type: 'LineString', coordinates: m.coords }, properties: {} } : empty);
    set('dest', m.coords ? { type: 'Feature', geometry: { type: 'Point', coordinates: m.coords[m.coords.length - 1] }, properties: {} } : empty);
    if (m.coords && m.fit) { const b = m.coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(m.coords[0], m.coords[0])); map.fitBounds(b, { padding: 40, duration: 0 }); }
  } else if (m.type === 'position') {
    const mpp = 156543.03 * Math.cos(m.lat * Math.PI / 180) / Math.pow(2, map.getZoom());
    set('me', { type: 'Feature', geometry: { type: 'Point', coordinates: [m.lon, m.lat] }, properties: { accPx: Math.min(200, (m.accuracy || 5) / mpp) } });
    if (follow && m.follow) map.easeTo({ center: [m.lon, m.lat], duration: 600 });
  } else if (m.type === 'center') {
    map.jumpTo({ center: m.center, zoom: m.zoom || 16 });
  }
}
window.handleRN = handle;
function init(cfg) {
  map = new maplibregl.Map({ container: 'map', style: style(cfg.tiles, cfg.attribution, cfg.hc), center: cfg.center, zoom: 16.5, attributionControl: { compact: true } });
  map.on('load', () => { addLayers(cfg.hc); ready = true; queue.splice(0).forEach(handle); post({ type: 'ready' }); });
  map.on('error', (e) => { if (!tileErr && e && e.sourceId === 'osm') { tileErr = true; post({ type: 'tilesError' }); } });
  map.on('dragstart', () => { follow = false; });
  map.on('click', (e) => {
    const layers = ['obstacles','obstacles-line','entrances','beacons','pois','danger','safe'];
    const f = map.queryRenderedFeatures(e.point, { layers });
    if (f.length) post({ type: 'feature', layer: f[0].layer.id, props: f[0].properties, lon: e.lngLat.lng, lat: e.lngLat.lat });
    else post({ type: 'click', lon: e.lngLat.lng, lat: e.lngLat.lat });
  });
}
window.initMap = init;
`;

export function SluhMap({ bundle, route, position, height = 320, follow = true, onFeature, onMapPress, accessibilityLabel, dataRev = 0 }: Props) {
  const t = useTheme();
  const ref = useRef<WebView>(null);
  const [ready, setReady] = useState(false);
  const [tilesError, setTilesError] = useState(false);
  const center = bundle?.region.center ?? [69.3712, 53.2835];
  const html = useMemo(
    () =>
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><style>${MAPLIBRE_CSS} html,body,#map{margin:0;padding:0;height:100%;width:100%;background:${t.c.bg}}</style><script>${MAPLIBRE_JS}</script></head><body><div id="map"></div><script>${SCRIPT}; initMap(${JSON.stringify({ tiles: MAP_TILE_URL, attribution: MAP_ATTRIBUTION, hc: t.hc, center })});</script></body></html>`,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t.hc],
  );
  const send = (msg: unknown) => ref.current?.injectJavaScript(`window.handleRN && window.handleRN(${JSON.stringify(msg)});true;`);

  useEffect(() => {
    if (ready && bundle) send({ type: 'data', layers: bundle.layers });
  }, [ready, bundle, dataRev]);
  useEffect(() => {
    if (ready) send({ type: 'route', coords: route ?? null, fit: true });
  }, [ready, route]);
  useEffect(() => {
    if (ready && position) send({ type: 'position', ...position, follow });
  }, [ready, position?.lon, position?.lat, follow]);

  const onMessage = (e: WebViewMessageEvent) => {
    try {
      const m = JSON.parse(e.nativeEvent.data);
      if (m.type === 'ready') setReady(true);
      else if (m.type === 'tilesError') setTilesError(true);
      else if (m.type === 'feature') onFeature?.(m);
      else if (m.type === 'click') onMapPress?.(m.lon, m.lat);
    } catch {
      // ignore malformed messages
    }
  };

  if (Platform.OS === 'web') {
    // Browser preview of the app (expo start --web): the native WebView map is Android/iOS only.
    return (
      <View style={{ height: 80, borderRadius: t.radius, borderWidth: t.borderWidth, borderColor: t.c.border, padding: 12, justifyContent: 'center' }}>
        <AppText variant="small">Карта доступна в Android/iOS-приложении.</AppText>
      </View>
    );
  }

  return (
    <View style={{ height, borderRadius: t.radius, overflow: 'hidden', borderWidth: t.borderWidth, borderColor: t.c.border }} accessible accessibilityLabel={accessibilityLabel} importantForAccessibility="yes">
      <WebView
        ref={ref}
        originWhitelist={['*']}
        source={{ html }}
        // OSM tile policy: identify the application instead of a generic WebView user agent.
        userAgent="SLUH-pilot/0.1 (assistive pedestrian navigation pilot, Kokshetau)"
        onMessage={onMessage}
        javaScriptEnabled
        domStorageEnabled
        setSupportMultipleWindows={false}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
        style={{ backgroundColor: t.c.bg }}
      />
      {tilesError ? (
        <View style={{ position: 'absolute', left: 8, right: 8, bottom: 8, backgroundColor: t.c.surface, borderRadius: 10, padding: 8 }}>
          <AppText variant="small">Подложка карты недоступна (нет интернета) — показаны сохранённые данные пилотной зоны.</AppText>
        </View>
      ) : null}
    </View>
  );
}
