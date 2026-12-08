"""Load a region package (data/regions/<slug>/) into PostGIS.

A region package is: region.json (+ one or more OSM extracts, optional boundary.geojson,
demo_layer.json and beacon_plan.geojson). Adding a new city means adding a new folder — no code
changes. Re-running is idempotent: OSM-sourced, demo and planned objects of the region are
replaced, while objects created by admins or approved reports stay.

Datasets are versioned: the current one is region.json, earlier ones live in versions/<name>/
(``seed --dataset v1`` rolls the zone back without touching admin-created objects).
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from geoalchemy2.shape import from_shape, to_shape
from shapely.geometry import Point, box, shape
from shapely.ops import unary_union
from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session

from app.importers.osm import OsmLayers, import_osm, load_osm, merge_extracts
from app.models import (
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
from app.services.coverage import area_summary, geodesic_length_m, load_boundary, to_geojson

log = logging.getLogger(__name__)

REPLACEABLE_SOURCES = ("osm", "demo", "plan")


def _g(geom) -> Any:
    return from_shape(geom, srid=4326)


def read_meta(region_dir: Path, dataset: str | None = None) -> tuple[dict[str, Any], Path]:
    """region.json of the current dataset, or of ``versions/<dataset>/`` (rollback). Returns the
    metadata and the directory that file references inside it are relative to."""
    if region_dir.parent.name == "versions":  # called from a snapshot: versions live next to the root
        region_dir = region_dir.parent.parent
    path = region_dir / "region.json"
    if dataset:
        current = json.loads(path.read_text(encoding="utf-8"))
        if not str(current.get("dataset_version", "")).startswith(dataset):
            path = region_dir / "versions" / dataset / "region.json"
            if not path.exists():
                raise FileNotFoundError(f"dataset {dataset!r} not found: {path}")
    return json.loads(path.read_text(encoding="utf-8")), path.parent


def extract_refs(meta: dict[str, Any]) -> list[dict[str, Any]]:
    if meta.get("osm_extracts"):
        return list(meta["osm_extracts"])
    return [{"file": meta["osm_extract"]}]


def load_layers(base_dir: Path, meta: dict[str, Any]) -> tuple[OsmLayers, Any, dict[str, Any]]:
    """Merge the dataset's OSM extracts and import them clipped to the coverage boundary."""
    raws = [load_osm((base_dir / ref["file"]).resolve()) for ref in extract_refs(meta)]
    raw = merge_extracts(raws)
    boundary = load_boundary(base_dir, meta)
    layers = import_osm(raw, tuple(meta["center"]), boundary=boundary)
    return layers, boundary, raw


def coverage_stats(base_dir: Path, meta: dict[str, Any], layers: OsmLayers, boundary: Any, raw: dict) -> dict:
    """Facts about the coverage, stored in region.config["coverage"] for the map-status page."""
    water = unary_union(layers.water) if layers.water else None
    land = boundary.difference(water) if water is not None else boundary
    zones: dict[str, Any] = {}
    if meta.get("boundary"):
        fc = json.loads((base_dir / meta["boundary"]).read_text(encoding="utf-8"))
        for f in fc.get("features", []):
            role = f.get("properties", {}).get("role")
            if role and role != "coverage":
                g = shape(f["geometry"])
                zones[role] = {"name": f["properties"].get("name"), "area": area_summary(g), "geometry": to_geojson(g)}
    network_m = sum(geodesic_length_m(list(s["geom"].coords)) for s in layers.path_segments)
    tagged_m = sum(
        geodesic_length_m(list(s["geom"].coords))
        for s in layers.path_segments
        if set(s.get("accessibility") or {}) - {"bridge"}
    )
    stamps = [e["timestamp"] for e in raw["elements"] if e.get("timestamp")]
    out: dict[str, Any] = {
        "dataset_version": meta.get("dataset_version"),
        "boundary_kind": "polygon" if meta.get("boundary") else "bbox",
        "area": area_summary(boundary),
        "land_area": area_summary(land),
        "water_area": area_summary(water.intersection(boundary) if water is not None else None),
        "boundary": to_geojson(boundary),
        "zones": zones,
        "extracts": [{**r, "file": Path(r["file"]).name} for r in extract_refs(meta)],
        "latest_osm_edit": max(stamps) if stamps else None,
        "network_length_m": round(network_m, 1),
        "network_with_osm_accessibility_tags_m": round(tagged_m, 1),
        "dropped_outside_boundary": layers.dropped_outside,
    }
    if meta.get("previous_dataset"):
        try:
            pmeta, pdir = read_meta(base_dir, meta["previous_dataset"])
            out["previous"] = {
                "dataset_version": pmeta.get("dataset_version"),
                "area": area_summary(load_boundary(pdir, pmeta)),
            }
        except FileNotFoundError:
            pass
    return out


