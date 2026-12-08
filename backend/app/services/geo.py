"""Small geodesy toolkit shared by importers, routing and hazard analysis.

Pilot zones are a few km across, so a local equirectangular projection centred on the region
is accurate to centimetres and keeps shapely math in metres without a pyproj dependency.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from shapely.geometry import LineString, Point
from shapely.geometry.base import BaseGeometry
from shapely.ops import transform

EARTH_RADIUS_M = 6_371_008.8


def haversine_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(a))


def bearing_deg(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    x = math.sin(dl) * math.cos(p2)
    y = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def angle_diff(a: float, b: float) -> float:
    """Signed smallest difference b - a in degrees, range (-180, 180]. Positive = clockwise (right)."""
    d = (b - a + 540) % 360 - 180
    return 180.0 if d == -180 else d


@dataclass(frozen=True)
class LocalProjection:
    """Equirectangular projection around (lon0, lat0) producing metres."""

    lon0: float
    lat0: float

    @property
    def _kx(self) -> float:
        return math.cos(math.radians(self.lat0)) * math.pi * EARTH_RADIUS_M / 180

    @property
    def _ky(self) -> float:
        return math.pi * EARTH_RADIUS_M / 180

    def to_xy(self, lon: float, lat: float) -> tuple[float, float]:
        return (lon - self.lon0) * self._kx, (lat - self.lat0) * self._ky

    def to_lonlat(self, x: float, y: float) -> tuple[float, float]:
        return x / self._kx + self.lon0, y / self._ky + self.lat0

    def geom_to_m(self, geom: BaseGeometry) -> BaseGeometry:
        kx, ky, lon0, lat0 = self._kx, self._ky, self.lon0, self.lat0
        return transform(lambda x, y, z=None: ((x - lon0) * kx, (y - lat0) * ky), geom)

    def geom_to_ll(self, geom: BaseGeometry) -> BaseGeometry:
        kx, ky, lon0, lat0 = self._kx, self._ky, self.lon0, self.lat0
        return transform(lambda x, y, z=None: (x / kx + lon0, y / ky + lat0), geom)


def line_length_m(coords: list[tuple[float, float]]) -> float:
    return sum(haversine_m(*coords[i], *coords[i + 1]) for i in range(len(coords) - 1))


def point_along(coords: list[tuple[float, float]], distance_m: float) -> tuple[float, float]:
    """Point at ``distance_m`` along a lon/lat polyline (clamped to the ends)."""
    if distance_m <= 0:
        return coords[0]
    walked = 0.0
    for i in range(len(coords) - 1):
        seg = haversine_m(*coords[i], *coords[i + 1])
        if walked + seg >= distance_m and seg > 0:
            t = (distance_m - walked) / seg
            return (
                coords[i][0] + (coords[i + 1][0] - coords[i][0]) * t,
                coords[i][1] + (coords[i + 1][1] - coords[i][1]) * t,
            )
        walked += seg
    return coords[-1]


def project_on_line(
    proj: LocalProjection, coords: list[tuple[float, float]], lon: float, lat: float
) -> tuple[float, float]:
    """Return (distance_along_m, offset_m) of a point relative to a lon/lat polyline."""
    line = LineString([proj.to_xy(*c) for c in coords])
    pt = Point(proj.to_xy(lon, lat))
    return line.project(pt), line.distance(pt)
