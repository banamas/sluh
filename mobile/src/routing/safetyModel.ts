// Safety weighting rules — identical to backend app/services/safety_model.py.
import type { RiskLevel } from '../types';

export const KIND_FACTOR: Record<string, number> = {
  sidewalk: 1.0,
  footway: 1.0,
  pedestrian: 0.97,
  tactile_path: 0.9,
  ramp: 1.0,
  path: 1.15,
  crosswalk: 1.0,
  stairs: 1.3,
  road_service: 1.7,
  road_residential: 1.9,
  road_main: 8.0,
  approach: 1.0,
};

export const KIND_PENALTY: Record<string, number> = { stairs: 35, road_main: 60 };

const CROSSING_PENALTY: Record<string, number> = {
  traffic_signals: 12,
  marked: 30,
  zebra: 30,
  uncontrolled: 35,
  unmarked: 60,
};

export const SEVERITY_FACTOR: Record<RiskLevel, number> = { none: 1, low: 1.15, medium: 1.6, high: 3.5, critical: 8 };
export const SEVERITY_PENALTY: Record<RiskLevel, number> = { none: 0, low: 4, medium: 25, high: 140, critical: 600 };
export const DANGER_ZONE_FACTOR: Record<RiskLevel, number> = { none: 1, low: 1.2, medium: 1.8, high: 3, critical: 6 };
export const SAFE_ZONE_FACTOR = 0.92;
export const OBSTACLE_INFLUENCE_M = 6;
export const BLOCKING_TYPES = new Set(['closed_passage']);

export function crossingPenalty(type: string | null | undefined, signals: boolean): number {
  if (signals) return CROSSING_PENALTY.traffic_signals;
  return type && type in CROSSING_PENALTY ? CROSSING_PENALTY[type] : 35;
}