def upsert_region(
    db: Session, region_dir: Path, meta: dict[str, Any] | None = None, base_dir: Path | None = None
) -> Region:
    if meta is None:
        meta, base_dir = read_meta(region_dir)
    base_dir = base_dir or region_dir
    region = db.scalar(select(Region).where(Region.slug == meta["slug"]))
    if region is None:
        region = Region(slug=meta["slug"])
        db.add(region)
    region.name = meta["name"]
    region.name_kk = meta.get("name_kk")
    region.name_en = meta.get("name_en")
    region.city = meta["city"]
    region.country = meta.get("country", "KZ")
    region.timezone = meta.get("timezone", "Asia/Almaty")
    region.default_language = meta.get("default_language", "ru")
    region.is_pilot = meta.get("is_pilot", True)
    region.bbox = _g(box(*meta["bbox"]))
    region.boundary = _g(load_boundary(base_dir, meta))
    region.center = _g(Point(*meta["center"]))
    region.config = meta.get("config", {})
    region.attribution = meta.get("osm_attribution")
    region.dataset_version = meta.get("dataset_version")
    dates = [r["downloaded_at"] for r in extract_refs(meta) if r.get("downloaded_at")]
    region.data_updated_at = datetime.fromisoformat(max(dates)).replace(tzinfo=UTC) if dates else None
    db.flush()
    return region


