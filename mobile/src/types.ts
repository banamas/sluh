// Domain types shared by the offline engine and the API client. Shapes mirror the backend.

export type LonLat = [number, number];
export type Lang = 'ru' | 'kk' | 'en';
export type RiskLevel = 'none' | 'low' | 'medium' | 'high' | 'critical';

export interface Geometry {
  type: 'Point' | 'LineString' | 'Polygon' | 'MultiPolygon' | 'MultiLineString';
  coordinates: any;
}

export interface Feature<P = Record<string, any>> {
  type: 'Feature';
  id?: string;
  geometry: Geometry;
  properties: P;
}

export interface FeatureCollection<P = Record<string, any>> {
  type: 'FeatureCollection';
  features: Feature<P>[];
}

export interface InfraProps {
  id: number;
  type: string;
  name: string | null;
  description: string | null;
  risk_level: RiskLevel;
  source: string;
  source_ref?: string | null;
  is_demo: boolean;
  active: boolean;
  accessibility: Record<string, any>;
  layer: string;
  updated_at: string;
  last_verified_at?: string | null;
}

export interface SegmentProps extends InfraProps {
  street_name: string | null;
  crossing_type: string | null;
  has_traffic_signals: boolean;
}

export interface PoiProps extends InfraProps {
  category: string;
  name_kk: string | null;
  name_en: string | null;
  aliases: string[];
  address: string | null;
  building_id: number | null;
}

export interface EntranceProps extends InfraProps {
  building_id: number | null;
  poi_id: number | null;
  entrance_type: string;
  is_primary: boolean;
  facing_bearing: number | null;
}

export interface ObstacleProps extends InfraProps {
  warning_radius_m: number;
  blocks_passage: boolean;
  voice_warning: string | null;
  voice_warning_kk: string | null;
  voice_warning_en: string | null;
  valid_from: string | null;
  valid_until: string | null;
  demo_role: string | null;
}

export interface ZoneProps extends InfraProps {
  warning_radius_m?: number;
  voice_warning?: string | null;
  valid_until?: string | null;
}

export interface BeaconProps extends InfraProps {
  beacon_type?: 'ibeacon' | 'eddystone' | 'virtual';
  installation_status?: 'planned' | 'virtual_demo' | 'installed' | 'verified' | 'inactive';
  confidence?: number | null;
  uuid: string;
  major: number;
  minor: number;
  tx_power: number;
  zone: string | null;
  purpose: string;
  entrance_id: number | null;
  poi_id: number | null;
  announcement: string | null;
  announcement_kk: string | null;
  announcement_en: string | null;
}

export interface RegionInfo {
  slug: string;
  name: string;
  name_kk?: string | null;
  name_en?: string | null;
  city: string;
  center: LonLat;
  bbox: [number, number, number, number];
  /** Exact coverage polygon (GeoJSON); bbox is only its bounding rectangle. */
  boundary?: { type: 'Polygon' | 'MultiPolygon'; coordinates: any } | null;
  dataset_version?: string | null;
  data_updated_at?: string | null;
  config: Record<string, any>;
  attribution?: string | null;
  data_version: number;
}

export interface RegionBundle {
  format: string;
  generated_at: string;
  region: RegionInfo;
  layers: {
    path_segments: FeatureCollection<SegmentProps>;
    pois: FeatureCollection<PoiProps>;
    entrances: FeatureCollection<EntranceProps>;
    obstacles: FeatureCollection<ObstacleProps>;
    danger_zones: FeatureCollection<ZoneProps>;
    safe_zones: FeatureCollection<ZoneProps>;
    beacons: FeatureCollection<BeaconProps>;
    street_features: FeatureCollection<InfraProps>;
    buildings: FeatureCollection<InfraProps & { address?: string | null }>;
  };
}

export type ManeuverType =
  | 'depart'
  | 'continue'
  | 'slight_left'
  | 'slight_right'
  | 'turn_left'
  | 'turn_right'
  | 'sharp_left'
  | 'sharp_right'
  | 'cross_road'
  | 'stairs'
  | 'road_section'
  | 'arrive';

export interface Maneuver {
  type: ManeuverType;
  distance_along_m: number;
  lon: number;
  lat: number;
  street?: string | null;
  bearing_after?: number | null;
  turn_angle?: number | null;
  has_traffic_signals?: boolean | null;
  length_m?: number | null;
  text?: string;
}

export interface RouteHazard {
  key: string;
  source: 'obstacle' | 'danger_zone';
  type: string;
  severity: RiskLevel;
  distance_along_m: number;
  offset_m: number;
  side: 'left' | 'right' | 'ahead';
  warning_radius_m: number;
  lon: number;
  lat: number;
  name?: string | null;
  description?: string | null;
  voice?: Partial<Record<Lang, string | null>>;
  avoided?: boolean;
  is_demo?: boolean;
  text?: string;
}

export interface EntranceInfo {
  id: number;
  name: string | null;
  entrance_type: string;
  is_primary: boolean;
  lat: number;
  lon: number;
  description?: string | null;
  accessibility?: Record<string, any>;
  is_demo: boolean;
  source: string;
  facing_bearing?: number | null;
}

export interface RouteComparison {
  baseline_distance_m: number;
  baseline_risk: number;
  safest_distance_m: number;
  safest_risk: number;
  extra_m: number;
  safer_alternative_chosen: boolean;
  message: string | null;
}

export interface RoutePlan {
  route_id: number | null;
  region?: string;
  distance_m: number;
  duration_s: number;
  approach_m: number;
  start_snap_m?: number;
  geometry: { type: 'LineString'; coordinates: LonLat[] };
  destination: {
    name: string;
    lat: number;
    lon: number;
    poi_id: number | null;
    entrance: EntranceInfo | null;
    entrances: EntranceInfo[];
  };
  maneuvers: Maneuver[];
  hazards: RouteHazard[];
  summary?: Record<string, number>;
  comparison: RouteComparison;
  computed_offline?: boolean;
  reason?: string;
}

export interface Destination {
  poi_id?: number | null;
  entrance_id?: number | null;
  lat?: number | null;
  lon?: number | null;
  name?: string | null;
}

export interface Fix {
  lon: number;
  lat: number;
  accuracy: number; // metres
  heading?: number | null; // course over ground, degrees
  speed?: number | null; // m/s
  timestamp: number; // ms
  source: 'gps' | 'demo';
}

export type HapticPattern = 'notify' | 'turn' | 'warning' | 'danger' | 'arrival' | 'proximity' | 'sos' | 'tick';
export type SpeechPriority = 'critical' | 'high' | 'normal' | 'low';
