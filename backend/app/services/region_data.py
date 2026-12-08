"""Region data access: graph cache, active hazards and GeoJSON serialization."""

from __future__ import annotations

import threading
from datetime import UTC, datetime
from typing import Any

from geoalchemy2.shape import to_shape
from shapely.geometry import mapping
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import AppError
from app.models import (
    INFRA_MODELS,
    Beacon,
    Building,
    DangerZone,
    Entrance,
    Obstacle,
    PathSegment,
    Poi,
    Region,
    SafeZone,
    StreetFeature,
)
from app.services.routing import HazardInput, PedestrianGraph, SegmentInput

_graph_cache: dict[tuple[int, int], PedestrianGraph] = {}
_lock = threading.Lock()


def get_region(db: Session, slug: str | None = None) -> Region:
    slug = slug or get_settings().default_region
    region = db.scalar(select(Region).where(Region.slug == slug))
    if region is None:
        raise AppError(404, "region_not_found", "Зона покрытия не найдена. Данные ещё не загружены.")
    return region


def coverage_geom():
    """Exact coverage polygon of a region (falls back to the bbox for regions without one)."""
    return func.coalesce(Region.boundary, Region.bbox)


def region_for_point(db: Session, lon: float, lat: float) -> Region | None:
    pt = func.ST_SetSRID(func.ST_MakePoint(lon, lat), 4326)
    return db.scalar(select(Region).where(func.ST_Covers(coverage_geom(), pt)).limit(1))


def in_coverage(db: Session, region: Region, lon: float, lat: float) -> bool:
    pt = func.ST_SetSRID(func.ST_MakePoint(lon, lat), 4326)
    return bool(db.scalar(select(func.ST_Covers(coverage_geom(), pt)).where(Region.id == region.id)))


def center_of(region: Region) -> tuple[float, float]:
    c = to_shape(region.center)
    return (c.x, c.y)


def bump_version(db: Session, region_id: int) -> None:
    region = db.get(Region, region_id)
    if region:
        region.data_version = (region.data_version or 0) + 1


def graph_for(db: Session, region: Region) -> PedestrianGraph:
    key = (region.id, region.data_version)
    with _lock:
        g = _graph_cache.get(key)
    if g is not None:
        return g
    rows = db.scalars(select(PathSegment).where(PathSegment.region_id == region.id, PathSegment.active.is_(True))).all()
    segments = [
        SegmentInput(
            r.id, r.type, list(to_shape(r.geom).coords), r.street_name, bool(r.has_traffic_signals), r.crossing_type
        )
        for r in rows
    ]
    g = PedestrianGraph(segments, center_of(region))
    with _lock:
        for k in [k for k in _graph_cache if k[0] == region.id]:
            del _graph_cache[k]
        _graph_cache[key] = g
    return g


def _valid_now(model):
    now = datetime.now(UTC)
    conds = [model.active.is_(True)]
    if hasattr(model, "valid_until"):
        conds.append(or_(model.valid_until.is_(None), model.valid_until > now))
    if hasattr(model, "valid_from"):
        conds.append(or_(model.valid_from.is_(None), model.valid_from <= now))
    return and_(*conds)


def active_hazards(db: Session, region: Region) -> list[HazardInput]:
    out: list[HazardInput] = []
    for o in db.scalars(select(Obstacle).where(Obstacle.region_id == region.id, _valid_now(Obstacle))):
        out.append(
            HazardInput(
                key=f"obstacle:{o.id}",
                source="obstacle",
                type=o.type,
                severity=o.risk_level,
                geom=to_shape(o.geom),
                warning_radius_m=o.warning_radius_m or 20,
                blocks_passage=o.blocks_passage,
                name=o.name,
                description=o.description,
                voice={"ru": o.voice_warning, "kk": o.voice_warning_kk, "en": o.voice_warning_en},
                is_demo=o.is_demo,
            )
        )
    for z in db.scalars(select(DangerZone).where(DangerZone.region_id == region.id, _valid_now(DangerZone))):
        out.append(
            HazardInput(
                f"danger_zone:{z.id}",
                "danger_zone",
                z.type,
                z.risk_level,
                to_shape(z.geom),
                z.warning_radius_m or 15,
                False,
                z.name,
                z.description,
                {"ru": z.voice_warning},
                z.is_demo,
            )
        )
    for z in db.scalars(select(SafeZone).where(SafeZone.region_id == region.id, SafeZone.active.is_(True))):
        out.append(
            HazardInput(
                f"safe_zone:{z.id}",
                "safe_zone",
                z.type,
                "none",
                to_shape(z.geom),
                0,
                False,
                z.name,
                z.description,
                {},
                z.is_demo,
            )
        )
    return out


# --- serialization --------------------------------------------------------------------------
COMMON = (
    "id",
    "type",
    "name",
    "description",
    "risk_level",
    "source",
    "source_ref",
    "is_demo",
    "active",
    "accessibility",
    "last_verified_at",
)
EXTRA_FIELDS: dict[type, tuple[str, ...]] = {
    Building: ("address", "levels"),
    Entrance: ("building_id", "poi_id", "entrance_type", "is_primary", "facing_bearing"),
    Poi: ("category", "name_kk", "name_en", "aliases", "address", "building_id", "opening_hours"),
    PathSegment: (
        "street_name",
        "surface",
        "width_m",
        "lit",
        "tactile_paving",
        "crossing_type",
        "has_traffic_signals",
        "incline",
    ),
    StreetFeature: (),
    Obstacle: (
        "warning_radius_m",
        "blocks_passage",
        "voice_warning",
        "voice_warning_kk",
        "voice_warning_en",
        "valid_from",
        "valid_until",
        "demo_role",
        "report_id",
    ),
    DangerZone: ("warning_radius_m", "voice_warning", "valid_until"),
    SafeZone: (),
    Beacon: (
        "beacon_type",
        "installation_status",
        "confidence",
        "uuid",
        "major",
        "minor",
        "tx_power",
        "zone",
        "purpose",
        "entrance_id",
        "poi_id",
        "announcement",
        "announcement_kk",
        "announcement_en",
    ),
}

LAYER_OF = {v: k for k, v in INFRA_MODELS.items()}


def _json(v: Any) -> Any:
    if isinstance(v, datetime):
        return v.isoformat()
    return v


def to_feature(row: Any, simplify_m: float | None = None) -> dict[str, Any]:
    model = type(row)
    geom = to_shape(row.geom)
    if simplify_m:
        geom = geom.simplify(simplify_m / 111_000, preserve_topology=True)
    props = {f: _json(getattr(row, f)) for f in COMMON + EXTRA_FIELDS.get(model, ())}
    props["layer"] = LAYER_OF.get(model)
    props["updated_at"] = _json(row.updated_at)
    return {"type": "Feature", "id": f"{LAYER_OF.get(model)}:{row.id}", "geometry": mapping(geom), "properties": props}


def feature_collection(rows: list[Any], **kw: Any) -> dict[str, Any]:
    return {"type": "FeatureCollection", "features": [to_feature(r, **kw) for r in rows]}