def load_region(db: Session, region_dir: Path, with_demo: bool = True, dataset: str | None = None) -> dict[str, int]:
    meta, base_dir = read_meta(region_dir, dataset)
    region = upsert_region(db, region_dir, meta, base_dir)
    rid = region.id

    for model in (Beacon, Entrance, Poi, StreetFeature, PathSegment, Obstacle, DangerZone, SafeZone, Building):
        q = delete(model).where(model.region_id == rid, model.source.in_(REPLACEABLE_SOURCES))
        if model is Beacon:
            # A plan site that a person has moved on (checked on the map, installed, verified) is kept.
            q = q.where(or_(Beacon.source != "plan", Beacon.installation_status == "planned"))
        db.execute(q)
    db.flush()

    layers, boundary, raw = load_layers(base_dir, meta)
    counts: dict[str, int] = {}

    building_rows: dict[str, Building] = {}
    for b in layers.buildings:
        row = Building(
            region_id=rid, **{k: v for k, v in b.items() if not k.startswith("_") and k != "geom"}, geom=_g(b["geom"])
        )
        db.add(row)
        building_rows[b["source_ref"]] = row
    db.flush()
    counts["buildings"] = len(building_rows)

    poi_rows: dict[str, Poi] = {}
    for p in layers.pois:
        b = p.get("_building")
        row = Poi(
            region_id=rid,
            **{k: v for k, v in p.items() if not k.startswith("_") and k != "geom"},
            geom=_g(p["geom"]),
            building_id=building_rows[b["source_ref"]].id if b else None,
        )
        db.add(row)
        poi_rows[p["source_ref"]] = row
    db.flush()
    counts["pois"] = len(poi_rows)

    entrance_rows: dict[str, Entrance] = {}
    for e in layers.entrances:
        b = e.get("_building")
        b_row = building_rows.get(b["source_ref"]) if b else None
        poi = next((p for p in poi_rows.values() if b_row is not None and p.building_id == b_row.id), None)
        row = Entrance(
            region_id=rid,
            **{k: v for k, v in e.items() if not k.startswith("_") and k != "geom"},
            geom=_g(e["geom"]),
            building_id=b_row.id if b_row else None,
            poi_id=poi.id if poi else None,
        )
        db.add(row)
        entrance_rows[e["source_ref"]] = row
    counts["entrances"] = len(entrance_rows)

    for s in layers.path_segments:
        db.add(PathSegment(region_id=rid, **{k: v for k, v in s.items() if k != "geom"}, geom=_g(s["geom"])))
    counts["path_segments"] = len(layers.path_segments)
    for f in layers.street_features:
        db.add(StreetFeature(region_id=rid, **{k: v for k, v in f.items() if k != "geom"}, geom=_g(f["geom"])))
    counts["street_features"] = len(layers.street_features)
    db.flush()

    demo_file = base_dir / meta.get("demo_layer", "demo_layer.json")
    if with_demo and demo_file.exists():
        counts.update(
            _apply_demo_layer(
                db, rid, json.loads(demo_file.read_text(encoding="utf-8")), building_rows, poi_rows, entrance_rows
            )
        )
        region.config = {**region.config, "demo": json.loads(demo_file.read_text(encoding="utf-8")).get("scenario", {})}

    plan_file = base_dir / meta["beacon_plan"] if meta.get("beacon_plan") else None
    if plan_file is not None and plan_file.exists():
        counts["planned_beacons"] = _apply_beacon_plan(db, rid, json.loads(plan_file.read_text(encoding="utf-8")))

    region.config = {**region.config, "coverage": coverage_stats(base_dir, meta, layers, boundary, raw)}
    region.data_version = (region.data_version or 0) + 1
    db.flush()
    return counts


def _apply_beacon_plan(db: Session, rid: int, fc: dict) -> int:
    """Proposed installation sites. Status "planned": no radio identifiers, never fire. Sites already
    progressed by a person (map_checked / installed / verified) are kept as they are."""
    kept = set(
        db.scalars(select(Beacon.source_ref).where(Beacon.region_id == rid, Beacon.source == "plan")).all()
    )
    n = 0
    for f in fc.get("features", []):
        p = f.get("properties", {})
        if p.get("ref") and p.get("ref") in kept:
            continue
        db.add(
            Beacon(
                region_id=rid,
                type="planned_site",
                beacon_type=p.get("beacon_type", "ibeacon"),
                installation_status="planned",
                name=p.get("name"),
                description=p.get("description"),
                geom=_g(shape(f["geometry"])),
                purpose=p.get("purpose", "landmark"),
                zone=p.get("zone"),
                source="plan",
                source_ref=p.get("ref"),
                is_demo=False,
                accessibility={"basis": p["basis"]} if p.get("basis") else {},
            )
        )
        n += 1
    db.flush()
    return n


