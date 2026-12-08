"""Safety router on small synthetic networks (no database)."""

import pytest
from shapely.geometry import Point, Polygon

from app.services.geo import LocalProjection
from app.services.guidance import build_maneuvers, route_hazards
from app.services.i18n import plural_ru, safer_text
from app.services.routing import HazardInput, PedestrianGraph, RoutingError, SegmentInput, plan_with_comparison

CENTER = (69.37, 53.28)
P = LocalProjection(*CENTER)


def ll(x: float, y: float) -> tuple[float, float]:
    """metres east/north of CENTER -> lon/lat"""
    return P.to_lonlat(x, y)


def seg(i, kind, *pts, **kw):
    return SegmentInput(i, kind, [ll(*p) for p in pts], **kw)


def square_with_west_shortcut():
    """SW(0,0) -> NE(100,100). West route: up the west side then along the north side (200 m).
    East route: along the south side then up the east side, with a 30 m detour bump (230 m)."""
    return PedestrianGraph(
        [
            seg(1, "sidewalk", (0, 0), (0, 100), street_name="West st"),
            seg(2, "sidewalk", (0, 100), (100, 100), street_name="North st"),
            seg(3, "sidewalk", (0, 0), (50, 0), (50, -15), (65, -15), (65, 0), (100, 0), street_name="South st"),
            seg(4, "sidewalk", (100, 0), (100, 100), street_name="East st"),
        ],
        CENTER,
    )


def obstacle(x, y, severity="high", blocks=False, otype="construction_barrier", radius=20):
    return HazardInput(f"obstacle:{x}:{y}", "obstacle", otype, severity, Point(ll(x, y)), radius, blocks)


def test_straight_route_length():
    g = PedestrianGraph([seg(1, "sidewalk", (0, 0), (0, 50), (0, 120))], CENTER)
    plan = g.route(ll(0, 0), ll(0, 120))
    assert plan.length_m == pytest.approx(120, abs=0.5)
    assert plan.start_snap_m < 0.5


def test_baseline_takes_shortest_path():
    g = square_with_west_shortcut()
    plan = g.route(ll(0, 0), ll(100, 100), [], "shortest")
    assert plan.length_m == pytest.approx(200, abs=1)
    assert {p.street_name for p in plan.pieces} == {"West st", "North st"}


def test_high_obstacle_is_avoided_and_compared_with_baseline():
    g = square_with_west_shortcut()
    hz = [obstacle(0, 50)]
    res = plan_with_comparison(g, ll(0, 0), ll(100, 100), hz)
    streets = {p.street_name for p in res["plan"].pieces}
    assert "West st" not in streets, "router must detour around the barrier"
    assert res["safer_alternative_chosen"] is True
    assert res["extra_m"] == pytest.approx(30, abs=2)
    assert res["shortest"].risk > res["plan"].risk
    assert "30 метров длиннее" in safer_text(res["extra_m"], "ru")


def test_low_obstacle_does_not_force_long_detour():
    g = square_with_west_shortcut()
    plan = g.route(ll(0, 0), ll(100, 100), [obstacle(0, 50, severity="low")])
    assert "West st" in {p.street_name for p in plan.pieces}


def test_blocking_obstacle_removes_edge_and_no_route_when_isolated():
    g = PedestrianGraph([seg(1, "sidewalk", (0, 0), (0, 100))], CENTER)
    with pytest.raises(RoutingError) as exc:
        g.route(ll(0, 0), ll(0, 100), [obstacle(0, 50, blocks=True, otype="closed_passage")])
    assert exc.value.code in ("no_route", "out_of_coverage")


def test_reroute_from_off_route_position():
    g = square_with_west_shortcut()
    # User drifted 12 m east of the west sidewalk, half way up.
    plan = g.route(ll(12, 40), ll(100, 100))
    assert plan.start_snap_m == pytest.approx(12, abs=1)
    assert plan.length_m == pytest.approx(60 + 100, abs=2)


