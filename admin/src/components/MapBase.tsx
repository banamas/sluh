import maplibregl, { type GeoJSONSource, type Map as MlMap } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { type ReactNode, useEffect, useRef } from 'react';

export const EMPTY = { type: 'FeatureCollection', features: [] } as const;

export function setData(map: MlMap | null, id: string, data: any) {
  const s = map?.getSource(id) as GeoJSONSource | undefined;
  s?.setData(data ?? EMPTY);
}

/** OSM raster basemap + a callback to add the page's own sources/layers once loaded. */
export function MapBase({ center, onReady, onClick, children, cursor }: { center: [number, number]; onReady: (m: MlMap) => void; onClick?: (e: maplibregl.MapMouseEvent, m: MlMap) => void; children?: ReactNode; cursor?: string }) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const clickRef = useRef(onClick);
  clickRef.current = onClick;

  useEffect(() => {
    if (!el.current) return;
    const map = new maplibregl.Map({
      container: el.current,
      style: {
        version: 8,
        sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, attribution: '© OpenStreetMap contributors', maxzoom: 19 } },
        layers: [
          { id: 'bg', type: 'background', paint: { 'background-color': '#10161e' } },
          { id: 'osm', type: 'raster', source: 'osm', paint: { 'raster-saturation': -0.4 } },
        ],
      },
      center,
      zoom: 16,
    });
    map.addControl(new maplibregl.NavigationControl(), 'top-right');
    map.on('load', () => onReady(map));
    map.on('click', (e) => clickRef.current?.(e, map));
    mapRef.current = map;
    return () => map.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (mapRef.current) mapRef.current.getCanvas().style.cursor = cursor ?? '';
  }, [cursor]);

  return (
    <div className="map" role="application" aria-label="Карта пилотной зоны">
      <div ref={el} style={{ position: 'absolute', inset: 0 }} />
      {children}
    </div>
  );
}