def _apply_demo_layer(
    db: Session, rid: int, demo: dict, buildings: dict, pois: dict, entrances: dict
) -> dict[str, int]:
    now = datetime.now(UTC)
    common = {"region_id": rid, "source": "demo", "is_demo": True}

    for a in demo.get("poi_aliases", []):
        poi = pois.get(a["match_source_ref"])
        if poi:
            poi.aliases = sorted(set((poi.aliases or []) + a.get("aliases", [])))
            poi.name_kk = a.get("name_kk") or poi.name_kk
            poi.name_en = a.get("name_en") or poi.name_en

    for e in demo.get("entrances", []):
        b = buildings.get(e.get("building_source_ref"))
        p = pois.get(e.get("poi_source_ref"))
        row = Entrance(
            **common,
            type="entrance",
            name=e["name"],
            description=e.get("description"),
            entrance_type=e.get("entrance_type", "side"),
            is_primary=e.get("is_primary", False),
            geom=_g(Point(e["lon"], e["lat"])),
            building_id=b.id if b else None,
            poi_id=p.id if p else None,
            source_ref=e["ref"],
            accessibility=e.get("accessibility", {}),
        )
        db.add(row)
        entrances[e["ref"]] = row
    db.flush()

    # Real OSM entrances of demo POIs get linked to the POI so "главный вход" resolves.
    for a in demo.get("poi_aliases", []):
        poi = pois.get(a["match_source_ref"])
        if poi and poi.building_id:
            for ent in entrances.values():
                if ent.building_id == poi.building_id and ent.poi_id is None:
                    ent.poi_id = poi.id

    for o in demo.get("obstacles", []):
        db.add(
            Obstacle(
                **common,
                type=o["type"],
                name=o.get("name"),
                description=o.get("description"),
                risk_level=o.get("risk_level", "medium"),
                geom=_g(shape(o["geometry"])),
                warning_radius_m=o.get("warning_radius_m", 20),
                blocks_passage=o.get("blocks_passage", False),
                voice_warning=o.get("voice_warning"),
                voice_warning_kk=o.get("voice_warning_kk"),
                voice_warning_en=o.get("voice_warning_en"),
                valid_from=now,
                valid_until=now + timedelta(days=o.get("valid_days", 30)),
                active=o.get("active", True),
                demo_role=o.get("demo_role"),
                source_ref=o["ref"],
            )
        )
    for z in demo.get("danger_zones", []):
        db.add(
            DangerZone(
                **common,
                type=z["type"],
                name=z.get("name"),
                description=z.get("description"),
                risk_level=z.get("risk_level", "medium"),
                geom=_g(shape(z["geometry"])),
                warning_radius_m=z.get("warning_radius_m", 15),
                voice_warning=z.get("voice_warning"),
                source_ref=z["ref"],
            )
        )
    for z in demo.get("safe_zones", []):
        db.add(
            SafeZone(
                **common,
                type=z["type"],
                name=z.get("name"),
                description=z.get("description"),
                risk_level="none",
                geom=_g(shape(z["geometry"])),
                source_ref=z["ref"],
            )
        )
    db.flush()

    for bcn in demo.get("beacons", []):
        ent = entrances.get(bcn.get("entrance_source_ref") or bcn.get("entrance_ref") or "")
        db.add(
            Beacon(
                **common,
                type="ibeacon",
                beacon_type="virtual",
                installation_status="virtual_demo",
                name=bcn["name"],
                description=bcn.get("announcement"),
                uuid=bcn["uuid"].upper(),
                major=bcn["major"],
                minor=bcn["minor"],
                geom=_g(Point(bcn["lon"], bcn["lat"])),
                purpose=bcn.get("purpose", "landmark"),
                zone=bcn.get("zone"),
                entrance_id=ent.id if ent else None,
                poi_id=ent.poi_id if ent else None,
                announcement=bcn.get("announcement"),
                announcement_kk=bcn.get("announcement_kk"),
                announcement_en=bcn.get("announcement_en"),
                source_ref=bcn["ref"],
            )
        )
    db.flush()
    return {
        "demo_obstacles": len(demo.get("obstacles", [])),
        "demo_beacons": len(demo.get("beacons", [])),
        "demo_entrances": len(demo.get("entrances", [])),
        "demo_zones": len(demo.get("danger_zones", [])) + len(demo.get("safe_zones", [])),
    }


def region_center(region: Region) -> tuple[float, float]:
    c = to_shape(region.center)
    return (c.x, c.y)
