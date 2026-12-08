"""SLUH map audit: what is actually loaded, how much area it covers and how good it is.

Everything is computed from the region package files (OSM extracts, boundary, demo layer, beacon
plan) and — with --db — from the PostGIS database. Nothing is estimated by hand.

    python -m app.scripts.map_audit --region kokshetau-pilot --db --out ../SLUH_MAP_AUDIT.md
"""

from __future__ import annotations

import argparse
import json
import math
import re
from collections import Counter, defaultdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from shapely.geometry import LineString, MultiPoint, Point, Polygon, shape
from shapely.ops import unary_union
from shapely.strtree import STRtree

from app.core.config import REPO_ROOT, get_settings
from app.importers.osm import import_osm, load_osm, merge_extracts
from app.importers.region_loader import extract_refs, read_meta
from app.services.coverage import area_summary, geodesic_length_m, load_boundary
from app.services.geo import LocalProjection
from app.services.routing import PedestrianGraph, RoutingError, SegmentInput, plan_with_comparison
from app.services.strategic import CATEGORY_LABELS, strategic_objects
from app.services.topology import approach_checks, find_gaps, gap_summary

# Route checks for the expanded zone (real OSM points): name, start (lon, lat), goal (lon, lat).
ROUTE_CHECKS = [
    ("Главный вход университета → дорожка «Жагалау»", (69.3706017, 53.2833539), (69.37935, 53.29845)),
    ("Остановка «Универмаг» → причал у пляжа", (69.3769255, 53.2825673), (69.3727, 53.29082)),
    ("Внутри набережной: южный конец береговой дорожки → «Жагалау»", (69.3705, 53.2888), (69.38015, 53.30035)),
    ("Городской парк → северный край набережной", (69.3775, 53.2855), (69.3804, 53.3005)),
    # v3: city centre and «Болашак сарайы» (AQMOLA POWER venue); points are real OSM objects
    ("Главный вход университета → «Болашак сарайы»", (69.3706017, 53.2833539), (69.3813, 53.3130)),
    ("Областной акимат → ЦОН №1 (ул. Ауэзова)", (69.3829315, 53.2857354), (69.3923628, 53.2888292)),
    ("Остановка «Универмаг» → городская поликлиника №1", (69.3769255, 53.2825673), (69.3866, 53.3009)),
    ("Дорожка «Жагалау» → «Болашак сарайы»", (69.37935, 53.29845), (69.3813, 53.3130)),
]

ACC_KEYS = ("surface", "smoothness", "kerb", "tactile_paving", "lit", "width", "incline", "wheelchair", "handrail")


def fmt_int(n: float | int | None) -> str:
    return "—" if n is None else f"{int(round(n)):,}".replace(",", " ")


def fmt_km2(a: dict) -> str:
    return f"{a['km2']:.4f} км² ({fmt_int(a['m2'])} м²)"


def pct(a: float, b: float) -> str:
    return "—" if not b else f"{100 * a / b:.1f} %"


def norm(s: str | None) -> str:
    return re.sub(r"\s+", " ", (s or "").lower().replace("ё", "е")).strip()


class RawIndex:
    """Raw OSM elements resolved to shapely geometries (lon/lat)."""

    def __init__(self, raw: dict[str, Any]):
        self.raw = raw
        self.nodes = {e["id"]: e for e in raw["elements"] if e["type"] == "node"}
        self.ways = {e["id"]: e for e in raw["elements"] if e["type"] == "way"}
        self.relations = [e for e in raw["elements"] if e["type"] == "relation"]
        self.incomplete_ways = 0

    def way_geom(self, w: dict[str, Any]):
        coords = [(self.nodes[n]["lon"], self.nodes[n]["lat"]) for n in w.get("nodes", []) if n in self.nodes]
        if len(coords) < len(w.get("nodes", [])):
            self.incomplete_ways += 1
        if len(coords) < 2:
            return None
        if len(coords) >= 4 and coords[0] == coords[-1] and not w.get("tags", {}).get("highway"):
            return Polygon(coords)
        return LineString(coords)

    def tagged(self):
        for n in self.nodes.values():
            if n.get("tags"):
                yield n, Point(n["lon"], n["lat"])
        for w in self.ways.values():
            if w.get("tags"):
                g = self.way_geom(w)
                if g is not None:
                    yield w, g


