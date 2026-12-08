// Editable layers: geometry kinds, type options and layer-specific attribute fields.
export type FieldKind = 'text' | 'number' | 'bool' | 'select' | 'datetime' | 'list';

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  options?: string[];
  required?: boolean;
}

export interface LayerDef {
  id: string;
  label: string;
  color: string;
  geometry: ('Point' | 'LineString' | 'Polygon')[];
  types: string[];
  fields: FieldDef[];
}

export const RISK = ['none', 'low', 'medium', 'high', 'critical'];
export const RISK_LABEL: Record<string, string> = { none: 'нет', low: 'низкий', medium: 'средний', high: 'высокий', critical: 'критический' };

export const LAYERS: LayerDef[] = [
  {
    id: 'obstacles',
    label: 'Препятствия',
    color: '#ff5c5c',
    geometry: ['Point', 'LineString', 'Polygon'],
    types: ['construction_barrier', 'pit', 'broken_pavement', 'stairs', 'height_drop', 'temporary_barrier', 'closed_passage', 'pole', 'no_sidewalk', 'dangerous_road', 'intersection', 'other'],
    fields: [
      { key: 'warning_radius_m', label: 'Радиус предупреждения, м', kind: 'number' },
      { key: 'blocks_passage', label: 'Перекрывает проход', kind: 'bool' },
      { key: 'voice_warning', label: 'Голосовое предупреждение (ru)', kind: 'text' },
      { key: 'voice_warning_kk', label: 'Голосовое предупреждение (kk)', kind: 'text' },
      { key: 'voice_warning_en', label: 'Голосовое предупреждение (en)', kind: 'text' },
      { key: 'valid_until', label: 'Актуально до', kind: 'datetime' },
    ],
  },
  {
    id: 'entrances',
    label: 'Входы',
    color: '#3ddc97',
    geometry: ['Point'],
    types: ['entrance'],
    fields: [
      { key: 'entrance_type', label: 'Тип входа', kind: 'select', options: ['main', 'side', 'service', 'emergency', 'exit'] },
      { key: 'is_primary', label: 'Основной', kind: 'bool' },
      { key: 'poi_id', label: 'ID объекта (POI)', kind: 'number' },
      { key: 'building_id', label: 'ID здания', kind: 'number' },
      { key: 'facing_bearing', label: 'Азимут двери, °', kind: 'number' },
    ],
  },
  {
    id: 'beacons',
    label: 'BLE-маячки',
    color: '#7cc2ff',
    geometry: ['Point'],
    types: ['ibeacon', 'planned_site', 'virtual'],
    fields: [
      { key: 'installation_status', label: 'Статус (planned — план, map_checked — место проверено на карте, virtual_demo — виртуальный, installed — установлен, verified — проверен на месте, inactive — выключен)', kind: 'select', options: ['planned', 'map_checked', 'virtual_demo', 'installed', 'verified', 'inactive'] },
      { key: 'beacon_type', label: 'Тип маячка', kind: 'select', options: ['ibeacon', 'eddystone', 'virtual'] },
      { key: 'uuid', label: 'UUID (обязателен для installed/verified)', kind: 'text' },
      { key: 'major', label: 'Major', kind: 'number' },
      { key: 'minor', label: 'Minor', kind: 'number' },
      { key: 'confidence', label: 'Уверенность в координатах (0–1)', kind: 'number' },
      { key: 'tx_power', label: 'TX power (дБм на 1 м)', kind: 'number' },
      { key: 'purpose', label: 'Назначение', kind: 'select', options: ['entrance', 'stairs', 'stop', 'crossing', 'landmark', 'embankment', 'ramp'] },
      { key: 'zone', label: 'Зона', kind: 'text' },
      { key: 'entrance_id', label: 'ID входа', kind: 'number' },
      { key: 'announcement', label: 'Объявление (ru)', kind: 'text' },
      { key: 'announcement_kk', label: 'Объявление (kk)', kind: 'text' },
      { key: 'announcement_en', label: 'Объявление (en)', kind: 'text' },
    ],
  },
  {
    id: 'danger_zones',
    label: 'Опасные зоны',
    color: '#ff9f43',
    geometry: ['Polygon'],
    types: ['intersection', 'heavy_traffic', 'construction_zone', 'ice', 'dangerous_road', 'other'],
    fields: [
      { key: 'warning_radius_m', label: 'Радиус предупреждения, м', kind: 'number' },
      { key: 'voice_warning', label: 'Голосовое предупреждение', kind: 'text' },
      { key: 'valid_until', label: 'Актуально до', kind: 'datetime' },
    ],
  },
  {
    id: 'street_features',
    label: 'Особенности доступности',
    color: '#c58cff',
    geometry: ['Point'],
    types: ['railing', 'water_access', 'ramp', 'stairs_marker', 'height_change', 'handrail', 'rest_area', 'bench', 'tactile_tile', 'kerb_lowered', 'bridge', 'traffic_light', 'crossing_point', 'other'],
    fields: [],
  },
  { id: 'safe_zones', label: 'Безопасные зоны', color: '#3ddc97', geometry: ['Polygon'], types: ['pedestrian_zone', 'park', 'campus', 'accessible_route'], fields: [] },
  {
    id: 'pois',
    label: 'Объекты (POI)',
    color: '#c3c2b7',
    geometry: ['Point'],
    types: ['poi'],
    fields: [
      { key: 'category', label: 'Категория', kind: 'select', options: ['university', 'college', 'school', 'pharmacy', 'shop', 'supermarket', 'bus_stop', 'clinic', 'hospital', 'bank', 'atm', 'cafe', 'restaurant', 'post_office', 'library', 'government', 'toilets'], required: true },
      { key: 'aliases', label: 'Синонимы для голоса (через запятую)', kind: 'list' },
      { key: 'address', label: 'Адрес', kind: 'text' },
      { key: 'name_kk', label: 'Название (kk)', kind: 'text' },
      { key: 'name_en', label: 'Название (en)', kind: 'text' },
    ],
  },
];

export const layerById = (id: string) => LAYERS.find((l) => l.id === id)!;

export const TYPE_LABEL: Record<string, string> = {
  railing: 'ограждение / перила у воды',
  water_access: 'спуск к воде',
  ramp: 'пандус',
  stairs_marker: 'лестница (точка)',
  height_change: 'перепад высоты',
  handrail: 'поручень',
  rest_area: 'место отдыха',
  bench: 'скамейка',
  tactile_tile: 'тактильная плитка',
  kerb_lowered: 'понижение бордюра',
  bridge: 'мост / мостик',
};

export const BEACON_STATUS_LABEL: Record<string, string> = {
  planned: 'запланирован',
  map_checked: 'проверен на карте (не установлен)',
  virtual_demo: 'виртуальный (демо)',
  installed: 'установлен',
  verified: 'проверен на месте',
  inactive: 'неактивен',
};
