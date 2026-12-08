// Web / PWA map (iPhone Safari "На экран Домой", desktop browsers): the same SLUH layers as the
// native WebView map, rendered with MapLibre GL directly in the page. Hidden from screen readers —
// everything on it is also spoken and listed.
import maplibregl, { type GeoJSONSource, type Map as MlMap } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { MAP_ATTRIBUTION, MAP_TILE_URL } from '../config';
import type { RegionBundle } from '../types';
import { AppText } from '../ui/components';
import { useTheme } from '../ui/theme';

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

const EMPTY = { type: 'FeatureCollection', features: [] } as any;

function set(map: MlMap | null, id: string, data: any) {
  (map?.getSource(id) as GeoJSONSource | undefined)?.setData(data ?? EMPTY);
}

export function SluhMap({ bundle, route, position, height = 320, follow = true, onFeature, onMapPress, accessibilityLabel, dataRev = 0 }: Props) {
  const t = useTheme();
  const el = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MlMap | null>(null);
  const [ready, setReady] = useState(false);
  const [tilesError, setTilesError] = useState(false);
  const followRef = useRef(follow);
  const cb = useRef({ onFeature, onMapPress });
  cb.current = { onFeature, onMapPress };

  useEffect(() => {
    if (!el.current) return;
    const hc = t.hc;
    const accent = hc ? '#FFE600' : '#FFC93C';
    const map = new maplibregl.Map({
      container: el.current,
      style: {
        version: 8,
        sources: { osm: { type: 'raster', tiles: [MAP_TILE_URL], tileSize: 256, attribution: MAP_ATTRIBUTION, maxzoom: 19 } },
        layers: [
          { id: 'bg', type: 'background', paint: { 'background-color': hc ? '#000' : '#10161E' } },
          { id: 'osm', type: 'raster', source: 'osm', paint: hc ? { 'raster-opacity': 0.55, 'raster-saturation': -1 } : { 'raster-opacity': 0.9, 'raster-saturation': -0.5, 'raster-brightness-max': 0.72 } },
        ],
      },
      center: bundle?.region.center ?? [69.3712, 53.2835],
      zoom: 16,
      attributionControl: { compact: true },
    });
    mapRef.current = map;
    map.on('load', () => {
      for (const id of ['coverage', 'paths', 'danger', 'safe', 'obstacles', 'entrances', 'beacons', 'pois', 'route', 'me', 'dest']) map.addSource(id, { type: 'geojson', data: EMPTY });
      map.addLayer({ id: 'coverage', type: 'line', source: 'coverage', paint: { 'line-color': accent, 'line-width': 2, 'line-dasharray': [3, 2] } });
      map.addLayer({ id: 'paths', type: 'line', source: 'paths', paint: { 'line-color': ['match', ['get', 'type'], 'crosswalk', '#FFFFFF', 'stairs', '#FF9F43', hc ? '#BBBBBB' : '#8FA3B8'], 'line-width': 2 } });
      map.addLayer({ id: 'safe', type: 'fill', source: 'safe', paint: { 'fill-color': '#3DDC97', 'fill-opacity': 0.25 } });
      map.addLayer({ id: 'danger', type: 'fill', source: 'danger', paint: { 'fill-color': '#FF5C5C', 'fill-opacity': 0.35 } });
      map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#000', 'line-width': hc ? 16 : 13 } });
      map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': accent, 'line-width': hc ? 11 : 8 } });
      map.addLayer({ id: 'pois', type: 'circle', source: 'pois', paint: { 'circle-radius': 5, 'circle-color': '#AEB9C6', 'circle-stroke-color': '#000', 'circle-stroke-width': 1 } });
      map.addLayer({ id: 'obstacles', type: 'circle', source: 'obstacles', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 11, 'circle-color': '#FF3B3B', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
      map.addLayer({ id: 'entrances', type: 'circle', source: 'entrances', paint: { 'circle-radius': 9, 'circle-color': '#3DDC97', 'circle-stroke-color': '#000', 'circle-stroke-width': 3 } });
      map.addLayer({ id: 'beacons', type: 'circle', source: 'beacons', paint: { 'circle-radius': 7, 'circle-color': '#7CC2FF', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
      map.addLayer({ id: 'dest', type: 'circle', source: 'dest', paint: { 'circle-radius': 13, 'circle-color': accent, 'circle-stroke-color': '#000', 'circle-stroke-width': 4 } });
      map.addLayer({ id: 'me', type: 'circle', source: 'me', paint: { 'circle-radius': 11, 'circle-color': '#FFFFFF', 'circle-stroke-color': '#1E88E5', 'circle-stroke-width': 5 } });
      setReady(true);
    });
    map.on('error', (e: any) => {
      if (e?.sourceId === 'osm') setTilesError(true);
    });
    map.on('dragstart', () => {
      followRef.current = false;
    });
    map.on('click', (e) => {
      const layers = ['obstacles', 'entrances', 'beacons', 'pois', 'danger', 'safe'];
      const f = map.queryRenderedFeatures(e.point, { layers });
      if (f.length) cb.current.onFeature?.({ layer: f[0].layer.id, props: f[0].properties as Record<string, any>, lon: e.lngLat.lng, lat: e.lngLat.lat });
      else cb.current.onMapPress?.(e.lngLat.lng, e.lngLat.lat);
    });
    return () => map.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t.hc]);

  useEffect(() => {
    const m = mapRef.current;
    if (!ready || !m || !bundle) return;
    const L = bundle.layers;
    set(m, 'coverage', bundle.region.boundary ? { type: 'Feature', geometry: bundle.region.boundary, properties: {} } : EMPTY);
    set(m, 'paths', L.path_segments);
    set(m, 'safe', L.safe_zones);
    set(m, 'danger', L.danger_zones);
    set(m, 'obstacles', { type: 'FeatureCollection', features: L.obstacles.features.filter((f) => f.properties.active) });
    set(m, 'entrances', L.entrances);
    set(m, 'beacons', L.beacons);
    set(m, 'pois', L.pois);
  }, [ready, bundle, dataRev]);

  useEffect(() => {
    const m = mapRef.current;
    if (!ready || !m) return;
    set(m, 'route', route ? { type: 'Feature', geometry: { type: 'LineString', coordinates: route }, properties: {} } : EMPTY);
    set(m, 'dest', route?.length ? { type: 'Feature', geometry: { type: 'Point', coordinates: route[route.length - 1] }, properties: {} } : EMPTY);
    if (route && route.length > 1) {
      const b = route.reduce((acc, c) => acc.extend(c), new maplibregl.LngLatBounds(route[0], route[0]));
      m.fitBounds(b, { padding: 40, duration: 0 });
    }
  }, [ready, route]);

  useEffect(() => {
    const m = mapRef.current;
    if (!ready || !m || !position) return;
    set(m, 'me', { type: 'Feature', geometry: { type: 'Point', coordinates: [position.lon, position.lat] }, properties: {} });
    if (follow && followRef.current) m.easeTo({ center: [position.lon, position.lat], duration: 600 });
  }, [ready, position?.lon, position?.lat, follow]);

  return (
    <View style={{ height, borderRadius: t.radius, overflow: 'hidden', borderWidth: t.borderWidth, borderColor: t.c.border }} accessible accessibilityLabel={accessibilityLabel}>
      <div ref={el} aria-hidden="true" style={{ position: 'absolute', inset: 0 }} />
      {tilesError ? (
        <View style={{ position: 'absolute', left: 8, right: 8, bottom: 8, backgroundColor: t.c.surface, borderRadius: 10, padding: 8 }}>
          <AppText variant="small">Подложка карты недоступна (нет интернета) — показаны сохранённые данные пилотной зоны.</AppText>
        </View>
      ) : null}
    </View>
  );
}
