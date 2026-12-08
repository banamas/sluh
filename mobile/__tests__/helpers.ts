import bundleJson from '../assets/data/region-bundle.json';
import { RegionData } from '../src/routing/regionData';
import type { LonLat, RegionBundle } from '../src/types';

// Real coordinates from the OpenStreetMap extract of the Kokshetau pilot zone.
export const STOP_UNIVERMAG: LonLat = [69.3769255, 53.2825673];
export const KU_MAIN_ENTRANCE: LonLat = [69.3706017, 53.2833539];

export function freshRegion(): RegionData {
  return new RegionData(JSON.parse(JSON.stringify(bundleJson)) as RegionBundle);
}

export function universityPoiId(region: RegionData): number {
  const poi = region.pois.find((p) => (p.properties.aliases ?? []).includes('университет'));
  if (!poi) throw new Error('university POI with alias not found in bundle');
  return poi.properties.id;
}
