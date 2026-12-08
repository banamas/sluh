"""End-to-end navigation scenarios on the real Kokshetau pilot data."""

import pytest

from app.services.geo import haversine_m, point_along
from tests.conftest import KU_MAIN_ENTRANCE, STOP_UNIVERMAG


@pytest.fixture(scope="module")
def demo_route(client, user_h, university_poi_id):
    r = client.post(
        "/routes/calculate",
        headers=user_h,
        json={
            "start": STOP_UNIVERMAG,
            "destination": {"poi_id": university_poi_id},
            "lang": "ru",
            "is_demo": True,
            "start_label": "Остановка Универмаг",
        },
    )
    assert r.status_code == 200, r.text
    return r.json()


def test_route_built_to_main_entrance(demo_route):
    assert 550 < demo_route["distance_m"] < 900
    end = demo_route["geometry"]["coordinates"][-1]
    assert haversine_m(*end, *KU_MAIN_ENTRANCE) < 1.0, "guidance must end at the door, not the building centroid"
    ent = demo_route["destination"]["entrance"]
    assert ent["entrance_type"] == "main" and ent["source"] == "osm"
    assert len(demo_route["destination"]["entrances"]) >= 2  # main (OSM) + demo side entrance
    assert demo_route["maneuvers"][0]["type"] == "depart"
    assert demo_route["maneuvers"][-1]["type"] == "arrive"
    assert any(m["type"] == "cross_road" for m in demo_route["maneuvers"])


def test_safety_layer_prefers_safer_route_and_says_so_honestly(demo_route):
    cmp = demo_route["comparison"]
    assert cmp["safer_alternative_chosen"] is True
    assert cmp["extra_m"] > 5
    assert cmp["safest_risk"] < cmp["baseline_risk"]
    assert cmp["message"].startswith("Есть более безопасный маршрут по доступным данным")
    text = (demo_route["safety_note"] + demo_route["disclaimer"]).lower()
    assert "гарантир" not in text and "абсолютно" not in text


def test_side_entrance_preference(client, university_poi_id):
    r = client.post(
        "/routes/calculate",
        json={
            "start": STOP_UNIVERMAG,
            "destination": {"poi_id": university_poi_id},
            "entrance_preference": "side",
            "save": False,
        },
    ).json()
    assert r["destination"]["entrance"]["entrance_type"] == "side"
    assert r["destination"]["entrance"]["is_demo"] is True


def test_live_obstacle_triggers_reroute_around_it(client, user_h, admin_h, demo_route):
    scenario = client.get("/demo/scenario").json()
    live = scenario["live_obstacles"][0]
    ob_lon, ob_lat = live["geometry"]["coordinates"]
    coords = [tuple(c) for c in demo_route["geometry"]["coordinates"]]
    # Position the user ~18 m before the obstacle along the current route.
    from shapely.geometry import LineString, Point

    from app.services.geo import LocalProjection

    proj = LocalProjection(*coords[0])
    line = LineString([proj.to_xy(*c) for c in coords])
    along = line.project(Point(proj.to_xy(ob_lon, ob_lat)))
    assert line.distance(Point(proj.to_xy(ob_lon, ob_lat))) < 6, "live demo obstacle must sit on the demo route"
    pos = point_along(coords, along - 18)

    act = client.post(f"/demo/obstacles/{live['properties']['id']}/activate", headers=user_h)
    assert act.status_code == 200 and act.json()["properties"]["active"] is True
    rr = client.post(
        "/routes/recalculate",
        headers=user_h,
        json={
            "route_id": demo_route["route_id"],
            "position": {"lat": pos[1], "lon": pos[0]},
            "reason": "obstacle",
            "is_demo": True,
        },
    )
    assert rr.status_code == 200, rr.text
    new_line = LineString([proj.to_xy(*c) for c in rr.json()["geometry"]["coordinates"]])
    assert new_line.distance(Point(proj.to_xy(ob_lon, ob_lat))) > 3, (
        "new route must not pass through the closed passage"
    )
    hist = client.get(f"/routes/{demo_route['route_id']}", headers=user_h).json()
    assert hist["reroutes"] == 1
    client.post("/demo/reset", headers=admin_h)


def test_deviation_reroute_counts(client, user_h, university_poi_id):
    r = client.post(
        "/routes/calculate",
        headers=user_h,
        json={"start": STOP_UNIVERMAG, "destination": {"poi_id": university_poi_id}},
    ).json()
    off = {"lat": 53.28290, "lon": 69.37560}  # a block away from the planned line
    rr = client.post(
        "/routes/recalculate", headers=user_h, json={"route_id": r["route_id"], "position": off, "reason": "deviation"}
    ).json()
    assert rr["route_id"] == r["route_id"]
    h = client.get(f"/routes/{r['route_id']}", headers=user_h).json()
    assert h["deviations"] == 1 and h["reroutes"] == 1


def test_route_events_history_and_finish(client, user_h, demo_route):
    rid = demo_route["route_id"]
    for ev in ("route_started", "warning", "beacon", "last_meters"):
        assert (
            client.post(
                f"/routes/{rid}/events",
                headers=user_h,
                json={"event_type": ev, "lat": 53.2834, "lon": 69.3706, "payload": {"k": ev}},
            ).status_code
            == 201
        )
    client.post(
        f"/routes/{rid}/track",
        headers=user_h,
        json={"points": [{"lat": 53.2826, "lon": 69.3769, "accuracy_m": 5}, {"lat": 53.2827, "lon": 69.3765}]},
    )
    done = client.post(f"/routes/{rid}/finish", headers=user_h, json={"status": "completed"}).json()
    assert done["status"] == "completed" and done["warnings"] >= 1
    history = client.get("/routes/history", headers=user_h).json()
    row = next(h for h in history if h["id"] == rid)
    for key in ("created_at", "start", "destination", "distance_m", "actual_duration_s", "deviations", "warnings"):
        assert key in row


def test_cannot_read_someone_elses_route(client, caregiver_h, demo_route):
    r = client.get(f"/routes/{demo_route['route_id']}", headers=caregiver_h)
    assert r.status_code == 403


def test_pharmacy_route_from_voice_like_query(client):
    """'Мне нужно в аптеку' -> search by category word -> route."""
    best = client.get("/map/search", params={"q": "аптека", **STOP_UNIVERMAG}).json()[0]
    r = client.post(
        "/routes/calculate", json={"start": STOP_UNIVERMAG, "destination": {"poi_id": best["id"]}, "save": False}
    )
    assert r.status_code == 200
    assert r.json()["distance_m"] > 0