def test_snapping_prefers_sidewalk_over_main_road():
    g = PedestrianGraph(
        [
            seg(1, "road_main", (0, 0), (0, 100), street_name="Avenue"),
            seg(2, "sidewalk", (8, 0), (8, 100), street_name="Avenue"),
            seg(3, "footway", (0, 0), (8, 0)),
        ],
        CENTER,
    )
    w = g.weights([])
    edge, _, _, dist = g.snap(*ll(3, 50), w.blocked)
    assert edge.segment.kind == "sidewalk"
    assert dist == pytest.approx(5, abs=0.5)


def test_maneuvers_turns_and_crossing():
    g = PedestrianGraph(
        [
            seg(1, "sidewalk", (0, 0), (0, 60), street_name="Abay st"),
            seg(2, "sidewalk", (0, 60), (40, 60), street_name="Auelbekov st"),
            seg(3, "crosswalk", (40, 60), (52, 60), street_name="Temirbekov st", has_traffic_signals=True),
            seg(4, "sidewalk", (52, 60), (52, 0), street_name="Temirbekov st"),
            seg(5, "sidewalk", (40, 60), (40, 90)),
        ],
        CENTER,
    )
    plan = g.route(ll(0, 0), ll(52, 20))
    ms = build_maneuvers(g, plan, "ru")
    types = [m.type for m in ms]
    assert types[0] == "depart" and types[-1] == "arrive"
    assert "turn_right" in types
    cross = next(m for m in ms if m.type == "cross_road")
    assert cross.has_traffic_signals is True
    assert cross.distance_along_m == pytest.approx(100, abs=1)
    assert "светофор" in cross.text
    turn = next(m for m in ms if m.type == "turn_right")
    assert turn.distance_along_m == pytest.approx(60, abs=1)


def test_hazard_on_route_reports_distance_and_side():
    g = PedestrianGraph([seg(1, "sidewalk", (0, 0), (0, 200))], CENTER)
    h = obstacle(3, 120, severity="medium", radius=15, otype="pit")
    plan = g.route(ll(0, 0), ll(0, 200), [h])
    hz = route_hazards(g, plan, [h], "ru")
    assert len(hz) == 1
    assert hz[0].distance_along_m == pytest.approx(120, abs=1)
    assert hz[0].side == "right"
    assert "яма" in hz[0].text


def test_danger_zone_raises_cost_and_safe_zone_lowers_it():
    g = square_with_west_shortcut()
    zone = Polygon([ll(-10, 20), ll(10, 20), ll(10, 80), ll(-10, 80)])
    danger = HazardInput("danger_zone:1", "danger_zone", "heavy_traffic", "high", zone, 10)
    safe = HazardInput("safe_zone:1", "safe_zone", "pedestrian_zone", "none", zone, 0)
    base = g.weights([]).cost
    with_danger = g.weights([danger]).cost
    with_safe = g.weights([safe]).cost
    west = [e.idx for e in g.edges if e.segment.street_name == "West st"]
    assert all(with_danger[i] > base[i] for i in west)
    assert all(with_safe[i] < base[i] for i in west)


def test_plural_ru():
    assert [plural_ru(n) for n in (1, 3, 5, 11, 21, 104)] == ["метр", "метра", "метров", "метров", "метр", "метра"]


def test_geodesic_area_matches_local_projection():
    from shapely.geometry import box

    from app.services.coverage import geodesic_area_m2
    from app.services.geo import LocalProjection

    zone = box(69.36, 53.277, 69.382, 53.29)
    planar = LocalProjection(69.371, 53.2835).geom_to_m(zone).area
    geodesic = geodesic_area_m2(zone)
    assert abs(geodesic - planar) / planar < 0.005  # ellipsoid vs sphere-based plane: < 0.5 %
    assert 2.0e6 < geodesic < 2.3e6
    holed = zone.difference(box(69.365, 53.28, 69.366, 53.281))
    assert geodesic_area_m2(holed) < geodesic
