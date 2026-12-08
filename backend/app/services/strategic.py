"""Places that matter most to a blind pedestrian, picked from raw OSM tags.

Used to shape the coverage boundary (dataset v3) and to count, in the map audit, how many of these
places the pilot zone covers. The categories follow what people without sight most often need to
reach on their own: medicine, public services and social support, transport hubs, everyday errands
and the venues where events happen. Names are taken from OSM as they are; nothing is added by hand.
"""

from __future__ import annotations

from typing import Any

from shapely.geometry import LineString, Point, Polygon
from shapely.ops import polygonize, unary_union

CATEGORY_LABELS = {
    "health": "Медицина (больницы, поликлиники, аптеки)",
    "public": "Госуслуги и соцподдержка (акимат, ЦОН, суд, полиция, почта)",
    "transport": "Транспорт (вокзалы, автовокзал)",
    "everyday": "Повседневное (рынки, банки)",
    "culture": "Культура и мероприятия (дворцы, библиотеки)",
}

# Seeds that shape the zone. Bus stops are counted in the audit but are too many to steer the shape.
_HEALTH = {"hospital", "clinic", "pharmacy"}
_PUBLIC = {"townhall", "courthouse", "police", "post_office", "social_facility"}
_EVERYDAY = {"marketplace", "bank"}
_CULTURE = {"community_centre", "library", "theatre", "arts_centre"}


def classify(tags: dict[str, str]) -> str | None:
    a = tags.get("amenity")
    if a in _HEALTH or tags.get("healthcare") in ("hospital", "clinic", "centre", "rehabilitation", "blood_donation"):
        return "health"
    if a in _PUBLIC or tags.get("office") in ("government", "social_services"):
        return "public"
    if a == "bus_station" or tags.get("railway") == "station" or tags.get("public_transport") == "station":
        return "transport"
    if a in _EVERYDAY:
        return "everyday"
    if a in _CULTURE:
        return "culture"
    return None


def _way_coords(way: dict[str, Any], nodes: dict[int, dict]) -> list[tuple[float, float]]:
    return [(nodes[n]["lon"], nodes[n]["lat"]) for n in way.get("nodes", []) if n in nodes]


def element_geometry(e: dict[str, Any], nodes: dict[int, dict], ways: dict[int, dict]):
    """Point / Polygon / LineString of a raw OSM element (relations: union of their outer rings)."""
    if e["type"] == "node":
        return Point(e["lon"], e["lat"])
    if e["type"] == "way":
        c = _way_coords(e, nodes)
        if len(c) >= 4 and c[0] == c[-1]:
            return Polygon(c)
        return LineString(c) if len(c) >= 2 else None
    lines = [
        LineString(_way_coords(ways[m["ref"]], nodes))
        for m in e.get("members", [])
        if m["type"] == "way"
        and m.get("role", "outer") in ("outer", "")
        and m["ref"] in ways
        and len(_way_coords(ways[m["ref"]], nodes)) >= 2
    ]
    polys = list(polygonize(unary_union(lines))) if lines else []
    return unary_union(polys) if polys else None


def strategic_objects(raw: dict[str, Any]) -> list[dict[str, Any]]:
    """Every element of a (merged) OSM extract that falls into one of the categories."""
    nodes = {e["id"]: e for e in raw["elements"] if e["type"] == "node"}
    ways = {e["id"]: e for e in raw["elements"] if e["type"] == "way"}
    out = []
    for e in raw["elements"]:
        tags = e.get("tags") or {}
        cat = classify(tags)
        if not cat:
            continue
        g = element_geometry(e, nodes, ways)
        if g is None or g.is_empty:
            continue
        p = g if g.geom_type == "Point" else g.representative_point()
        out.append(
            {
                "ref": f"{e['type']}/{e['id']}",
                "category": cat,
                "kind": tags.get("amenity") or tags.get("office") or tags.get("healthcare") or tags.get("railway"),
                "name": tags.get("name") or tags.get("name:ru") or tags.get("name:kk"),
                "lon": p.x,
                "lat": p.y,
                "geometry": g,
            }
        )
    return out