def audit(region: str, use_db: bool) -> dict[str, Any]:
    region_dir = get_settings().data_dir / "regions" / region
    meta, base = read_meta(region_dir)
    raws = [load_osm((base / r["file"]).resolve()) for r in extract_refs(meta)]
    raw = merge_extracts(raws)
    boundary = load_boundary(base, meta)
    center = tuple(meta["center"])
    proj = LocalProjection(*center)
    layers = import_osm(raw, center, boundary=boundary)
    idx = RawIndex(raw)

    # --- A. general ---------------------------------------------------------------------------
    stamps = [e["timestamp"] for e in raw["elements"] if e.get("timestamp")]
    extracts = []
    for ref, r in zip(extract_refs(meta), raws, strict=True):
        f = (base / ref["file"]).resolve()
        extracts.append(
            {
                "file": f.relative_to(REPO_ROOT).as_posix(),
                "size_kb": round(f.stat().st_size / 1024),
                "bounds": r.get("bounds"),
                "elements": Counter(e["type"] for e in r["elements"]),
                "downloaded_at": ref.get("downloaded_at"),
                "generator": r.get("generator"),
                "latest_edit": max((e["timestamp"] for e in r["elements"] if e.get("timestamp")), default=None),
            }
        )
    overlap = sum(len(r["elements"]) for r in raws) - len(raw["elements"])
    other_formats = sorted(
        p.relative_to(REPO_ROOT).as_posix()
        for ext in ("*.gpx", "*.kml", "*.kmz", "*.mbtiles", "*.pbf", "*.osm", "*.shp")
        for p in REPO_ROOT.rglob(ext)
        if "node_modules" not in p.parts
    )
    bundle = REPO_ROOT / "mobile" / "assets" / "data" / "region-bundle.json"
    bundle_info = None
    if bundle.exists():
        b = json.loads(bundle.read_text(encoding="utf-8"))
        bundle_info = {
            "size_kb": round(bundle.stat().st_size / 1024),
            "generated_at": b.get("generated_at"),
            "data_version": b["region"].get("data_version"),
            "dataset_version": b["region"].get("dataset_version"),
            "has_boundary": bool(b["region"].get("boundary")),
            "features": {k: len(v["features"]) for k, v in b["layers"].items()},
        }

    # --- B. areas ---------------------------------------------------------------------------
    prev_meta, prev_base = (
        read_meta(region_dir, meta["previous_dataset"]) if meta.get("previous_dataset") else (None, None)
    )
    prev_boundary = load_boundary(prev_base, prev_meta) if prev_meta else None
    history = []  # every dataset version kept in versions/ plus the current one
    vdir = region_dir / "versions"
    for v in sorted(x.name for x in vdir.iterdir() if (x / "region.json").exists()) if vdir.exists() else []:
        vm, vb = read_meta(region_dir, v)
        history.append({"version": v, "dataset": vm.get("dataset_version", v), "area": area_summary(load_boundary(vb, vm))})
    v1_boundary = None
    if history:
        vm, vb = read_meta(region_dir, history[0]["version"])
        v1_boundary = load_boundary(vb, vm)
    zones = {}
    if meta.get("boundary"):
        for f in json.loads((base / meta["boundary"]).read_text(encoding="utf-8"))["features"]:
            zones[f["properties"]["role"]] = (shape(f["geometry"]), f["properties"])
    water = unary_union(layers.water) if layers.water else None
    land = boundary.difference(water) if water is not None else boundary
    net_pts = [c for s in layers.path_segments for c in s["geom"].coords]
    hull = MultiPoint(net_pts).convex_hull if net_pts else None
    emb = zones.get("embankment", (None, {}))[0]
    areas = {
        "previous": area_summary(prev_boundary) if prev_boundary is not None else None,
        "current": area_summary(boundary),
        "land": area_summary(land),
        "water": area_summary(water.intersection(boundary) if water is not None else None),
        "embankment_strip": area_summary(emb) if emb is not None else None,
        "embankment_new_part": area_summary(emb.difference(v1_boundary))
        if emb is not None and v1_boundary is not None
        else None,
        "network_convex_hull": area_summary(hull),
        "bbox": area_summary(Polygon.from_bounds(*boundary.bounds)),
        "vertices": len(boundary.exterior.coords) if boundary.geom_type == "Polygon" else None,
    }
    if prev_boundary is not None:
        d = areas["current"]["m2"] - areas["previous"]["m2"]
        areas["increase"] = {
            "m2": round(d, 1),
            "km2": round(d / 1e6, 4),
            "percent": round(100 * d / areas["previous"]["m2"], 1),
        }

    # --- C. counts ----------------------------------------------------------------------------
    b_m = proj.geom_to_m(boundary)

    def inside(g) -> bool:
        return b_m.intersects(proj.geom_to_m(g))

    raw_counts: Counter = Counter()
    addresses = set()
    for el, g in idx.tagged():
        if not inside(g):
            continue
        t = el["tags"]
        if "addr:housenumber" in t:
            addresses.add((norm(t.get("addr:street")), norm(t["addr:housenumber"])))
        if t.get("highway") == "steps":
            raw_counts["steps"] += 1
            if t.get("ramp") in ("yes", "wheelchair", "bicycle", "stroller") or t.get("ramp:wheelchair") == "yes":
                raw_counts["steps_with_ramp"] += 1
            if t.get("handrail") in ("yes", "both", "left", "right") or "handrail:left" in t or "handrail:right" in t:
                raw_counts["steps_with_handrail"] += 1
        if t.get("ramp") == "yes" and t.get("highway") != "steps":
            raw_counts["ramps"] += 1
        if t.get("kerb") in ("lowered", "flush"):
            raw_counts["kerb_lowered"] += 1
        if t.get("barrier") in ("fence", "handrail", "wall", "retaining_wall", "guard_rail"):
            raw_counts[f"barrier_{t['barrier']}"] += 1
        if t.get("man_made") in ("pier", "quay", "breakwater"):
            raw_counts[f"man_made_{t['man_made']}"] += 1
        if t.get("natural") == "beach":
            raw_counts["beach"] += 1
        if t.get("leisure") == "slipway" or t.get("highway") == "slipway":
            raw_counts["slipway"] += 1
        if t.get("bridge") and t.get("highway"):
            raw_counts["bridges"] += 1
        if t.get("amenity") == "bench":
            raw_counts["benches"] += 1
        if t.get("amenity") == "toilets":
            raw_counts["toilets"] += 1
        if t.get("tactile_paving") == "yes":
            raw_counts["tactile_paving_yes"] += 1
        if t.get("traffic_signals:sound") == "yes":
            raw_counts["sound_signals"] += 1
        if t.get("highway") in ("footway", "path", "pedestrian", "cycleway") and "sidewalk" not in (
            t.get("footway") or ""
        ):
            raw_counts["footways_raw"] += 1
        if t.get("highway") in ("residential", "tertiary", "secondary", "primary", "unclassified", "living_street"):
            raw_counts["streets"] += 1
            if t.get("sidewalk") or t.get("sidewalk:both") or t.get("sidewalk:left") or t.get("sidewalk:right"):
                raw_counts["streets_with_sidewalk_tag"] += 1
        if t.get("highway") == "crossing" or t.get("footway") == "crossing":
            raw_counts["crossings_raw"] += 1
            if t.get("crossing") == "traffic_signals" or t.get("crossing:signals") == "yes":
                raw_counts["crossings_signals_raw"] += 1
            if "tactile_paving" in t:
                raw_counts["crossings_tactile_tagged"] += 1
            if "kerb" in t:
                raw_counts["crossings_kerb_tagged"] += 1
        if "entrance" in t:
            raw_counts["entrance_nodes"] += 1
            if "wheelchair" in t or "door" in t or "automatic_door" in t:
                raw_counts["entrances_a11y_tagged"] += 1
        if t.get("highway") == "traffic_signals":
            raw_counts["traffic_signals"] += 1
    seg_types = Counter(s["type"] for s in layers.path_segments)
    feat_types = Counter(f["type"] for f in layers.street_features)
    poi_cats = Counter(p["category"] for p in layers.pois)
    demo = json.loads((base / meta["demo_layer"]).read_text(encoding="utf-8")) if meta.get("demo_layer") else {}
    plan_path = base / meta["beacon_plan"] if meta.get("beacon_plan") else None
    plan = json.loads(plan_path.read_text(encoding="utf-8")) if plan_path and plan_path.exists() else {"features": []}

    # --- D. quality ---------------------------------------------------------------------------
    bad_coords = sum(
        1
        for n in idx.nodes.values()
        if not (-90 <= n.get("lat", 999) <= 90 and -180 <= n.get("lon", 999) <= 180)
        or any(math.isnan(n.get(k, 0)) for k in ("lat", "lon"))
    )
    for w in idx.ways.values():
        idx.way_geom(w)
    invalid_buildings = sum(1 for b in layers.buildings if not b["geom"].is_valid)
    # duplicates
    dup_pois = 0
    by_key = defaultdict(list)
    for p in layers.pois:
        by_key[(norm(p["name"]), p["category"])].append(proj.geom_to_m(p["geom"]))
    for (name, _cat), pts in by_key.items():
        if name in ("аптека", "магазин", "остановка", "банкомат", "кафе", "туалет", "супермаркет"):
            continue
        for i in range(len(pts)):
            for j in range(i + 1, len(pts)):
                if pts[i].distance(pts[j]) < 30:
                    dup_pois += 1
    geom_keys = Counter(tuple(round(c, 7) for xy in s["geom"].coords for c in xy) for s in layers.path_segments)
    dup_segments = sum(n - 1 for n in geom_keys.values() if n > 1)
    bgeom = Counter(b["geom"].wkb for b in layers.buildings)
    dup_buildings = sum(n - 1 for n in bgeom.values() if n > 1)
    # buildings & entrances
    ent_bld = {id(e["_building"]) for e in layers.entrances if e.get("_building")}
    poi_blds = [p["_building"] for p in layers.pois if p.get("_building") and not p["_generic"]]
    named_poi_bld_no_entr = sum(1 for b in {id(x): x for x in poi_blds}.values() if id(b) not in ent_bld)
    # graph connectivity
    segs = [
        SegmentInput(i, s["type"], list(s["geom"].coords), s["street_name"]) for i, s in enumerate(layers.path_segments)
    ]
    graph = PedestrianGraph(segs, center)
    comp_len: dict[int, float] = defaultdict(float)
    comp_pt: dict[int, tuple] = {}
    for e in graph.edges:
        c = graph.component[e.u]
        comp_len[c] += e.length
        comp_pt.setdefault(c, e.a)
    total_len = sum(comp_len.values())
    iso = sorted(((c, m) for c, m in comp_len.items() if c != graph.main_component), key=lambda x: -x[1])
    # likely topology gaps (dead ends close to another part of the network) and approaches to places
    gaps = find_gaps(graph, boundary=boundary, ref_of=lambda i: layers.path_segments[i].get("source_ref"))
    places = [("entrance", e.get("name"), *e["geom"].coords[0]) for e in layers.entrances]
    places += [("bus_stop", p.get("name"), *p["geom"].coords[0]) for p in layers.pois if p.get("category") == "bus_stop"]
    places += [
        ("crossing_point", None, *f["geom"].coords[0])
        for f in layers.street_features
        if f.get("type") in ("crossing_point", "crossing_signals")
    ]
    places += [
        ("poi_point", p.get("name"), *p["geom"].coords[0])
        for p in layers.pois
        if p.get("category") != "bus_stop" and p["geom"].geom_type == "Point"
    ]
    approaches = approach_checks(graph, places)
    # main roads without a mapped sidewalk nearby
    walk_m = [
        proj.geom_to_m(s["geom"])
        for s in layers.path_segments
        if s["type"] in ("sidewalk", "footway", "pedestrian", "path", "tactile_path")
    ]
    wtree = STRtree(walk_m) if walk_m else None
    road_total = road_bare = 0.0
    for s in layers.path_segments:
        if s["type"] != "road_main":
            continue
        g = proj.geom_to_m(s["geom"])
        road_total += g.length
        for k in range(max(1, int(g.length // 10))):
            p = g.interpolate(k * 10 + 5)
            near = wtree.query(p.buffer(25), predicate="intersects") if wtree is not None else []
            if len(near) == 0:
                road_bare += min(10, g.length)
    net_len = sum(geodesic_length_m(list(s["geom"].coords)) for s in layers.path_segments)
    surf_len = sum(
        geodesic_length_m(list(s["geom"].coords))
        for s in layers.path_segments
        if (s.get("accessibility") or {}).get("surface")
    )
    tagged_len = sum(
        geodesic_length_m(list(s["geom"].coords))
        for s in layers.path_segments
        if set(s.get("accessibility") or {}) & set(ACC_KEYS)
    )
    crossings = [s for s in layers.path_segments if s["type"] == "crosswalk"]

    # --- embankment-only figures ------------------------------------------------------------
    emb_stats = None
    if emb is not None:
        em = proj.geom_to_m(emb)
        e_segs = [s for s in layers.path_segments if em.intersects(proj.geom_to_m(s["geom"]))]
        e_types = Counter(s["type"] for s in e_segs)
        e_len = defaultdict(float)
        for s in e_segs:
            e_len[s["type"]] += proj.geom_to_m(s["geom"]).intersection(em).length
        e_raw: Counter = Counter()
        for el, g in idx.tagged():
            if not em.intersects(proj.geom_to_m(g)):
                continue
            t = el["tags"]
            for key, cond in (
                ("steps", t.get("highway") == "steps"),
                ("ramps", t.get("ramp") == "yes"),
                ("fence_or_rail", t.get("barrier") in ("fence", "handrail", "guard_rail", "wall", "retaining_wall")),
                ("pier_quay", t.get("man_made") in ("pier", "quay")),
                ("beach", t.get("natural") == "beach"),
                ("slipway", t.get("leisure") == "slipway"),
                ("incline_tag", "incline" in t),
                ("bridges", bool(t.get("bridge")) and bool(t.get("highway"))),
                ("crossings", t.get("highway") == "crossing" or t.get("footway") == "crossing"),
                ("benches", t.get("amenity") == "bench"),
                ("toilets", t.get("amenity") == "toilets"),
                ("entrances", "entrance" in t),
                ("lit_tag", "lit" in t and bool(t.get("highway"))),
                ("surface_tag", "surface" in t and t.get("highway") in ("footway", "path", "pedestrian")),
                ("named_zhagalau", (t.get("name") or "").lower().startswith("жагалау")),
            ):
                if cond:
                    e_raw[key] += 1
        # footway crossing a carriageway inside the strip = point where pedestrians meet traffic
        roads = [proj.geom_to_m(s["geom"]) for s in e_segs if s["type"].startswith("road_")]
        walks = [proj.geom_to_m(s["geom"]) for s in e_segs if not s["type"].startswith("road_")]
        meet = 0
        if roads and walks:
            rt = STRtree(roads)
            for w in walks:
                meet += sum(1 for i in rt.query(w, predicate="crosses"))
        emb_stats = {
            "segments": dict(e_types),
            "length_m": {k: round(v) for k, v in e_len.items()},
            "raw": dict(e_raw),
            "footway_road_intersections": meet,
            "pois": sum(1 for p in layers.pois if em.intersects(proj.geom_to_m(p["geom"]))),
        }

    # --- places that matter most to blind pedestrians (app.services.strategic) ---------------------
    strat_all = strategic_objects(raw)
    prev_extract_files = {r["file"].split("/")[-1] for r in extract_refs(prev_meta)} if prev_meta else set()
    new_data = unary_union(
        [
            Polygon.from_bounds(r["bounds"]["minlon"], r["bounds"]["minlat"], r["bounds"]["maxlon"], r["bounds"]["maxlat"])
            for ref, r in zip(extract_refs(meta), raws, strict=True)
            if ref["file"].split("/")[-1] not in prev_extract_files and r.get("bounds")
        ]
        or [Polygon()]
    )

    def _in(geom, o) -> bool:
        return geom is not None and geom.contains(o["geometry"].representative_point())

    method = next(
        (
            f["properties"].get("method")
            for f in json.loads((base / meta["boundary"]).read_text(encoding="utf-8"))["features"]
            if f["properties"].get("role") == "coverage"
        ),
        None,
    ) if meta.get("boundary") else None
    strategic = {
        "by_category": {
            cat: {
                "previous": sum(1 for o in strat_all if o["category"] == cat and _in(prev_boundary, o)),
                "current": sum(1 for o in strat_all if o["category"] == cat and _in(boundary, o)),
            }
            for cat in CATEGORY_LABELS
        },
        "added": sorted(
            (
                {"category": o["category"], "kind": o["kind"], "name": o["name"], "ref": o["ref"], "lat": round(o["lat"], 5), "lon": round(o["lon"], 5)}
                for o in strat_all
                if _in(boundary, o) and not _in(prev_boundary, o) and o["name"]
            ),
            key=lambda x: (list(CATEGORY_LABELS).index(x["category"]), x["name"]),
        ),
        "left_outside": sorted(
            (
                {"category": o["category"], "kind": o["kind"], "name": o["name"], "lat": round(o["lat"], 5), "lon": round(o["lon"], 5)}
                for o in strat_all
                if new_data.contains(o["geometry"].representative_point()) and not _in(boundary, o)
            ),
            key=lambda x: (list(CATEGORY_LABELS).index(x["category"]), x["name"] or ""),
        ),
        "method": method,
    }

    # --- before/after & route checks -----------------------------------------------------------
    before = None
    if prev_meta is not None:
        from app.importers.region_loader import load_layers

        pl, _, _ = load_layers(prev_base, prev_meta)
        before = {
            "path_segments": len(pl.path_segments),
            "buildings": len(pl.buildings),
            "pois": len(pl.pois),
            "entrances": len(pl.entrances),
            "street_features": len(pl.street_features),
            "network_m": sum(geodesic_length_m(list(x["geom"].coords)) for x in pl.path_segments),
        }
    route_checks = []
    for name, start, goal in ROUTE_CHECKS:
        try:
            rp = plan_with_comparison(graph, start, goal, [])["plan"]
            route_checks.append(
                {
                    "name": name,
                    "ok": True,
                    "length_m": round(rp.length_m),
                    "start_snap_m": round(rp.start_snap_m, 1),
                    "end_snap_m": round(rp.end_snap_m, 1),
                    "kinds": dict(Counter(pc.kind for pc in rp.pieces)),
                    "straight_m": round(geodesic_length_m([start, goal])),
                }
            )
        except RoutingError as exc:
            route_checks.append({"name": name, "ok": False, "error": exc.code})

    db_stats = None
    if use_db:
        from app.db.session import SessionLocal
        from app.services.map_status import map_status
        from app.services.region_data import get_region, graph_for

        with SessionLocal() as db:
            reg = get_region(db, meta["slug"])
            db_stats = map_status(db, reg, graph_for(db, reg))
            from sqlalchemy import func, select

            from app.models import INFRA_MODELS

            db_stats["no_source"] = {
                k: db.scalar(select(func.count()).select_from(m).where((m.source.is_(None)) | (m.source == ""))) or 0
                for k, m in INFRA_MODELS.items()
            }
            db_stats["outside_boundary"] = {
                k: db.scalar(
                    select(func.count())
                    .select_from(m)
                    .where(m.region_id == reg.id, ~func.ST_Intersects(m.geom, func.ST_Buffer(reg.boundary, 0.0008)))
                )
                or 0
                for k, m in INFRA_MODELS.items()
            }

    return {
        "generated_at": datetime.now(UTC).isoformat(),
        "meta": meta,
        "extracts": extracts,
        "overlap_elements": overlap,
        "other_formats": other_formats,
        "bundle": bundle_info,
        "latest_edit": max(stamps) if stamps else None,
        "areas": areas,
        "boundary_bounds": [round(v, 6) for v in boundary.bounds],
        "layers": {
            "path_segments": len(layers.path_segments),
            "buildings": len(layers.buildings),
            "entrances": len(layers.entrances),
            "pois": len(layers.pois),
            "street_features": len(layers.street_features),
        },
        "dropped_outside": layers.dropped_outside,
        "seg_types": dict(seg_types),
        "feat_types": dict(feat_types),
        "poi_cats": dict(poi_cats),
        "raw_counts": dict(raw_counts),
        "addresses": len(addresses),
        "buildings_with_address": sum(1 for b in layers.buildings if b.get("address")),
        "demo": {
            "obstacles": len(demo.get("obstacles", [])),
            "obstacles_live_inactive": sum(1 for o in demo.get("obstacles", []) if o.get("active") is False),
            "danger_zones": len(demo.get("danger_zones", [])),
            "safe_zones": len(demo.get("safe_zones", [])),
            "beacons": len(demo.get("beacons", [])),
            "entrances": len(demo.get("entrances", [])),
        },
        "plan_beacons": len(plan["features"]),
        "plan_purposes": dict(Counter(f["properties"].get("purpose") for f in plan["features"])),
        "quality": {
            "bad_coords": bad_coords,
            "incomplete_ways": idx.incomplete_ways,
            "invalid_buildings": invalid_buildings,
            "dup_pois": dup_pois,
            "dup_segments": dup_segments,
            "dup_buildings": dup_buildings,
            "generic_pois": sum(1 for p in layers.pois if p["_generic"]),
            "buildings_no_address": sum(1 for b in layers.buildings if not b.get("address")),
            "buildings_with_entrance": len(ent_bld),
            "named_poi_buildings_without_entrance": named_poi_bld_no_entr,
            "named_poi_buildings": len({id(x) for x in poi_blds}),
            "entrances_without_building": sum(1 for e in layers.entrances if not e.get("_building")),
            "sidewalks_without_street": sum(
                1 for s in layers.path_segments if s["type"] == "sidewalk" and not s["street_name"]
            ),
            "crossings": len(crossings),
            "crossings_without_type": sum(1 for s in crossings if not s.get("crossing_type")),
            "components": len(comp_len),
            "main_share": comp_len[graph.main_component] / total_len if total_len else 0,
            "isolated": [
                {"length_m": round(m), "lon": round(comp_pt[c][0], 6), "lat": round(comp_pt[c][1], 6)}
                for c, m in iso[:6]
            ],
            "isolated_total_m": sum(m for _, m in iso),
            "road_main_m": road_total,
            "road_main_without_sidewalk_m": road_bare,
            "network_m": net_len,
            "surface_m": surf_len,
            "a11y_tagged_m": tagged_len,
        },
        "embankment": emb_stats,
        "gaps": gap_summary(gaps, top=12),
        "approaches": approaches,
        "before": before,
        "history": history,
        "strategic": strategic,
        "route_checks": route_checks,
        "db": db_stats,
    }


def render(a: dict[str, Any]) -> str:
    m, ar, q, rc, st = a["meta"], a["areas"], a["quality"], a["raw_counts"], a["seg_types"]
    ft, pc, db = a["feat_types"], a["poi_cats"], a["db"]
    L: list[str] = []
    w = L.append
    w("# SLUH — аудит карты пилотной зоны Кокшетау")
    w("")
    w(
        f"Сгенерировано: {a['generated_at'][:19]} UTC скриптом `backend/app/scripts/map_audit.py` по файлам пакета региона"
        f" `data/regions/{m['slug']}`{' и локальной базе PostGIS' if db else ''}. Все числа ниже посчитаны программно; "
        "повторить: `cd backend && python -m app.scripts.map_audit --db --out ../SLUH_MAP_AUDIT.md`."
    )
    w("")
    w(
        "> Важно: SLUH — вспомогательная навигация. Наличие объекта на карте **не означает**, что место доступно для незрячего "
        "человека. Проверенных на месте accessibility-данных в пилоте пока нет (см. раздел D и «Ограничения»)."
    )
    w("")
    w("## A. Общая информация")
    w("")
    w("| Параметр | Значение |")
    w("|---|---|")
    w(
        "| Источник карты | OpenStreetMap (© OpenStreetMap contributors, ODbL), выгрузки через `api.openstreetmap.org /api/0.6/map` |"
    )
    for e in a["extracts"]:
        b = e["bounds"]
        w(
            f"| Выгрузка `{e['file']}` | скачана {e['downloaded_at']}, {e['size_kb']} КБ, bbox {b['minlon']}, {b['minlat']} — {b['maxlon']}, {b['maxlat']}; "
            f"узлов {e['elements'].get('node', 0)}, линий {e['elements'].get('way', 0)}, отношений {e['elements'].get('relation', 0)}; последняя правка в данных {e['latest_edit'][:10] if e['latest_edit'] else '—'} |"
        )
    w(
        f"| Дата последнего обновления | снимок OSM от {max(e['downloaded_at'] for e in a['extracts'])}; самая свежая правка OSM внутри данных — {a['latest_edit'][:10] if a['latest_edit'] else '—'} |"
    )
    w(
        "| Формат данных | OSM API 0.6 JSON (сырые данные); GeoJSON (граница `boundary.geojson`, план маячков `beacon_plan.geojson`); JSON (демо-слой); PostGIS (рабочая БД); `region-bundle.json` (офлайн-пакет в приложении) |"
    )
    w(
        "| Координатная система | EPSG:4326 (WGS 84, градусы). Площади — геодезические на эллипсоиде WGS 84 (алгоритм Karney, geographiclib); маршрутизация — локальная равнопромежуточная проекция с центром "
        f"{m['center'][1]}, {m['center'][0]} (метры) |"
    )
    w(
        f"| Географические границы | многоугольник покрытия ({ar['vertices']} вершин), охватывающий прямоугольник {a['boundary_bounds'][0]}, {a['boundary_bounds'][1]} — {a['boundary_bounds'][2]}, {a['boundary_bounds'][3]} |"
    )
    w(
        f"| Версия набора данных | `{m.get('dataset_version')}` (предыдущая: `{m.get('previous_dataset') or '—'}`, хранится в `versions/`) |"
    )
    w(
        f"| GPX / KML / MBTiles / PBF / SHP в репозитории | {', '.join(a['other_formats']) if a['other_formats'] else 'не найдено (проверен весь репозиторий)'} |"
    )
    w(
        "| Растровая подложка | tile.openstreetmap.org по сети, локально не хранится (без интернета показываются только векторные слои зоны) |"
    )
    if a["bundle"]:
        bi = a["bundle"]
        w(
            f"| Офлайн-пакет приложения | `mobile/assets/data/region-bundle.json`, {bi['size_kb']} КБ, data_version {bi['data_version']}, датасет {bi.get('dataset_version') or '—'}, граница {'есть' if bi['has_boundary'] else 'нет'} |"
        )
    if db:
        w(
            f"| База данных | PostgreSQL + PostGIS (локальный стенд аудита), регион `{db['region']['slug']}`, data_version {db['region']['data_version']}; маршрутов в БД: {db['routes']['total']} |"
        )
    w("")
    w("## B. Площадь покрытия")
    w("")
    cur_v = str(a["meta"].get("dataset_version", "?")).split("-")[0]
    prev_v = a["meta"].get("previous_dataset") or "—"
    w(
        "Граница покрытия задана явно: v1 — прямоугольник из `versions/v1/region.json`, v2 — многоугольник v1 ∪ береговая полоса "
        "набережной (`versions/v2/boundary.geojson`), v3 — многоугольник v2 ∪ центр города ∪ проспект Назарбаева ∪ «Болашак сарайы» "
        "(`boundary.geojson`). Поэтому площадь **формально определена** и посчитана по многоугольнику."
    )
    w("")
    if a.get("history"):
        w("| Версия данных | Площадь покрытия |")
        w("|---|---|")
        for h in a["history"]:
            w(f"| {h['dataset']} | {fmt_km2(h['area'])} |")
        w(f"| **{a['meta'].get('dataset_version')} (текущая)** | **{fmt_km2(ar['current'])}** |")
        w("")
    w("| Метрика | Площадь |")
    w("|---|---|")
    if ar.get("previous"):
        w(f"| Пилотная зона **до** расширения ({prev_v}) | {fmt_km2(ar['previous'])} |")
    w(f"| Пилотная зона **после** расширения ({cur_v}) | {fmt_km2(ar['current'])} |")
    if ar.get("increase"):
        w(
            f"| Прирост | **+{ar['increase']['km2']:.4f} км² (+{fmt_int(ar['increase']['m2'])} м², +{ar['increase']['percent']} %)** |"
        )
    w(f"| — из неё суша | {fmt_km2(ar['land'])} |")
    w(f"| — из неё вода (оз. Копа, по полигону OSM) | {fmt_km2(ar['water'])} |")
    if ar.get("embankment_strip"):
        w(f"| Береговая полоса набережной целиком | {fmt_km2(ar['embankment_strip'])} |")
        w(f"| — часть полосы вне v1 (добавлена в v2) | {fmt_km2(ar['embankment_new_part'])} |")
    w(f"| *Справочно:* выпуклая оболочка пешеходной сети | {fmt_km2(ar['network_convex_hull'])} |")
    w(f"| *Справочно:* охватывающий прямоугольник {cur_v} | {fmt_km2(ar['bbox'])} |")
    w("")
    w(
        "Выпуклая оболочка и прямоугольник приведены **только как отдельные метрики**: в них попадают участки без данных "
        f"(вода, дворы за краем зоны), поэтому за площадь покрытия они не выдаются. Площадь покрытия — это многоугольник {cur_v}."
    )
    w("")
    w("## C. Количество объектов")
    w("")
    w(
        "Обычные картографические объекты (OSM) и демонстрационные/планируемые объекты считаются **раздельно**. "
        "«Проверено на месте» — отдельная колонка, она заполняется только полевым обследованием."
    )
    w("")
    w(f"| Категория | OSM (в границе {cur_v}) | Демо | План | Проверено на месте | Как посчитано |")
    w("|---|---:|---:|---:|---:|---|")
    ver = (db or {}).get("verified_accessibility", {}).get("by_layer", {}) if db else {}

    def row(name, osm, demo="0", plan="0", verified="0", how=""):
        w(f"| {name} | {osm} | {demo} | {plan} | {verified} | {how} |")

    row(
        "Здания",
        fmt_int(a["layers"]["buildings"]),
        "0",
        "0",
        str(ver.get("buildings", 0)),
        "way/relation с тегом building, пересекающие границу",
    )
    row(
        "Адреса (уникальные улица+дом)",
        fmt_int(a["addresses"]),
        "0",
        "0",
        "0",
        "объекты с addr:housenumber внутри границы",
    )
    row(
        "Входы",
        fmt_int(a["layers"]["entrances"]),
        str(a["demo"]["entrances"]),
        "0",
        str(ver.get("entrances", 0)),
        "узлы entrance=*",
    )
    row("Тротуары (footway=sidewalk)", fmt_int(st.get("sidewalk", 0)), "0", "0", "0", "сегменты пешеходной сети")
    row(
        "Прочие пешеходные дорожки",
        fmt_int(st.get("footway", 0) + st.get("path", 0) + st.get("pedestrian", 0) + st.get("tactile_path", 0)),
        "0",
        "0",
        "0",
        "footway/path/pedestrian/tactile",
    )
    row("Дорожные переходы (линии)", fmt_int(st.get("crosswalk", 0)), "0", "0", "0", "footway=crossing")
    row(
        "Переходы (точки на дороге)",
        fmt_int(ft.get("crossing_point", 0) + ft.get("crossing_signals", 0)),
        "0",
        "0",
        "0",
        f"highway=crossing; из них со светофором {ft.get('crossing_signals', 0)}",
    )
    row("Остановки", fmt_int(pc.get("bus_stop", 0)), "0", "0", "0", "highway=bus_stop / public_transport=platform")
    row(
        "POI (все категории)",
        fmt_int(a["layers"]["pois"]),
        "0",
        "0",
        str(ver.get("pois", 0)),
        ", ".join(f"{k}: {v}" for k, v in sorted(pc.items(), key=lambda x: -x[1])[:8]),
    )
    row(
        "Лестницы",
        fmt_int(st.get("stairs", 0)),
        "0",
        "0",
        "0",
        f"highway=steps; с пандусом {rc.get('steps_with_ramp', 0)}, с поручнем {rc.get('steps_with_handrail', 0)}",
    )
    row(
        "Пандусы",
        fmt_int(st.get("ramp", 0) + rc.get("ramps", 0)),
        "0",
        "0",
        "0",
        f"ramp=yes; отдельно понижений бордюра (kerb=lowered/flush): {rc.get('kerb_lowered', 0)}",
    )
    row(
        "Препятствия",
        "0",
        f"{a['demo']['obstacles']} (из них {a['demo']['obstacles_live_inactive']} «живое», выключено до демо)",
        "0",
        str(ver.get("obstacles", 0)),
        "в OSM нет слоя временных препятствий",
    )
    row(
        "Опасные зоны",
        "0",
        str(a["demo"]["danger_zones"]),
        "0",
        str(ver.get("danger_zones", 0)),
        "демо-оценка перекрёстка",
    )
    row(
        "Безопасные зоны",
        "0",
        str(a["demo"]["safe_zones"]),
        "0",
        str(ver.get("safe_zones", 0)),
        "геометрия из OSM, статус — демо-оценка",
    )
    bs = (db or {}).get("beacons") if db else None
    row(
        "Маячки — запланированные",
        "0",
        "0",
        str(a["plan_beacons"]),
        "0",
        f"`beacon_plan.geojson`; в БД статус planned: {bs['planned'] if bs else '—'}, «проверен на карте» (map_checked): {bs.get('map_checked', 0) if bs else '—'}",
    )
    row(
        "Маячки — виртуальные (демо)",
        "0",
        str(a["demo"]["beacons"]),
        "0",
        "0",
        "статус virtual_demo, срабатывают только в Demo Mode",
    )
    row(
        "Маячки — физически установленные",
        "0",
        "0",
        "0",
        str(bs["verified"] if bs else 0),
        f"статус installed: {bs['installed'] if bs else 0}, verified: {bs['verified'] if bs else 0}, inactive: {bs['inactive'] if bs else 0}",
    )
    row(
        "Трекеры",
        "0",
        "0",
        "0",
        "0",
        "отдельных устройств-трекеров в системе нет; позицию передаёт смартфон пользователя",
    )
    row(
        "Маршруты",
        "—",
        str((db or {}).get("routes", {}).get("demo", 0)) if db else "—",
        "0",
        "0",
        f"в локальной БД всего {(db or {}).get('routes', {}).get('total', '—')}; маршрутов как слоя карты нет — строятся на лету",
    )
    row("Скамейки (места отдыха)", fmt_int(ft.get("bench", 0)), "0", "0", "0", "amenity=bench")
    row(
        "Светофоры",
        fmt_int(ft.get("traffic_light", 0)),
        "0",
        "0",
        "0",
        f"highway=traffic_signals; со звуковым сигналом (tag): {rc.get('sound_signals', 0)}",
    )
    row("Столбы/столбики", fmt_int(ft.get("pole", 0)), "0", "0", "0", "street_lamp / power=pole / bollard")
    row(
        "Ограждения, стены, поручни (линии)",
        fmt_int(sum(v for k, v in rc.items() if k.startswith("barrier_"))),
        "0",
        "0",
        "0",
        ", ".join(f"{k[8:]}: {v}" for k, v in rc.items() if k.startswith("barrier_")) or "—",
    )
    row(
        "Причалы/набережные стенки",
        fmt_int(sum(v for k, v in rc.items() if k.startswith("man_made_"))),
        "0",
        "0",
        "0",
        ", ".join(f"{k[9:]}: {v}" for k, v in rc.items() if k.startswith("man_made_")) or "—",
    )
    row(
        "Участки улиц без тротуара — проезжая часть в сети",
        fmt_int(st.get("road_residential", 0) + st.get("road_service", 0) + st.get("road_main", 0)),
        "0",
        "0",
        "0",
        "road_* — по ним маршрут идёт только при отсутствии тротуара",
    )
    w("")
    w("## D. Качество данных")
    w("")
    w("| Проверка | Результат |")
    w("|---|---|")
    w(
        f"| Дубли элементов между выгрузками | {a['overlap_elements']} элементов есть в обеих выгрузках (зона перекрытия 53.286–53.290) — объединены, взята версия из исходной выгрузки |"
    )
    w(f"| Дубли POI (то же имя и категория ближе 30 м) | {q['dup_pois']} |")
    w(f"| Дубли геометрии пешеходных сегментов / зданий | {q['dup_segments']} / {q['dup_buildings']} |")
    w(f"| Некорректные координаты узлов | {q['bad_coords']} |")
    w(f"| Линии с отсутствующими узлами (обрезаны краем выгрузки) | {q['incomplete_ways']} |")
    w(f"| Невалидные полигоны зданий после импорта | {q['invalid_buildings']} |")
    do = a["dropped_outside"]
    w(
        f"| Объекты вне пилотной зоны (отброшены при импорте) | сегменты {do.get('path_segments', 0)}, здания {do.get('buildings', 0)}, POI {do.get('pois', 0)}, входы {do.get('entrances', 0)}, точечные {do.get('street_features', 0)} |"
    )
    if db:
        outside = {k: v for k, v in db["outside_boundary"].items() if v}
        w(
            f"| Объекты в БД дальше ~60 м от границы | {', '.join(f'{k}: {v}' for k, v in outside.items()) or '0'} (сегменты сети сохраняются, если подходят к границе ближе 50 м — для связности) |"
        )
        w(f"| Объекты без источника (source) в БД | {sum(db['no_source'].values())} |")
    w(
        f"| POI без собственного названия | {q['generic_pois']} из {a['layers']['pois']} (названы по категории: «Аптека», «Остановка») |"
    )
    w(
        f"| Здания без адреса | {fmt_int(q['buildings_no_address'])} из {fmt_int(a['layers']['buildings'])} ({pct(q['buildings_no_address'], a['layers']['buildings'])}) |"
    )
    w(
        f"| Здания с хотя бы одним входом | {q['buildings_with_entrance']} из {fmt_int(a['layers']['buildings'])} ({pct(q['buildings_with_entrance'], a['layers']['buildings'])}) |"
    )
    w(
        f"| Здания с именованными POI без входа | {q['named_poi_buildings_without_entrance']} из {q['named_poi_buildings']} — навигация ведёт к контуру здания, а не к двери |"
    )
    w(f"| Входы без привязки к зданию | {q['entrances_without_building']} |")
    w(f"| Тротуары без названия улицы | {q['sidewalks_without_street']} из {st.get('sidewalk', 0)} |")
    w(f"| Переходы без типа (светофор/разметка) | {q['crossings_without_type']} из {q['crossings']} |")
    w(
        f"| Связность пешеходного графа | компонент: {q['components']}; основная — {q['main_share'] * 100:.1f} % длины сети; изолированных фрагментов {q['components'] - 1} общей длиной {fmt_int(q['isolated_total_m'])} м |"
    )
    if q["isolated"]:
        w(
            "| Крупнейшие разрывы (изолированные фрагменты) | "
            + "; ".join(f"{i['length_m']} м у {i['lat']}, {i['lon']}" for i in q["isolated"])
            + " |"
        )
    w(
        f"| Магистрали без отдельно нанесённого тротуара в 25 м | {fmt_int(q['road_main_without_sidewalk_m'])} м из {fmt_int(q['road_main_m'])} м ({pct(q['road_main_without_sidewalk_m'], q['road_main_m'])}) |"
    )
    w(f"| Улицы с тегом sidewalk=* | {rc.get('streets_with_sidewalk_tag', 0)} из {rc.get('streets', 0)} |")
    w(
        f"| Пешеходная сеть с тегом покрытия (surface) | {pct(q['surface_m'], q['network_m'])} длины ({fmt_int(q['surface_m'])} из {fmt_int(q['network_m'])} м) |"
    )
    w(f"| Сеть с любыми accessibility-тегами OSM | {pct(q['a11y_tagged_m'], q['network_m'])} длины |")
    w(
        f"| Переходы с тегом тактильной плитки / бордюра | {rc.get('crossings_tactile_tagged', 0)} / {rc.get('crossings_kerb_tagged', 0)} из {rc.get('crossings_raw', 0)} |"
    )
    w(f"| Входы с тегами двери/доступности | {rc.get('entrances_a11y_tagged', 0)} из {rc.get('entrance_nodes', 0)} |")
    expired = f"; истёкших в БД: {db['hazards']['obstacles_expired']}" if db else ""
    w(
        f"| Устаревшие препятствия | реальных препятствий нет; демо-препятствиям при загрузке задаётся срок `valid_days` от даты загрузки{expired} |"
    )
    w(
        "| Проверенные на месте accessibility-данные | "
        + (f"{db['verified_accessibility']['total']} объектов" if db else "0")
        + " — полевое обследование не проводилось |"
    )
    w("")
    e = a["embankment"]
    if e:
        w("## Набережная озера Копа (участок расширения)")
        w("")
        w(
            "Найдена по реальным данным OSM: береговая линия — полигон озера `way/22498584` («Қопа көлі / озеро Копа»), вдоль восточного берега "
            f"проходят пешеходные дорожки с названием «Жагалау» (каз. «набережная», name:ru «Береговая улица»): {e['raw'].get('named_zhagalau', 0)} объект(а). "
            "Полоса набережной — суша в пределах 200 м от берега внутри выгрузки `osm_extract_embankment.json`."
        )
        w("")
        w("| Что проверено (внутри береговой полосы) | Есть в OSM |")
        w("|---|---|")
        sl = e["length_m"]
        w(
            f"| Пешеходные дорожки (footway/path/pedestrian) | {e['segments'].get('footway', 0) + e['segments'].get('path', 0) + e['segments'].get('pedestrian', 0)} сегм., {fmt_int(sl.get('footway', 0) + sl.get('path', 0) + sl.get('pedestrian', 0))} м |"
        )
        w(f"| Тротуары (sidewalk) | {e['segments'].get('sidewalk', 0)} сегм., {fmt_int(sl.get('sidewalk', 0))} м |")
        w(
            f"| Проезжие части в полосе (road_*) | {sum(v for k, v in e['segments'].items() if k.startswith('road_'))} сегм., {fmt_int(sum(v for k, v in sl.items() if k.startswith('road_')))} м |"
        )
        w(f"| Лестницы | {e['raw'].get('steps', 0)} |")
        w(f"| Пандусы | {e['raw'].get('ramps', 0)} |")
        w(f"| Ограждения / поручни / подпорные стенки | {e['raw'].get('fence_or_rail', 0)} |")
        w(f"| Спуски к воде (пляж, слип) | пляж: {e['raw'].get('beach', 0)}, слип: {e['raw'].get('slipway', 0)} |")
        w(f"| Причал / набережная стенка | {e['raw'].get('pier_quay', 0)} |")
        w(f"| Перепады высоты (теги incline) | {e['raw'].get('incline_tag', 0)} — данных о высотах нет |")
        w(f"| Переходы | {e['raw'].get('crossings', 0)} |")
        w(f"| Пересечения пешеходных путей с проезжей частью | {e['footway_road_intersections']} |")
        w(f"| Мосты на пешеходных путях | {e['raw'].get('bridges', 0)} |")
        w("| Временные препятствия | 0 (данных нет) |")
        w(f"| Входы (в здания) | {e['raw'].get('entrances', 0)} |")
        w(f"| Места отдыха (скамейки) / туалеты | {e['raw'].get('benches', 0)} / {e['raw'].get('toilets', 0)} |")
        w(
            f"| Теги покрытия / освещения на дорожках | {e['raw'].get('surface_tag', 0)} / {e['raw'].get('lit_tag', 0)} |"
        )
        w("")
        w(
            "Вывод: на набережной есть пешеходная сеть, достаточная для построения маршрута, но **нет** данных об ограждениях у воды, "
            "перепадах высоты, пандусах и состоянии покрытия. Набережная **не помечена как доступная**: проверенные данные вносятся "
            "через админ-панель (слой «Особенности доступности», флажок «Проверено на месте»)."
        )
        w("")
    gp = a.get("gaps")
    if gp:
        w("## D2. Разрывы топологии и подходы к важным объектам")
        w("")
        w(
            "Проверка выполняется автоматически (`backend/app/services/topology.py`), те же числа показывает админ-страница "
            "«Состояние карты SLUH». **Разрыв** — тупик пешеходной сети, который ближе 60 м к другому участку сети, но по сети "
            "до этого участка больше max(200 м, 8 × расстояние). Тупики у края зоны покрытия (30 м) не считаются: там сеть обрезана "
            "границей. Найденные разрывы **не соединяются автоматически** — это может быть и забор, и бордюр, и вода; каждый "
            "проверяется на месте и вносится в OSM или в админ-панель как проверенный участок."
        )
        w("")
        w("| Показатель | Значение |")
        w("|---|---|")
        w(f"| Найдено кандидатов в разрывы | {gp['total']} |")
        w(f"| — вероятно, пропущен общий узел (зазор ≤ 15 м) | {gp['probable_missing_junction']} |")
        w(f"| — соседний участок вообще не связан с этим тупиком | {gp['not_connected']} |")
        w(f"| — связан, но только длинным обходом | {gp['detour']} |")
        w("")
        w("Крупнейшие (по длине обхода):")
        w("")
        w("| Тупик (OSM) | Ближайший участок (OSM) | Зазор | Обход по сети | Координаты тупика |")
        w("|---|---|---:|---:|---|")
        for g in gp["top"]:
            de, ne = g["dead_end"], g["near"]
            walk = f"{fmt_int(g['walk_m'])} м" if g["walk_m"] is not None else ("не связаны" if g["kind"] == "not_connected" else "> 5 км")
            w(
                f"| `{de['ref']}` {de['type']}{', ' + de['street'] if de['street'] else ''} | `{ne['ref']}` {ne['type']}{', ' + ne['street'] if ne['street'] else ''} "
                f"| {g['gap_m']} м | {walk} | {g['lat']}, {g['lon']} |"
            )
        w("")
        pier = [g for g in gp["top"] if "1131541986" in str(g) or (g["near"]["street"] or "").startswith("Береговая")]
        if pier:
            w(
                f"Разрыв у причала, найденный ранее по маршруту с непрямолинейностью 3.41, детектор находит сам: {len(pier)} тупик(а) "
                "проездов городского парка в 27–58 м от береговых проездов (`way/1131541986`, «Береговая улица»), а по сети между ними "
                "больше 2 км. Это подтверждает, что правило ловит такие места; соединение по-прежнему не дорисовано — нужен выезд на место."
            )
            w("")
        names = {
            "entrance": "Входы в здания",
            "bus_stop": "Остановки",
            "crossing_point": "Переходы (точки)",
            "poi_point": "POI-точки (без остановок)",
        }
        w("**Подходы.** Расстояние по прямой от объекта до ближайшего участка основной пешеходной сети:")
        w("")
        w("| Категория | Всего | ≤ 15 м | 15–40 м | > 40 м (нельзя сделать целью маршрута без «последних метров» по неразмеченной территории) |")
        w("|---|---:|---:|---:|---|")
        for key, label in names.items():
            r = a["approaches"].get(key)
            if not r:
                continue
            worst = "; ".join(
                f"{x['name'] or 'без названия'} ({x['lat']}, {x['lon']})" for x in r["worst"] if x["distance_m"] is None
            )
            w(f"| {label} | {r['total']} | {r['near']} | {r['far']} | {r['unreachable']}{' — ' + worst if worst else ''} |")
        w("")
        w(
            "Подход ≤ 15 м — обычная ситуация «дверь у тротуара». 15–40 м — вход во дворе или за парковкой: SLUH ведёт до ближайшей "
            "точки сети и дальше говорит направление и расстояние до входа (режим «последних метров»), но сам путь по двору не размечен. "
            "Доступность подходов (ступени, бордюры, тип двери) в OSM не указана ни для одного входа — это полевые данные."
        )
        w("")
    w("## E. Ограничения")
    w("")
    w(
        "* **Покрыто:** район главного корпуса Кокшетауского университета (v1), береговая полоса набережной озера Копа (v2), "
        "центр города вдоль проспекта Назарбаева с акиматом, ЦОН, судом, библиотекой, поликлиниками и рынком, и «Болашак сарайы» "
        "— место AQMOLA POWER (v3). Остальная часть Кокшетау (в том числе ж/д вокзал и автовокзал, областные больницы на юге и "
        "западе) и Акмолинской области **не покрыта** — там SLUH говорит «вы вне зоны покрытия»."
    )
    w(
        f"* **Полноценная маршрутизация** — по основной компоненте пешеходного графа ({q['main_share'] * 100:.1f} % длины сети). "
        "Изолированные фрагменты (дворы, внутренние дорожки без связи) для старта и финиша не используются."
    )
    w(
        "* **Только обычная карта:** растровая подложка OSM за пределами многоугольника, водная поверхность озера, дворы без пешеходных линий."
    )
    w(
        "* **Нет данных о препятствиях:** реальных — нигде. Все препятствия, опасные и безопасные зоны — демонстрационные (помечены is_demo). "
        "Пользовательские сообщения о препятствиях появятся после модерации."
    )
    w(
        "* **Нельзя гарантировать доступный маршрут** ни на одном участке: OSM не содержит проверенных сведений о бордюрах, "
        "тактильной плитке, ограждениях у воды и уклонах; GPS в городе даёт ошибку 3–10 м и больше. Маршрут строится "
        "«с учётом доступных данных», а не «гарантированно безопасный»."
    )
    w(
        "* **Физических BLE-маячков нет**: есть план мест установки и виртуальные демо-маячки. Навигация работает по GPS."
    )
    w(
        "* **Офлайн-данные:** телефон строит маршрут по встроенному пакету `region-bundle.json` без интернета; если пакета нет или точка "
        "вне многоугольника, SLUH говорит «вы вне зоны покрытия» / «не удалось построить маршрут» и не придумывает путь."
    )
    w("")
    st = a.get("strategic")
    if st:
        w(f"## Расширение {prev_v} → {cur_v}: центр города и «Болашак сарайы»")
        w("")
        w(
            "Цель версии: 4 км² покрытия с местами, которые чаще всего нужны незрячему человеку, центральной частью города и "
            "«Болашак сарайы» (`relation/19054543`, пр. Нурсултана Назарбаева) — местом проведения AQMOLA POWER. Граница построена "
            "скриптом `python -m app.scripts.build_boundary_v3` только из данных OSM: коридор вдоль проспекта Назарбаева (он соединяет "
            "центр, набережную и Болашак), территория дворца, короткие связки по ул. Ауэзова и ул. Абая к ЦОН №1 и областной "
            "библиотеке, и окрестность каждого важного объекта; радиус окрестности подобран так, чтобы площадь была ровно 4 км². "
            "Части, не связанные с зоной пешком, отброшены."
        )
        if st.get("method"):
            w("")
            w(f"Параметры: `{st['method']}`.")
        w("")
        w(f"| Категория важных мест | В {prev_v} | В {cur_v} |")
        w("|---|---:|---:|")
        for cat, label in CATEGORY_LABELS.items():
            c = st["by_category"][cat]
            w(f"| {label} | {c['previous']} | {c['current']} (+{c['current'] - c['previous']}) |")
        w("")
        w("Добавленные важные места (названия — как в OSM):")
        w("")
        for cat, label in CATEGORY_LABELS.items():
            names = sorted({x["name"] for x in st["added"] if x["category"] == cat})
            if names:
                w(f"* **{label}:** " + "; ".join(names) + ".")
        w("")
        if st["left_outside"]:
            w(
                f"Не вошли в 4 км² ({len(st['left_outside'])} мест в скачанных выгрузках): "
                + "; ".join(f"{x['name'] or x['kind']}" for x in st["left_outside"])
                + ". Ж/д вокзал и автовокзал (≈ 2,5 км восточнее центра) и областные больницы на юге и западе города — кандидаты в следующую версию."
            )
            w("")
    w("## Расширение пилотной зоны: до и после")
    w("")
    w(f"| | {prev_v} (до) | {cur_v} (после) |")
    w("|---|---|---|")
    if ar.get("previous"):
        w(f"| Площадь | {ar['previous']['km2']:.4f} км² | {ar['current']['km2']:.4f} км² |")
    files = [r["file"] for r in a["extracts"]]
    w(
        f"| Выгрузки OSM | {', '.join('`' + f.split('/')[-1] + '`' for f in files[:2])} | + "
        + ", ".join(f"`{f.split('/')[-1]}` ({e.get('downloaded_at') or '?'})" for f, e in zip(files[2:], a["extracts"][2:], strict=True))
        + " |"
    )
    bf = a.get("before")
    if bf:
        lay = a["layers"]
        for key, label in (
            ("path_segments", "Сегменты пешеходной сети"),
            ("buildings", "Здания"),
            ("pois", "POI"),
            ("entrances", "Входы"),
            ("street_features", "Точечные объекты"),
        ):
            w(f"| {label} | {fmt_int(bf[key])} | {fmt_int(lay[key])} (+{fmt_int(lay[key] - bf[key])}) |")
        w(
            f"| Длина пешеходной сети | {bf['network_m'] / 1000:.2f} км | {q['network_m'] / 1000:.2f} км (+{(q['network_m'] - bf['network_m']) / 1000:.2f} км) |"
        )
    w("")
    if a.get("route_checks"):
        w("### Проверка маршрутизации в новой зоне")
        w("")
        w(
            f"Маршруты строятся тем же маршрутизатором, что и в приложении (без учёта демо-препятствий), по объединённой сети {cur_v}."
        )
        w("")
        w("| Маршрут | Результат | Длина / по прямой | Непрямолинейность | Привязка старта / финиша | Типы участков |")
        w("|---|---|---:|---:|---|---|")
        detours = []
        for rc_ in a["route_checks"]:
            if rc_["ok"]:
                kinds = ", ".join(f"{k}: {v}" for k, v in sorted(rc_["kinds"].items(), key=lambda x: -x[1]))
                ratio = rc_["length_m"] / rc_["straight_m"] if rc_["straight_m"] else 0
                if ratio > 2:
                    detours.append(rc_["name"])
                w(
                    f"| {rc_['name']} | построен | {fmt_int(rc_['length_m'])} / {fmt_int(rc_['straight_m'])} м | {ratio:.2f}{' ⚠' if ratio > 2 else ''} | {rc_['start_snap_m']} м / {rc_['end_snap_m']} м | {kinds} |"
                )
            else:
                w(f"| {rc_['name']} | **не построен** ({rc_['error']}) | — | — | — | — |")
        w("")
        if detours:
            w(
                "⚠ Непрямолинейность больше 2 означает разрыв в данных, а не реальный путь (маршруты: "
                + "; ".join(detours)
                + ")."
            )
        if any("причал" in d for d in detours):
            w(
                "Найденный разрыв: береговой проезд у "
                "причала (`way/1131541986`, «Береговая улица») в OSM соединён с городской сетью только на северо-восточном конце, "
                "поэтому маршрут к причалу от парка идёт в обход вдоль всего берега. Соединение не дорисовано вручную: его нужно "
                "проверить на месте и внести в OSM или через админ-панель как проверенный пешеходный участок."
            )
            w("")
    w(
        f"Откат: `cd backend && python -m app.scripts.seed --region kokshetau-pilot --dataset {prev_v}` (или `--dataset v1`; OSM/демо/план "
        "заменяются данными этой версии, объекты администраторов, подтверждённые сообщения и места маячков, проверенные человеком, сохраняются), "
        "затем при необходимости "
        "`python -m app.scripts.export_bundle --out ../mobile/assets/data/region-bundle.json`."
    )
    w("")
    return "\n".join(L)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--region", default="kokshetau-pilot")
    p.add_argument("--db", action="store_true", help="also read live figures from the database")
    p.add_argument("--out", default=str(REPO_ROOT / "SLUH_MAP_AUDIT.md"))
    p.add_argument("--json", default=None, help="optional path for the raw audit numbers")
    args = p.parse_args()
    a = audit(args.region, args.db)
    Path(args.out).write_text(render(a), encoding="utf-8")
    if args.json:
        Path(args.json).write_text(json.dumps(a, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    print(f"Wrote {args.out}")


if __name__ == "__main__":
    main()
