"""Turn-by-turn maneuvers and hazards along a planned route.

Output is structured (type + numbers + names) so the client can voice it in the user's language
and re-time announcements against live GPS progress.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any

from shapely.geometry import LineString, Point

from app.services import i18n
from app.services.geo import angle_diff, bearing_deg, point_along
from app.services.routing import HazardInput, PedestrianGraph, RoutePlan

TURN_MIN_DEG = 30
TURN_STRONG_DEG = 55
LOOK_M = 9.0


@dataclass
class Maneuver:
    type: str
    distance_along_m: float
    lon: float
    lat: float
    street: str | None = None
    bearing_after: float | None = None
    turn_angle: float | None = None
    has_traffic_signals: bool | None = None
    length_m: float | None = None
    text: str = ""


@dataclass
class RouteHazard:
    key: str
    source: str
    type: str
    severity: str
    distance_along_m: float
    offset_m: float
    side: str
    warning_radius_m: float
    lon: float
    lat: float
    name: str | None = None
    description: str | None = None
    voice: dict[str, str | None] = field(default_factory=dict)
    avoided: bool = False
    is_demo: bool = False
    text: str = ""


def _cum(coords: list[tuple[float, float]], plan: RoutePlan) -> list[float]:
    out, d = [0.0], 0.0
    for p in plan.pieces:
        d += p.length
        out.append(d)
    return out


def _turn_type(delta: float) -> str:
    a = abs(delta)
    side = "right" if delta > 0 else "left"
    if a < TURN_MIN_DEG:
        return "continue"
    if a < 50:
        return f"slight_{side}"
    if a < 135:
        return f"turn_{side}"
    return f"sharp_{side}"


def build_maneuvers(
    graph: PedestrianGraph, plan: RoutePlan, lang: str = "ru", destination_name: str | None = None
) -> list[Maneuver]:
    pieces = plan.pieces
    if not pieces:
        return []
    coords = [pieces[0].start] + [p.end for p in pieces]
    cum = _cum(coords, plan)
    total = cum[-1]
    out: list[Maneuver] = []

    first_bearing = bearing_deg(*coords[0], *point_along(coords, min(LOOK_M, total)))
    out.append(
        Maneuver(
            "depart",
            0.0,
            coords[0][0],
            coords[0][1],
            street=_street_ahead(pieces, 0),
            bearing_after=round(first_bearing),
        )
    )

    candidates: list[Maneuver] = []
    for i in range(1, len(coords) - 1):
        d = cum[i]
        prev_piece, next_piece = pieces[i - 1], pieces[i]
        b_in = bearing_deg(*point_along(coords, max(0.0, d - LOOK_M)), *coords[i])
        b_out = bearing_deg(*coords[i], *point_along(coords, min(total, d + LOOK_M)))
        delta = angle_diff(b_in, b_out)
        node = prev_piece.node_at_end
        junction = node is not None and node not in ("S", "T") and graph.degree(node) >= 3
        # Special transitions are always announced.
        if next_piece.kind == "crosswalk" and prev_piece.kind != "crosswalk":
            seg_len = _run_length(pieces, i, "crosswalk")
            candidates.append(
                Maneuver(
                    "cross_road",
                    d,
                    *coords[i],
                    street=_street_ahead(pieces, i),
                    bearing_after=round(b_out),
                    turn_angle=round(delta),
                    has_traffic_signals=next_piece.has_traffic_signals,
                    length_m=round(seg_len),
                )
            )
            continue
        if next_piece.kind == "stairs" and prev_piece.kind != "stairs":
            candidates.append(
                Maneuver(
                    "stairs",
                    d,
                    *coords[i],
                    bearing_after=round(b_out),
                    turn_angle=round(delta),
                    length_m=round(_run_length(pieces, i, "stairs")),
                )
            )
            continue
        if next_piece.kind.startswith("road_") and not prev_piece.kind.startswith("road_"):
            candidates.append(
                Maneuver(
                    "road_section",
                    d,
                    *coords[i],
                    street=_street_ahead(pieces, i),
                    bearing_after=round(b_out),
                    turn_angle=round(delta),
                    length_m=round(_run_length(pieces, i, "road")),
                )
            )
            continue
        if abs(delta) >= TURN_STRONG_DEG or (abs(delta) >= TURN_MIN_DEG and junction):
            candidates.append(
                Maneuver(
                    _turn_type(delta),
                    d,
                    *coords[i],
                    street=_street_ahead(pieces, i),
                    bearing_after=round(b_out),
                    turn_angle=round(delta),
                )
            )

    # Non-maximum suppression: curved sidewalks produce several small bends close together.
    for m in candidates:
        if total - m.distance_along_m < 8 and m.type not in ("cross_road", "stairs"):
            continue  # a bend right at the destination is noise; last-meters guidance takes over
        if (
            out
            and out[-1].type.startswith(("turn", "slight", "sharp"))
            and m.type.startswith(("turn", "slight", "sharp"))
            and m.distance_along_m - out[-1].distance_along_m < 12
        ):
            if abs(m.turn_angle or 0) > abs(out[-1].turn_angle or 0):
                out[-1] = m
            continue
        out.append(m)

    out.append(Maneuver("arrive", round(total, 1), coords[-1][0], coords[-1][1], street=destination_name))
    for m in out:
        m.distance_along_m = round(m.distance_along_m, 1)
        m.text = i18n.maneuver_text(m.type, lang, street=m.street, signals=m.has_traffic_signals, length=m.length_m)
    return out


def _street_ahead(pieces: list, i: int) -> str | None:
    for p in pieces[i : i + 6]:
        if p.street_name:
            return p.street_name
    return None


def _run_length(pieces: list, i: int, kind_prefix: str) -> float:
    total = 0.0
    for p in pieces[i:]:
        if not p.kind.startswith(kind_prefix):
            break
        total += p.length
    return total


def route_hazards(
    graph: PedestrianGraph, plan: RoutePlan, hazards: list[HazardInput], lang: str = "ru"
) -> list[RouteHazard]:
    """Known hazards within their warning radius of the route, ordered by distance along it."""
    coords = plan.coords
    if len(coords) < 2:
        return []
    proj = graph.proj
    line = LineString([proj.to_xy(*c) for c in coords])
    out: list[RouteHazard] = []
    for h in hazards:
        if h.source == "safe_zone":
            continue
        gm = proj.geom_to_m(h.geom)
        dist = line.distance(gm)
        if dist > h.warning_radius_m:
            continue
        # Use the point of the hazard closest to the route for "in N metres".
        near = gm if gm.geom_type == "Point" else _nearest_point(gm, line)
        along = line.project(near)
        if gm.geom_type != "Point" and line.intersects(gm):
            inter = line.intersection(gm)
            pts = [Point(c) for g in getattr(inter, "geoms", [inter]) for c in g.coords]
            if pts:
                along = min(line.project(p) for p in pts)
        side = _side(line, along, near)
        lon, lat = proj.to_lonlat(near.x, near.y)
        rh = RouteHazard(
            key=h.key,
            source=h.source,
            type=h.type,
            severity=h.severity,
            distance_along_m=round(along, 1),
            offset_m=round(dist, 1),
            side=side,
            warning_radius_m=h.warning_radius_m,
            lon=lon,
            lat=lat,
            name=h.name,
            description=h.description,
            voice=h.voice,
            avoided=dist > 3.0 and h.severity in ("high", "critical"),
            is_demo=h.is_demo,
        )
        rh.text = i18n.hazard_text(rh.type, lang, custom=h.voice.get(lang) if h.voice else None)
        out.append(rh)

    # Infrastructure-derived warnings (crossings, stairs, no sidewalk) come from maneuvers.
    out.sort(key=lambda r: r.distance_along_m)
    return out


def _nearest_point(geom, line: LineString) -> Point:
    from shapely.ops import nearest_points

    return nearest_points(geom, line)[0]


def _side(line: LineString, along: float, pt: Point) -> str:
    a = line.interpolate(max(0.0, along - 2))
    b = line.interpolate(min(line.length, along + 2))
    cross = (b.x - a.x) * (pt.y - a.y) - (b.y - a.y) * (pt.x - a.x)
    if abs(cross) < 1.0:
        return "ahead"
    return "left" if cross > 0 else "right"


def summarize(maneuvers: list[Maneuver], hazards: list[RouteHazard]) -> dict[str, Any]:
    crossings = [m for m in maneuvers if m.type == "cross_road"]
    return {
        "crossings": len(crossings),
        "signalized_crossings": sum(1 for m in crossings if m.has_traffic_signals),
        "stairs": sum(1 for m in maneuvers if m.type == "stairs"),
        "road_sections": sum(1 for m in maneuvers if m.type == "road_section"),
        "hazards": len(hazards),
        "high_risk_hazards": sum(1 for h in hazards if h.severity in ("high", "critical")),
    }


def as_dicts(items: list) -> list[dict[str, Any]]:
    return [asdict(i) for i in items]
