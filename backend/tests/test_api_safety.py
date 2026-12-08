"""Reports, SOS, caregiver cabinet, admin editing, AI and statistics."""

import io

from PIL import Image

from tests.conftest import STOP_UNIVERMAG


def test_report_obstacle_and_moderation_affects_routing(client, user_h, admin_h):
    body = {
        "lat": 53.28262,
        "lon": 69.37500,
        "report_type": "pit",
        "comment": "Открытый люк",
        "accuracy_m": 6,
        "client_ref": "offline-123",
    }
    r = client.post("/reports", headers=user_h, json=body)
    assert r.status_code == 201
    assert r.json()["message"] == "Спасибо. Информация сохранена."
    # Offline queue retry must not duplicate.
    again = client.post("/reports", headers=user_h, json=body).json()
    assert again["id"] == r.json()["id"]

    pending = client.get("/admin/moderation/reports", params={"status": "pending"}, headers=admin_h).json()
    assert any(p["id"] == r.json()["id"] for p in pending)
    approved = client.post(
        f"/admin/moderation/reports/{r.json()['id']}",
        headers=admin_h,
        json={"decision": "approve", "risk_level": "high", "warning_radius_m": 20},
    ).json()
    assert approved["status"] == "approved" and approved["obstacle_id"]
    obstacles = client.get("/map/obstacles").json()["features"]
    ob = next(f for f in obstacles if f["properties"]["id"] == approved["obstacle_id"])
    assert ob["properties"]["source"] == "user_report"
    client.delete(f"/admin/obstacles/{approved['obstacle_id']}", headers=admin_h)


def test_report_validation_message(client, user_h):
    r = client.post("/reports", headers=user_h, json={"lat": 53.28, "lon": 69.37, "report_type": "ufo"})
    assert r.status_code == 422
    assert r.json()["error"]["message"] == "Проверьте введённые данные."


def test_sos_reaches_caregiver(client, user_h, caregiver_h):
    with client.websocket_connect(f"/ws?token={caregiver_h['Authorization'].split()[1]}") as ws:
        assert ws.receive_json()["type"] == "hello"
        r = client.post(
            "/sos",
            headers=user_h,
            json={
                "lat": 53.28256,
                "lon": 69.37692,
                "accuracy_m": 5,
                "heading": 270,
                "battery_level": 0.64,
                "is_demo": True,
            },
        )
        assert r.status_code == 201
        sos = r.json()
        assert sos["message"] == "SOS активирован. Отправляю ваше местоположение доверенному контакту."
        assert sos["caregivers_linked"] == 1
        assert sos["delivered_online"] >= 1
        pushed = ws.receive_json()
        assert pushed["type"] == "sos" and pushed["sos"]["id"] == sos["id"]
    feed = client.get("/caregiver/sos", headers=caregiver_h).json()
    assert feed[0]["id"] == sos["id"] and feed[0]["map_url"]
    users = client.get("/caregiver/users", headers=caregiver_h).json()
    card = users[0]
    assert card["active_sos"]["id"] == sos["id"]
    assert card["location"]["lat"] == 53.28256
    ack = client.patch(f"/sos/{sos['id']}", headers=caregiver_h, json={"status": "acknowledged"})
    assert ack.json()["status"] == "acknowledged"
    client.patch(f"/sos/{sos['id']}", headers=user_h, json={"status": "resolved"})


def test_location_sharing_and_caregiver_view(client, user_h, caregiver_h):
    client.post(
        "/users/me/location",
        headers=user_h,
        json={**STOP_UNIVERMAG, "accuracy_m": 4, "battery_level": 0.8, "nav_status": "navigating"},
    )
    users = client.get("/caregiver/users", headers=caregiver_h).json()
    assert users[0]["nav_status"] == "navigating"
    assert users[0]["battery_level"] == 0.8
    uid = users[0]["user_id"]
    loc = client.get("/caregiver/location", params={"user_id": uid}, headers=caregiver_h).json()
    assert loc["location"]["map_url"].startswith("https://")


def test_caregiver_cannot_see_unlinked_user(client, caregiver_h):
    r = client.get("/caregiver/location", params={"user_id": 999999}, headers=caregiver_h)
    assert r.status_code == 403


def test_user_cannot_use_admin_api(client, user_h):
    r = client.post(
        "/admin/obstacles",
        headers=user_h,
        json={"type": "pit", "geometry": {"type": "Point", "coordinates": [69.37, 53.28]}},
    )
    assert r.status_code == 403
    assert r.json()["error"]["message"] == "Недостаточно прав для этого действия."


