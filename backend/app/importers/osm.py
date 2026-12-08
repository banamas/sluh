"""Convert an OpenStreetMap extract (OSM API JSON, /api/0.6/map.json) into SLUH layers.

Only real OSM facts are produced here (source="osm"). Nothing is invented: unnamed objects get a
generic label ("Аптека", "Остановка") and accessibility properties are copied from OSM tags.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from shapely.geometry import LineString, MultiPolygon, Point, Polygon
from shapely.ops import unary_union
from shapely.strtree import STRtree

from app.services.geo import LocalProjection

# OSM highway -> SLUH path kind. Anything missing is not walkable for our purposes.
HIGHWAY_KIND = {
    "footway": "footway",
    "pedestrian": "pedestrian",
    "path": "path",
    "living_street": "road_residential",
    "residential": "road_residential",
    "unclassified": "road_residential",
    "service": "road_service",
    "track": "path",
    "steps": "stairs",
    "cycleway": "footway",
    "tertiary": "road_main",
    "tertiary_link": "road_main",
    "secondary": "road_main",
    "secondary_link": "road_main",
    "primary": "road_main",
    "primary_link": "road_main",
}

KIND_RISK = {
    "sidewalk": "none",
    "footway": "none",
    "pedestrian": "none",
    "path": "low",
    "tactile_path": "none",
    "ramp": "low",
    "crosswalk": "medium",
    "stairs": "medium",
    "road_service": "medium",
    "road_residential": "medium",
    "road_main": "high",
}

POI_AMENITIES = {
    "university": "university",
    "college": "college",
    "school": "school",
    "kindergarten": "kindergarten",
    "pharmacy": "pharmacy",
    "clinic": "clinic",
    "hospital": "hospital",
    "doctors": "clinic",
    "bank": "bank",
    "atm": "atm",
    "cafe": "cafe",
    "restaurant": "restaurant",
    "fast_food": "cafe",
    "post_office": "post_office",
    "library": "library",
    "theatre": "theatre",
    "cinema": "cinema",
    "townhall": "government",
    "courthouse": "government",
    "police": "police",
    "place_of_worship": "place_of_worship",
    "toilets": "toilets",
    "marketplace": "market",
    # Places blind people travel to on their own (v3): palaces/community centres (Болашак сарайы),
    # social services and the bus station.
    "community_centre": "community_centre",
    "arts_centre": "theatre",
    "social_facility": "social_facility",
    "bus_station": "bus_station",
}

# Unnamed objects are kept only where the category itself is what people ask for
# ("ближайшая аптека", "остановка"); an unnamed university or bank is just noise for voice search.
GENERIC_NAMES = {
    "pharmacy": "Аптека",
    "shop": "Магазин",
    "supermarket": "Супермаркет",
    "bus_stop": "Остановка",
    "atm": "Банкомат",
    "cafe": "Кафе",
    "toilets": "Туалет",
}

ENTRANCE_TYPES = {"main": "main", "service": "service", "emergency": "emergency", "exit": "exit"}


@dataclass
class OsmLayers:
    path_segments: list[dict[str, Any]] = field(default_factory=list)
    buildings: list[dict[str, Any]] = field(default_factory=list)
    entrances: list[dict[str, Any]] = field(default_factory=list)
    pois: list[dict[str, Any]] = field(default_factory=list)
    street_features: list[dict[str, Any]] = field(default_factory=list)
    # Water areas (lakes, rivers) clipped to the boundary: not walkable, excluded from "land" area.
    water: list[Any] = field(default_factory=list)
    # How many imported objects were dropped because they lie outside the coverage boundary.
    dropped_outside: dict[str, int] = field(default_factory=dict)


def merge_extracts(raws: list[dict[str, Any]]) -> dict[str, Any]:
    """Merge several OSM API extracts. The first extract wins for elements present in several
    (an older snapshot of the original zone stays byte-for-byte stable when a new area is added)."""
    if len(raws) == 1:
        return raws[0]
    seen: dict[tuple[str, int], dict[str, Any]] = {}
    for raw in raws:
        for e in raw["elements"]:
            seen.setdefault((e["type"], e["id"]), e)
    merged = dict(raws[0])
    merged["elements"] = list(seen.values())
    merged["bounds"] = [r.get("bounds") for r in raws]
    return merged


def _bool(tag: str | None) -> bool | None:
    if tag is None:
        return None
    return tag in ("yes", "true", "1")


def _width(tag: str | None) -> float | None:
    if not tag:
        return None
    try:
        return float(tag.replace("m", "").replace(",", ".").strip())
    except ValueError:
        return None


def _name(tags: dict[str, str]) -> str | None:
    return tags.get("name:ru") or tags.get("name")


def _address(tags: dict[str, str]) -> str | None:
    street, house = tags.get("addr:street"), tags.get("addr:housenumber")
    if street and house:
        return f"{street}, {house}"
    return street or None


def _a11y(tags: dict[str, str]) -> dict[str, Any]:
    keys = (
        "surface",
        "smoothness",
        "kerb",
        "tactile_paving",
        "lit",
        "width",
        "incline",
        "wheelchair",
        "handrail",
        "step_count",
        "ramp",
        "crossing",
        "crossing:island",
        "traffic_signals:sound",
        "traffic_signals:vibration",
        "door",
        "automatic_door",
        "bridge",
    )
    return {k: tags[k] for k in keys if k in tags}


def _path_kind(tags: dict[str, str]) -> str | None:
    hw = tags.get("highway")
    kind = HIGHWAY_KIND.get(hw or "")
    if kind is None:
        return None
    if tags.get("access") == "private" or tags.get("foot") == "no":
        return None
    if hw == "footway":
        fw = tags.get("footway")
        if fw == "sidewalk":
            kind = "sidewalk"
        elif fw == "crossing":
            kind = "crosswalk"
    if hw in ("path", "footway") and tags.get("tactile_paving") == "yes" and kind != "crosswalk":
        kind = "tactile_path"
    if hw == "steps" and tags.get("ramp") in ("yes", "wheelchair"):
        kind = "stairs"  # stairs with a ramp are still stairs; the ramp is noted in accessibility
    if tags.get("incline") and hw in ("footway", "path") and tags.get("ramp") == "yes":
        kind = "ramp"
    return kind


def _poi_category(tags: dict[str, str]) -> str | None:
    if tags.get("amenity") in POI_AMENITIES:
        return POI_AMENITIES[tags["amenity"]]
    if "shop" in tags:
        return "supermarket" if tags["shop"] in ("supermarket", "mall") else "shop"
    if tags.get("highway") == "bus_stop" or tags.get("public_transport") == "platform":
        return "bus_stop"
    if tags.get("healthcare") in ("clinic", "hospital", "doctor", "centre", "rehabilitation", "blood_donation"):
        return "clinic"
    if tags.get("office") in ("government", "social_services"):
        # Public service centres (ЦОН) are what people ask for by that word; other offices are "government".
        name = (tags.get("name") or "") + " " + (tags.get("name:ru") or "") + " " + (tags.get("name:kk") or "")
        return "public_service" if ("ЦОН" in name or "Халыққа қызмет" in name) else "government"
    if (tags.get("railway") == "station" or tags.get("public_transport") == "station") and tags.get("name"):
        return "station"
    return None


def load_osm(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def import_osm(
    raw: dict[str, Any],
    center: tuple[float, float],
    boundary: Any | None = None,
    network_tolerance_m: float = 50.0,
) -> OsmLayers:
    """Convert OSM elements to SLUH layers. With ``boundary`` (lon/lat polygon) objects outside
    the coverage area are dropped; walkways are kept if they come within ``network_tolerance_m``
    of it so that routes at the edge still connect."""
    out = _import_all(raw, center)
    if boundary is not None:
        _clip(out, boundary, LocalProjection(*center), network_tolerance_m)
    return out


def _clip(out: OsmLayers, boundary: Any, proj: LocalProjection, tol: float) -> None:
    b_m = proj.geom_to_m(boundary)
    b_tol = b_m.buffer(tol)

    def keep(items: list[dict[str, Any]], name: str, area: Any) -> list[dict[str, Any]]:
        kept = [i for i in items if area.intersects(proj.geom_to_m(i["geom"]))]
        out.dropped_outside[name] = len(items) - len(kept)
        return kept

    out.path_segments = keep(out.path_segments, "path_segments", b_tol)
    out.buildings = keep(out.buildings, "buildings", b_m)
    out.pois = keep(out.pois, "pois", b_m)
    out.entrances = keep(out.entrances, "entrances", b_m.buffer(3))
    out.street_features = keep(out.street_features, "street_features", b_m.buffer(3))
    clipped = []
    for w in out.water:
        part = w.intersection(boundary)
        if not part.is_empty:
            clipped.append(part)
    out.water = clipped


def _import_all(raw: dict[str, Any], center: tuple[float, float]) -> OsmLayers:
    els = raw["elements"]
    nodes = {e["id"]: e for e in els if e["type"] == "node"}
    ways = {e["id"]: e for e in els if e["type"] == "way"}
    proj = LocalProjection(*center)
    out = OsmLayers()

    signal_nodes = {
        nid
        for nid, n in nodes.items()
        if n.get("tags", {}).get("highway") == "traffic_signals"
        or n.get("tags", {}).get("crossing") == "traffic_signals"
    }

    def way_coords(way: dict[str, Any]) -> list[tuple[float, float]]:
        return [(nodes[n]["lon"], nodes[n]["lat"]) for n in way.get("nodes", []) if n in nodes]

    # --- walkable network ---------------------------------------------------------------
    named_roads: list[tuple[LineString, str]] = []
    for w in ways.values():
        tags = w.get("tags", {})
        kind = _path_kind(tags)
        if kind is None:
            continue
        coords = way_coords(w)
        if len(coords) < 2:
            continue
        has_signals = tags.get("crossing") == "traffic_signals" or any(n in signal_nodes for n in w["nodes"])
        seg = {
            "type": kind,
            "name": _name(tags),
            "street_name": _name(tags),
            "geom": LineString(coords),
            "surface": tags.get("surface"),
            "width_m": _width(tags.get("width")),
            "lit": _bool(tags.get("lit")),
            "tactile_paving": _bool(tags.get("tactile_paving")),
            "crossing_type": tags.get("crossing") if kind == "crosswalk" else None,
            "has_traffic_signals": bool(has_signals and kind == "crosswalk"),
            "incline": tags.get("incline"),
            "risk_level": "low" if kind == "crosswalk" and has_signals else KIND_RISK.get(kind, "none"),
            "source": "osm",
            "source_ref": f"way/{w['id']}",
            "osm_way_id": w["id"],
            "accessibility": _a11y(tags),
        }
        out.path_segments.append(seg)
        if seg["name"] and kind.startswith("road"):
            named_roads.append((proj.geom_to_m(seg["geom"]), seg["name"]))

    # Sidewalks are usually unnamed in OSM; borrow the name of the closest *parallel* road so
    # that at corners a sidewalk is not named after the cross street.
    if named_roads:
        tree = STRtree([g for g, _ in named_roads])
        for seg in out.path_segments:
            if seg["street_name"] or seg["type"] not in ("sidewalk", "footway", "tactile_path"):
                continue
            g = proj.geom_to_m(seg["geom"])
            best: tuple[float, str] | None = None
            for idx in tree.query(g.buffer(30), predicate="intersects"):
                road, name = named_roads[int(idx)]
                score = _parallel_score(g, road)
                if score is not None and (best is None or score < best[0]):
                    best = (score, name)
            if best:
                seg["street_name"] = best[1]
        # Crossings take the name of the road they cross.
        for seg in out.path_segments:
            if seg["type"] != "crosswalk" or seg["street_name"]:
                continue
            g = proj.geom_to_m(seg["geom"])
            hits = [named_roads[int(i)] for i in tree.query(g, predicate="intersects")]
            if hits:
                seg["street_name"] = hits[0][1]

    # --- buildings -------------------------------------------------------------------------
    building_polys: list[tuple[Polygon | MultiPolygon, dict[str, Any]]] = []
    for w in ways.values():
        tags = w.get("tags", {})
        if "building" not in tags:
            continue
        coords = way_coords(w)
        if len(coords) < 4 or coords[0] != coords[-1]:
            continue
        poly = Polygon(coords)
        if not poly.is_valid:
            poly = poly.buffer(0)
        b = _building_record(poly, tags, f"way/{w['id']}")
        out.buildings.append(b)
        building_polys.append((poly, b))

    for r in (e for e in els if e["type"] == "relation"):
        tags = r.get("tags", {})
        if tags.get("type") != "multipolygon":
            continue
        is_building = "building" in tags or tags.get("amenity") in POI_AMENITIES
        if not is_building:
            continue
        outers, inners = [], []
        for m in r["members"]:
            w = ways.get(m["ref"]) if m["type"] == "way" else None
            if not w:
                continue
            coords = way_coords(w)
            if len(coords) >= 4 and coords[0] == coords[-1]:
                (outers if m.get("role") == "outer" else inners).append(Polygon(coords))
        if not outers:
            continue
        shape = unary_union(outers)
        if inners:
            shape = shape.difference(unary_union(inners))
        b = _building_record(shape, tags, f"relation/{r['id']}")
        out.buildings.append(b)
        building_polys.append((shape, b))

    btree = STRtree([proj.geom_to_m(p) for p, _ in building_polys]) if building_polys else None

    def building_for(lon: float, lat: float, max_dist: float = 4.0) -> dict[str, Any] | None:
        if btree is None:
            return None
        pt = Point(proj.to_xy(lon, lat))
        idx = btree.nearest(pt)
        if idx is None:
            return None
        geom_m = btree.geometries[idx]
        return building_polys[idx][1] if geom_m.distance(pt) <= max_dist else None

    # --- POIs ------------------------------------------------------------------------------
    area_pois: list[dict[str, Any]] = []
    for e in els:
        tags = e.get("tags", {})
        cat = _poi_category(tags)
        if not cat or e["type"] == "node":
            continue
        if e["type"] == "way":
            coords = way_coords(e)
            if len(coords) < 3:
                continue
            shape = Polygon(coords) if coords[0] == coords[-1] and len(coords) >= 4 else LineString(coords)
        else:
            match = next((b for b in out.buildings if b["source_ref"] == f"relation/{e['id']}"), None)
            if not match:
                continue
            shape = match["geom"]
        if not _name(tags) and cat not in GENERIC_NAMES:
            continue
        rep = shape.representative_point()
        poi = _poi_record(rep.x, rep.y, tags, cat, f"{e['type']}/{e['id']}")
        poi["_shape"] = shape
        b = next((b for b in out.buildings if b["source_ref"] == f"{e['type']}/{e['id']}"), None)
        poi["_building"] = b or building_for(rep.x, rep.y, 1.0)
        area_pois.append(poi)
    out.pois.extend(area_pois)

    for n in nodes.values():
        tags = n.get("tags", {})
        cat = _poi_category(tags)
        if not cat:
            continue
        if not _name(tags) and cat not in GENERIC_NAMES:
            continue
        # The same institution is often mapped as both an area and a node: keep the area and
        # remember the node's name as an alias so voice search finds either wording.
        dup = next(
            (
                p
                for p in area_pois
                if p["category"] == cat
                and proj.geom_to_m(p["_shape"]).distance(Point(proj.to_xy(n["lon"], n["lat"]))) < 30
            ),
            None,
        )
        if dup:
            alias = _name(tags)
            if alias and alias != dup["name"]:
                dup["aliases"].append(alias)
            continue
        poi = _poi_record(n["lon"], n["lat"], tags, cat, f"node/{n['id']}")
        poi["_building"] = building_for(n["lon"], n["lat"], 2.0)
        out.pois.append(poi)

    # Unnamed areas (e.g. a campus polygon) next to a named object of the same category only
    # add noise to voice search ("which university?"), so they are dropped.
    named = [p for p in out.pois if not p["_generic"]]
    out.pois = [
        p
        for p in out.pois
        if not p["_generic"]
        or not any(
            q["category"] == p["category"] and proj.geom_to_m(q["geom"]).distance(proj.geom_to_m(p["geom"])) < 120
            for q in named
        )
    ]

    # --- entrances -------------------------------------------------------------------------
    for n in nodes.values():
        tags = n.get("tags", {})
        if "entrance" not in tags:
            continue
        b = building_for(n["lon"], n["lat"], 3.0)
        out.entrances.append(
            {
                "type": "entrance",
                "entrance_type": ENTRANCE_TYPES.get(tags["entrance"], "side"),
                "is_primary": tags["entrance"] == "main",
                "name": _name(tags) or tags.get("ref"),
                "geom": Point(n["lon"], n["lat"]),
                "risk_level": "none",
                "source": "osm",
                "source_ref": f"node/{n['id']}",
                "accessibility": _a11y(tags),
                "_building": b,
            }
        )

    # --- street furniture & landmarks --------------------------------------------------------
    for n in nodes.values():
        tags = n.get("tags", {})
        kind, risk = _feature_kind(tags)
        if not kind:
            continue
        out.street_features.append(
            {
                "type": kind,
                "name": _name(tags),
                "geom": Point(n["lon"], n["lat"]),
                "risk_level": risk,
                "source": "osm",
                "source_ref": f"node/{n['id']}",
                "osm_node_id": n["id"],
                "accessibility": _a11y(tags),
            }
        )

    # --- water (not walkable; used for the "land area" of the coverage) ----------------------
    for w in ways.values():
        if _is_water(w.get("tags", {})):
            coords = way_coords(w)
            if len(coords) >= 4 and coords[0] == coords[-1]:
                poly = Polygon(coords)
                out.water.append(poly if poly.is_valid else poly.buffer(0))
    for r in (e for e in els if e["type"] == "relation"):
        if r.get("tags", {}).get("type") == "multipolygon" and _is_water(r.get("tags", {})):
            outers = []
            for m in r["members"]:
                w = ways.get(m["ref"]) if m["type"] == "way" and m.get("role") == "outer" else None
                coords = way_coords(w) if w else []
                if len(coords) >= 4 and coords[0] == coords[-1]:
                    outers.append(Polygon(coords))
            if outers:
                out.water.append(unary_union(outers))
    return out


def _is_water(tags: dict[str, str]) -> bool:
    return (
        tags.get("natural") == "water"
        or tags.get("waterway") == "riverbank"
        or tags.get("landuse") in ("reservoir", "basin")
    )


def _parallel_score(sidewalk: LineString, road: LineString) -> float | None:
    """Mean distance from sidewalk sample points to the road if they run roughly parallel."""
    import math

    dists, angles = [], []
    n = max(2, int(sidewalk.length // 10) + 1)
    for i in range(n):
        d = sidewalk.length * i / (n - 1)
        p = sidewalk.interpolate(d)
        q = (
            sidewalk.interpolate(min(sidewalk.length, d + 2.0))
            if d + 2 <= sidewalk.length
            else sidewalk.interpolate(max(0.0, d - 2.0))
        )
        along = road.project(p)
        r1, r2 = road.interpolate(max(0.0, along - 2)), road.interpolate(min(road.length, along + 2))
        a1 = math.atan2(q.y - p.y, q.x - p.x)
        a2 = math.atan2(r2.y - r1.y, r2.x - r1.x)
        diff = abs((math.degrees(a1 - a2) + 180) % 180)
        angles.append(min(diff, 180 - diff))
        dists.append(road.distance(p))
    parallel_share = sum(1 for a in angles if a < 30) / len(angles)
    mean_d = sum(dists) / len(dists)
    if parallel_share < 0.6 or mean_d > 28:
        return None
    return mean_d


def _feature_kind(tags: dict[str, str]) -> tuple[str | None, str]:
    hw = tags.get("highway")
    if hw == "traffic_signals":
        return "traffic_light", "none"
    if hw == "crossing":
        return ("crossing_signals" if tags.get("crossing") == "traffic_signals" else "crossing_point"), "medium"
    if tags.get("amenity") == "bench":
        return "bench", "low"
    if hw == "street_lamp" or tags.get("power") == "pole" or tags.get("barrier") == "bollard":
        return "pole", "low"
    if tags.get("barrier") in ("gate", "lift_gate", "swing_gate"):
        return "gate", "low"
    if tags.get("barrier") == "kerb" or "kerb" in tags:
        return "kerb", "low" if tags.get("kerb") in ("lowered", "flush") else "medium"
    if tags.get("tactile_paving") == "yes" and not hw:
        return "tactile_tile", "none"
    return None, "none"


def _building_record(shape: Polygon | MultiPolygon, tags: dict[str, str], ref: str) -> dict[str, Any]:
    if isinstance(shape, Polygon):
        shape = MultiPolygon([shape])
    levels = tags.get("building:levels")
    return {
        "type": tags.get("building") if tags.get("building") not in (None, "yes") else "building",
        "name": _name(tags),
        "address": _address(tags),
        "levels": int(levels) if levels and levels.isdigit() else None,
        "geom": shape,
        "risk_level": "none",
        "source": "osm",
        "source_ref": ref,
        "accessibility": _a11y(tags),
    }


def _poi_record(lon: float, lat: float, tags: dict[str, str], cat: str, ref: str) -> dict[str, Any]:
    name = _name(tags) or GENERIC_NAMES.get(cat, cat)
    return {
        "_generic": _name(tags) is None,
        "type": "poi",
        "category": cat,
        "name": name,
        "name_kk": tags.get("name:kk"),
        "name_en": tags.get("name:en"),
        "aliases": [
            a
            for a in {tags.get("name"), tags.get("official_name"), tags.get("short_name"), tags.get("alt_name")}
            if a and a != name
        ],
        "address": _address(tags),
        "opening_hours": tags.get("opening_hours"),
        "geom": Point(lon, lat),
        "risk_level": "none",
        "source": "osm",
        "source_ref": ref,
        "accessibility": _a11y(tags),
    }
