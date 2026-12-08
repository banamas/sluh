"""Auth, map, sync and error-message behaviour."""

from tests.conftest import STOP_UNIVERMAG


def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["database"] is True


def test_register_login_me(client):
    r = client.post(
        "/auth/register", json={"email": "new.user@example.com", "password": "longpassword1", "full_name": "Тест"}
    )
    assert r.status_code == 201
    token = r.json()["access_token"]
    me = client.get("/users/me", headers={"Authorization": f"Bearer {token}"})
    assert me.json()["email"] == "new.user@example.com"
    assert me.json()["role"] == "USER"
    dup = client.post("/auth/register", json={"email": "new.user@example.com", "password": "longpassword1"})
    assert dup.status_code == 409
    assert dup.json()["error"]["message"] == "Аккаунт с таким email уже существует."


def test_cannot_self_register_as_admin(client):
    r = client.post("/auth/register", json={"email": "evil@example.com", "password": "longpassword1", "role": "ADMIN"})
    assert r.status_code == 422
    assert r.json()["error"]["message"] == "Проверьте введённые данные."


def test_bad_password_message(client):
    r = client.post("/auth/login", json={"email": "user@demo.sluh.kz", "password": "wrong"})
    assert r.status_code == 401
    assert r.json()["error"]["message"] == "Неверный email или пароль."


def test_protected_endpoint_requires_login(client):
    r = client.get("/users/me")
    assert r.status_code == 401
    assert "войти" in r.json()["error"]["message"]


def test_regions_listed_from_data_not_code(client):
    regions = client.get("/map/regions").json()
    pilot = next(r for r in regions if r["slug"] == "kokshetau-pilot")
    assert pilot["city"] == "Кокшетау"
    assert pilot["config"]["demo"]["default_start"] == "stop-univermag"


def test_search_category_word_returns_nearest_of_category(client):
    r = client.get("/map/search", params={"q": "аптека", **STOP_UNIVERMAG}).json()
    assert r[0]["category"] == "pharmacy"
    dists = [x["distance_m"] for x in r if x["category"] == "pharmacy"]
    assert dists == sorted(dists)


def test_search_university_alias(client, university_poi_id):
    r = client.get("/map/search", params={"q": "Уалиханов", **STOP_UNIVERMAG}).json()
    assert r[0]["category"] == "university"


def test_nearby_and_where(client):
    near = client.get("/map/nearby", params={**STOP_UNIVERMAG, "radius": 200}).json()
    assert near["items"], "something must be around a real bus stop"
    assert near["items"][0]["distance_m"] <= near["items"][-1]["distance_m"]
    where = client.get("/map/where", params=STOP_UNIVERMAG).json()
    assert where["in_coverage"] is True
    assert where["street"]


def test_out_of_coverage_message(client):
    r = client.post(
        "/routes/calculate",
        json={"start": {"lat": 51.1694, "lon": 71.4491}, "destination": {"lat": 51.17, "lon": 71.45}},
    )
    assert r.status_code == 422
    assert "вне зоны покрытия" in r.json()["error"]["message"]


def test_offline_bundle_contains_all_layers(client):
    b = client.get("/sync/bundle").json()
    assert b["format"] == "sluh-region-bundle/1"
    for layer in (
        "path_segments",
        "pois",
        "entrances",
        "obstacles",
        "danger_zones",
        "safe_zones",
        "beacons",
        "buildings",
    ):
        assert b["layers"][layer]["features"], layer
    obstacles = b["layers"]["obstacles"]["features"]
    live = [f for f in obstacles if f["properties"]["demo_role"] == "live"]
    assert live and live[0]["properties"]["is_demo"] is True and live[0]["properties"]["active"] is False
    assert all(f["properties"]["is_demo"] for f in b["layers"]["beacons"]["features"])


def test_obstacles_since_returns_changes(client, admin_h):
    t = client.get("/map/obstacles").json()["server_time"]
    created = client.post(
        "/admin/obstacles",
        headers=admin_h,
        json={
            "type": "pit",
            "risk_level": "medium",
            "geometry": {"type": "Point", "coordinates": [69.3745, 53.2827]},
            "attributes": {"warning_radius_m": 10},
        },
    ).json()
    changed = client.get("/map/obstacles", params={"since": t}).json()["features"]
    assert any(f["id"] == created["id"] for f in changed)
    client.delete(f"/admin/obstacles/{created['properties']['id']}", headers=admin_h)