def test_admin_crud_obstacle_entrance_beacon_zone(client, admin_h):
    ob = client.post(
        "/admin/obstacles",
        headers=admin_h,
        json={
            "type": "construction_barrier",
            "risk_level": "high",
            "name": "Тест",
            "geometry": {"type": "Point", "coordinates": [69.3740, 53.2826]},
            "attributes": {"warning_radius_m": 25, "blocks_passage": False, "valid_until": "2030-01-01T00:00:00+00:00"},
        },
    )
    assert ob.status_code == 201, ob.text
    oid = ob.json()["properties"]["id"]
    upd = client.put(f"/admin/obstacles/{oid}", headers=admin_h, json={"risk_level": "medium", "active": False}).json()
    assert upd["properties"]["risk_level"] == "medium" and upd["properties"]["active"] is False
    assert client.delete(f"/admin/obstacles/{oid}", headers=admin_h).status_code == 200

    bad = client.post(
        "/admin/beacons",
        headers=admin_h,
        json={"type": "ibeacon", "geometry": {"type": "Point", "coordinates": [69.3706, 53.2834]}},
    )
    assert bad.status_code == 422 and "uuid" in bad.json()["error"]["message"]
    bcn = client.post(
        "/admin/beacons",
        headers=admin_h,
        json={
            "type": "ibeacon",
            "name": "Вход",
            "geometry": {"type": "Point", "coordinates": [69.3706, 53.2834]},
            "attributes": {
                "uuid": "e2c56db5-dffb-48d2-b060-d0f5a71096e0",
                "major": 1,
                "minor": 9,
                "purpose": "entrance",
            },
        },
    )
    assert bcn.status_code == 201 and bcn.json()["properties"]["uuid"] == "E2C56DB5-DFFB-48D2-B060-D0F5A71096E0"

    ent = client.post(
        "/admin/entrances",
        headers=admin_h,
        json={
            "type": "entrance",
            "name": "Вход со двора",
            "geometry": {"type": "Point", "coordinates": [69.3701, 53.2830]},
            "attributes": {"entrance_type": "service"},
        },
    )
    assert ent.status_code == 201
    wrong_geom = client.post(
        "/admin/danger_zones",
        headers=admin_h,
        json={"type": "intersection", "geometry": {"type": "Point", "coordinates": [69.37, 53.28]}},
    )
    assert wrong_geom.status_code == 422 and "Polygon" in wrong_geom.json()["error"]["message"]
    poi = client.post(
        "/admin/pois",
        headers=admin_h,
        json={
            "type": "poi",
            "name": "Пункт выдачи",
            "geometry": {"type": "Point", "coordinates": [69.3720, 53.2830]},
            "attributes": {"category": "shop", "aliases": ["выдача"]},
        },
    )
    assert poi.status_code == 201


def _jpeg() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (320, 240), (120, 120, 120)).save(buf, format="JPEG")
    return buf.getvalue()


def test_ai_demo_is_explicitly_flagged(client):
    r = client.post(
        "/ai/analyze-image", files={"image": ("f.jpg", _jpeg(), "image/jpeg")}, data={"lang": "ru", "demo": "true"}
    )
    assert r.status_code == 200
    j = r.json()
    assert j["is_demo"] is True and j["provider"] == "demo"
    assert j["speech"].startswith("Демонстрационный анализ")
    assert all(0 <= o["confidence"] <= 1 for o in j["objects"])


def test_ai_real_provider_never_falls_back_to_demo(client):
    status = client.get("/ai/status").json()
    r = client.post("/ai/analyze-image", files={"image": ("f.jpg", _jpeg(), "image/jpeg")}, data={"lang": "ru"})
    if status["real_provider_available"]:
        assert r.status_code == 200 and r.json()["is_demo"] is False
        assert "не гарантирует" in r.json()["speech"] or r.json()["objects"]
    else:
        assert r.status_code == 503
        assert r.json()["error"]["message"].startswith("Анализ изображения сейчас недоступен")


def test_stats_dashboard(client, admin_h, user_h):
    s = client.get("/stats/overview", headers=admin_h).json()
    for k in ("routes", "warnings", "obstacles_detected", "reports", "sos", "avg_route_duration_s", "reroutes"):
        assert k in s["totals"]
    assert s["totals"]["routes"] >= 1 and s["totals"]["sos"] >= 1
    assert client.get("/stats/overview", headers=user_h).status_code == 403
    mine = client.get("/stats/me", headers=user_h).json()
    assert mine["totals"]["routes"] >= 1
