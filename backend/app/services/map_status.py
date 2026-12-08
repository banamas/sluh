"""Live "map status" figures computed from the database for the admin page "Состояние карты SLUH".

Ordinary map objects (OSM/demo/admin) and objects verified on site for accessibility are counted
separately and are never added together.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import UTC, datetime
from typing import Any

from geoalchemy2 import Geography
from geoalchemy2.shape import to_shape
from sqlalchemy import and_, cast, func, literal, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session

from app.models import (
    BEACON_STATUSES,
    INFRA_MODELS,
    Beacon,
    Building,
    DangerZone,
    Entrance,
    Obstacle,
    PathSegment,
    Poi,
    Region,
    Route,
    SafeZone,
    StreetFeature,
)
from app.services.routing import PedestrianGraph
from app.services.topology import approach_checks, find_gaps, gap_summary

LAYER_LABELS = {
    "buildings": "Здания",
    "entrances": "Входы",
    "pois": "Объекты (POI)",
    "path_segments": "Пешеходные участки",
    "street_features": "Точечные объекты улицы",
    "obstacles": "Препятствия",
    "danger_zones": "Опасные зоны",
    "safe_zones": "Безопасные зоны",
    "beacons": "Маячки",
}


def network_components(graph: PedestrianGraph) -> dict[str, Any]:
    length: dict[int, float] = defaultdict(float)
    sample: dict[int, tuple[float, float]] = {}
    for e in graph.edges:
        c = graph.component[e.u]
        length[c] += e.length
        sample.setdefault(c, e.a)
    total = sum(length.values()) or 1.0
    main = graph.main_component
    isolated = sorted(((c, m) for c, m in length.items() if c != main), key=lambda x: -x[1])
    return {
        "components": len(length),
        "main_component_length_m": round(length[main], 1),
        "main_component_share": round(length[main] / total, 4),
        "isolated_fragments": len(isolated),
        "isolated_length_m": round(sum(m for _, m in isolated), 1),
        "largest_isolated": [
            {"length_m": round(m, 1), "lon": round(sample[c][0], 6), "lat": round(sample[c][1], 6)}
            for c, m in isolated[:5]
        ],
    }


def beacon_stats(db: Session, region_id: int | None = None) -> dict[str, int]:
    q = select(Beacon.installation_status, func.count()).group_by(Beacon.installation_status)
    if region_id is not None:
        q = q.where(Beacon.region_id == region_id)
    counts = dict.fromkeys(BEACON_STATUSES, 0)
    for status, n in db.execute(q).all():
        counts[status] = n
    # A beacon switched off by an admin is "inactive" whatever its stored status was.
    off = (
        select(func.count())
        .select_from(Beacon)
        .where(Beacon.active.is_(False), Beacon.installation_status != "inactive")
    )
    if region_id is not None:
        off = off.where(Beacon.region_id == region_id)
    counts["switched_off"] = db.scalar(off) or 0
    counts["physical_total"] = counts["installed"] + counts["verified"]
    return counts


def topology_status(db: Session, region: Region, graph: PedestrianGraph) -> dict[str, Any]:
    """Likely network gaps and how close entrances / stops / crossings are to the walking network."""
    rid = region.id
    boundary = to_shape(region.boundary) if region.boundary is not None else None
    refs = dict(db.execute(select(PathSegment.id, PathSegment.source_ref).where(PathSegment.region_id == rid)).all())
    gaps = find_gaps(graph, boundary=boundary, ref_of=lambda i: refs.get(i))
    places: list[tuple[str, str | None, float, float]] = []
    for name, g in db.execute(select(Entrance.name, Entrance.geom).where(Entrance.region_id == rid, Entrance.active.is_(True))):
        p = to_shape(g)
        places.append(("entrance", name, p.x, p.y))
    for name, g in db.execute(
        select(Poi.name, Poi.geom).where(Poi.region_id == rid, Poi.category == "bus_stop", Poi.active.is_(True))
    ):
        p = to_shape(g).representative_point()
        places.append(("bus_stop", name, p.x, p.y))
    for g in db.scalars(
        select(StreetFeature.geom).where(
            StreetFeature.region_id == rid, StreetFeature.type.in_(("crossing_point", "crossing_signals"))
        )
    ):
        p = to_shape(g)
        places.append(("crossing_point", None, p.x, p.y))
    return {"gaps": gap_summary(gaps, top=10), "approaches": approach_checks(graph, places)}


def map_status(db: Session, region: Region, graph: PedestrianGraph | None) -> dict[str, Any]:
    rid = region.id
    now = datetime.now(UTC)

    def cnt(model, *where) -> int:
        return db.scalar(select(func.count()).select_from(model).where(model.region_id == rid, *where)) or 0

    def length_m(*where) -> float:
        return float(
            db.scalar(
                select(func.coalesce(func.sum(func.ST_Length(cast(PathSegment.geom, Geography))), 0)).where(
                    PathSegment.region_id == rid, PathSegment.active.is_(True), *where
                )
            )
            or 0
        )

    obstacle_now = and_(
        Obstacle.active.is_(True),
        or_(Obstacle.valid_until.is_(None), Obstacle.valid_until > now),
        or_(Obstacle.valid_from.is_(None), Obstacle.valid_from <= now),
    )
    no_a11y = cast(literal("{}"), JSONB)
    tagged = PathSegment.accessibility.op("-")("bridge") != no_a11y
    net_m = length_m()
    tagged_m = length_m(tagged)
    map_objects = {
        "buildings": cnt(Building),
        "buildings_with_address": cnt(Building, Building.address.is_not(None)),
        "pois_with_address": cnt(Poi, Poi.address.is_not(None)),
        "entrances": cnt(Entrance),
        "entrances_osm": cnt(Entrance, Entrance.source == "osm"),
        "entrances_demo": cnt(Entrance, Entrance.is_demo.is_(True)),
        "sidewalks": cnt(PathSegment, PathSegment.type == "sidewalk"),
        "footways": cnt(PathSegment, PathSegment.type.in_(("footway", "path", "pedestrian", "tactile_path"))),
        "crossings": cnt(PathSegment, PathSegment.type == "crosswalk"),
        "crossings_with_signals": cnt(
            PathSegment, PathSegment.type == "crosswalk", PathSegment.has_traffic_signals.is_(True)
        ),
        "crossing_points": cnt(StreetFeature, StreetFeature.type.in_(("crossing_point", "crossing_signals"))),
        "bus_stops": cnt(Poi, Poi.category == "bus_stop"),
        "pois": cnt(Poi),
        "stairs": cnt(PathSegment, PathSegment.type == "stairs"),
        "ramps": cnt(PathSegment, PathSegment.type == "ramp") + cnt(StreetFeature, StreetFeature.type == "ramp"),
        "benches": cnt(StreetFeature, StreetFeature.type == "bench"),
        "road_segments": cnt(PathSegment, PathSegment.type.like("road_%")),
    }
    hazards = {
        "obstacles_active": cnt(Obstacle, obstacle_now),
        "obstacles_active_demo": cnt(Obstacle, obstacle_now, Obstacle.is_demo.is_(True)),
        "obstacles_active_real": cnt(Obstacle, obstacle_now, Obstacle.is_demo.is_(False)),
        "obstacles_expired": cnt(Obstacle, Obstacle.valid_until.is_not(None), Obstacle.valid_until <= now),
        "obstacles_total": cnt(Obstacle),
        "danger_zones": cnt(DangerZone, DangerZone.active.is_(True)),
        "safe_zones": cnt(SafeZone, SafeZone.active.is_(True)),
    }
    verified = {layer: cnt(model, model.last_verified_at.is_not(None)) for layer, model in INFRA_MODELS.items()}
    last_edit = max(
        (
            d
            for d in (
                db.scalar(select(func.max(m.updated_at)).where(m.region_id == rid)) for m in INFRA_MODELS.values()
            )
            if d
        ),
        default=None,
    )
    cov = (region.config or {}).get("coverage", {})
    return {
        "region": {
            "slug": region.slug,
            "name": region.name,
            "city": region.city,
            "dataset_version": region.dataset_version,
            "data_updated_at": region.data_updated_at.isoformat() if region.data_updated_at else None,
            "data_version": region.data_version,
            "attribution": region.attribution,
            "last_object_change": last_edit.isoformat() if last_edit else None,
        },
        "coverage": {
            "boundary_kind": cov.get("boundary_kind"),
            "area": cov.get("area"),
            "land_area": cov.get("land_area"),
            "water_area": cov.get("water_area"),
            "previous": cov.get("previous"),
            "zones": cov.get("zones", {}),
            "boundary": cov.get("boundary"),
            "extracts": cov.get("extracts", []),
            "latest_osm_edit": cov.get("latest_osm_edit"),
        },
        "network": {
            "length_m": round(net_m, 1),
            "with_osm_accessibility_tags_m": round(tagged_m, 1),
            "with_osm_accessibility_tags_share": round(tagged_m / net_m, 4) if net_m else None,
            "connectivity": network_components(graph) if graph is not None else None,
            "topology": topology_status(db, region, graph) if graph is not None else None,
        },
        "map_objects": map_objects,
        "hazards": hazards,
        "beacons": beacon_stats(db, rid),
        "verified_accessibility": {
            "by_layer": verified,
            "total": sum(verified.values()),
            # A share of *territory* would need surveyed polygons; it is not computed to avoid a made-up number.
            "territory_share": None,
            "territory_share_note": "Не вычисляется: нет полевого обследования территории. Показана доля сети с OSM-атрибутами.",
        },
        "routes": {
            "total": cnt(Route),
            "completed": cnt(Route, Route.status == "completed"),
            "demo": cnt(Route, Route.is_demo.is_(True)),
        },
        "labels": LAYER_LABELS,
        "computed_at": now.isoformat(),
    }
