"""Coverage geometry: pilot-zone boundary, geodesic areas and network statistics.

Areas are computed on the WGS84 ellipsoid with Karney's algorithm (geographiclib), not on a
projected plane, so the numbers in the audit and on the admin "map status" page are geodesic.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from geographiclib.geodesic import Geodesic
from shapely.geometry import MultiPolygon, Polygon, box, mapping, shape
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

_GEOD = Geodesic.WGS84


def _ring_area(coords: list[tuple[float, float]]) -> float:
    poly = _GEOD.Polygon()
    pts = list(coords)
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts = pts[:-1]
    for lon, lat in pts:
        poly.AddPoint(lat, lon)
    _, _, area = poly.Compute(False, True)
    return abs(area)


def geodesic_area_m2(geom: BaseGeometry | None) -> float:
    """Ellipsoidal area of a (Multi)Polygon given in lon/lat degrees, square metres."""
    if geom is None or geom.is_empty:
        return 0.0
    if isinstance(geom, Polygon):
        return _ring_area(list(geom.exterior.coords)) - sum(_ring_area(list(r.coords)) for r in geom.interiors)
    if isinstance(geom, MultiPolygon):
        return sum(geodesic_area_m2(p) for p in geom.geoms)
    if hasattr(geom, "geoms"):
        return sum(geodesic_area_m2(g) for g in geom.geoms if isinstance(g, Polygon | MultiPolygon))
    return 0.0


def geodesic_length_m(coords: list[tuple[float, float]]) -> float:
    total = 0.0
    for (lon1, lat1), (lon2, lat2) in zip(coords, coords[1:], strict=False):
        total += _GEOD.Inverse(lat1, lon1, lat2, lon2)["s12"]
    return total


def area_summary(geom: BaseGeometry | None) -> dict[str, float]:
    m2 = geodesic_area_m2(geom)
    return {"m2": round(m2, 1), "km2": round(m2 / 1e6, 4)}


def load_boundary(region_dir: Path, meta: dict[str, Any]) -> BaseGeometry:
    """Coverage polygon of a region package: ``boundary`` GeoJSON file if present, else the bbox."""
    ref = meta.get("boundary")
    if ref:
        data = json.loads((region_dir / ref).read_text(encoding="utf-8"))
        if data.get("type") == "FeatureCollection":
            geoms = [
                shape(f["geometry"])
                for f in data["features"]
                if f.get("properties", {}).get("role", "coverage") == "coverage"
            ]
            return unary_union(geoms)
        if data.get("type") == "Feature":
            return shape(data["geometry"])
        return shape(data)
    return box(*meta["bbox"])


def to_geojson(geom: BaseGeometry | None) -> dict[str, Any] | None:
    return mapping(geom) if geom is not None and not geom.is_empty else None
