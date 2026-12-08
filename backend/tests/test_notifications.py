"""Helper events: route started/arrived, SOS delivery reporting, push tickets, stale positions."""

from datetime import UTC, datetime, timedelta

import pytest

from app.db.session import SessionLocal
from app.models import Notification, PushToken, User
from app.services import push
from app.services.events import check_stale_locations
from tests.conftest import STOP_UNIVERMAG
from tests.test_trusted import _h, _link, _register


class FakeResp:
    def __init__(self, status, data):
        self.status_code = status
        self._data = data

    def json(self):
        return self._data


@pytest.fixture()
def linked(client):
    from app.services import trusted

    trusted.reset_attempts()
    user, helper = _register(client, "USER", "Динара"), _register(client, "CAREGIVER", "Марат")
    _link(client, user, helper)
    return user, helper


def _events(client, helper):
    return client.get("/caregiver/events", headers=_h(helper)).json()["events"]


def test_route_start_and_arrival_notify_once(client, linked, university_poi_id):
    user, helper = linked
    route = client.post(
        "/routes/calculate",
        headers=_h(user),
        json={"start": STOP_UNIVERMAG, "destination": {"poi_id": university_poi_id}},
    ).json()
    rid = route["route_id"]
    client.post(f"/routes/{rid}/events", headers=_h(user), json={"event_type": "route_started"})
    client.post(f"/routes/{rid}/events", headers=_h(user), json={"event_type": "route_started"})
    ev = _events(client, helper)
    started = [e for e in ev if e["event_type"] == "route_started"]
    assert len(started) == 1
    assert started[0]["title"].endswith(": маршрут начат")
    assert "Пункт назначения:" in started[0]["body"] and "Ориентировочное время" in started[0]["body"]
    card = client.get("/caregiver/users", headers=_h(helper)).json()[0]
    assert card["active_route"]["id"] == rid and card["active_route"]["eta_is_estimate"] is True
    # Position on the route -> passed/remaining split and ETA.
    client.post(
        "/users/me/location",
        headers=_h(user),
        json={**STOP_UNIVERMAG, "accuracy_m": 5, "nav_status": "navigating", "route_id": rid},
    )
    ar = client.get(f"/caregiver/users/{user['_id']}/active-route", headers=_h(helper)).json()
    assert ar["active"] and ar["remaining_m"] > 100 and ar["passed"]["type"] == "LineString"
    # Arrival via event and /finish: one "arrived" event only.
    client.post(f"/routes/{rid}/events", headers=_h(user), json={"event_type": "arrived"})
    client.post(f"/routes/{rid}/finish", headers=_h(user), json={"status": "completed"})
    assert len([e for e in _events(client, helper) if e["event_type"] == "arrived"]) == 1
    assert client.get(f"/caregiver/users/{user['_id']}/active-route", headers=_h(helper)).json() == {"active": False}


def test_route_notifications_respect_user_switch(client, linked, university_poi_id):
    user, helper = linked
    client.patch("/users/me", headers=_h(user), json={"route_notifications": False})
    rid = client.post(
        "/routes/calculate",
        headers=_h(user),
        json={"start": STOP_UNIVERMAG, "destination": {"poi_id": university_poi_id}},
    ).json()["route_id"]
    client.post(f"/routes/{rid}/events", headers=_h(user), json={"event_type": "route_started"})
    assert not [e for e in _events(client, helper) if e["event_type"] == "route_started"]


def test_push_ticket_accepted_is_not_called_delivered(client, linked, monkeypatch):
    user, helper = linked
    token = "ExponentPushToken[helper-device-0001]"
    assert (
        client.post(
            "/users/me/push-tokens", headers=_h(helper), json={"token": token, "platform": "android"}
        ).status_code
        == 201
    )
    sent = []

    def fake_post(url, json=None, headers=None, timeout=None):
        sent.append(json)
        return FakeResp(200, {"data": [{"status": "ok", "id": "ticket-1"} for _ in json]})

    monkeypatch.setattr(push.httpx, "post", fake_post)
    r = client.post("/sos", headers=_h(user), json={**STOP_UNIVERMAG, "accuracy_m": 7, "battery_level": 0.5}).json()
    assert r["accepted"] is True and r["push_accepted"] == 1 and r["delivered_online"] == 0
    assert "подтверждения прочтения пока нет" in r["delivery_text"]
    msg = sent[0][0]
    assert msg["to"] == token and msg["channelId"] == "sos" and msg["title"].startswith("SOS:")
    ev = [e for e in _events(client, helper) if e["event_type"] == "sos"][0]
    assert ev["delivery"]["push"]["accepted"] == 1 and ev["delivery"]["push"]["tickets"][0]["status"] == "accepted"
    client.patch(f"/sos/{r['id']}", headers=_h(user), json={"status": "resolved"})


def test_dead_push_token_is_deactivated(client, linked, monkeypatch):
    user, helper = linked
    token = "ExponentPushToken[helper-device-dead]"
    client.post("/users/me/push-tokens", headers=_h(helper), json={"token": token, "platform": "ios"})
    monkeypatch.setattr(
        push.httpx,
        "post",
        lambda *a, **k: FakeResp(
            200,
            {"data": [{"status": "error", "message": "not registered", "details": {"error": "DeviceNotRegistered"}}]},
        ),
    )
    r = client.post("/sos", headers=_h(user), json={"lat": None, "lon": None}).json()
    assert r["push_accepted"] == 0 and r["lat"] is None
    with SessionLocal() as db:
        row = db.query(PushToken).filter_by(token=token).one()
        assert row.active is False and "DeviceNotRegistered" in row.last_error
    client.patch(f"/sos/{r['id']}", headers=_h(user), json={"status": "resolved"})


def test_offline_sos_is_idempotent_and_keeps_fix_time(client, linked):
    user, helper = linked
    body = {
        **STOP_UNIVERMAG,
        "accuracy_m": 9,
        "fix_at": "2026-10-17T09:00:00+05:00",
        "queued_at": "2026-10-17T09:00:05+05:00",
        "client_ref": "sos-offline-42",
    }
    a = client.post("/sos", headers=_h(user), json=body).json()
    b = client.post("/sos", headers=_h(user), json=body).json()
    assert a["id"] == b["id"]
    assert datetime.fromisoformat(a["fix_at"]) == datetime(2026, 10, 17, 4, 0, tzinfo=UTC) and a["queued_at"]
    ev = [e for e in _events(client, helper) if e["event_type"] == "sos"]
    assert len([e for e in ev if e["payload"]["sos_id"] == a["id"]]) == 1
    assert "с задержкой" in ev[0]["body"] and "измерены в 09:00" in ev[0]["body"]
    # The helper acknowledges -> the user sees who took it.
    client.patch(f"/sos/{a['id']}", headers=_h(helper), json={"status": "acknowledged"})
    mine = client.get(f"/sos/{a['id']}", headers=_h(user)).json()
    assert mine["status"] == "acknowledged" and mine["acknowledged_by_name"] == "Марат"
    client.patch(f"/sos/{a['id']}", headers=_h(user), json={"status": "resolved"})


def test_sos_without_helper_says_so(client):
    lonely = _register(client, "USER", "Одиночка")
    r = client.post("/sos", headers=_h(lonely), json=STOP_UNIVERMAG).json()
    assert r["caregivers_linked"] == 0 and "не подключён" in r["delivery_text"]


def test_stale_position_during_navigation_is_reported_once(client, linked):
    user, helper = linked
    client.post(
        "/users/me/location", headers=_h(user), json={**STOP_UNIVERMAG, "accuracy_m": 5, "nav_status": "navigating"}
    )
    with SessionLocal() as db:
        u = db.get(User, user["_id"])
        u.last_location_at = datetime.now(UTC) - timedelta(minutes=9)
        db.commit()
        assert check_stale_locations(db) >= 1
        db.commit()
        assert check_stale_locations(db) == 0  # once per episode
        db.commit()
        n = db.query(Notification).filter_by(subject_user_id=user["_id"], event_type="location_stale").one()
        assert "не обязательно означает проблему" in n.body and n.recipient_id == helper["_id"]
    # mark read
    assert client.get("/caregiver/events?unread_only=true", headers=_h(helper)).json()["has_unread"]
    client.post("/caregiver/events/read", headers=_h(helper))
    assert not client.get("/caregiver/events", headers=_h(helper)).json()["has_unread"]
    client.post("/users/me/location", headers=_h(user), json={**STOP_UNIVERMAG, "accuracy_m": 5, "nav_status": "idle"})


def test_push_receipts_upgrade_accepted_to_delivered(client, linked, monkeypatch):
    from app.services.events import check_push_receipts

    user, helper = linked
    client.post(
        "/users/me/push-tokens",
        headers=_h(helper),
        json={"token": "ExponentPushToken[helper-receipt-01]", "platform": "android"},
    )
    monkeypatch.setattr(
        push.httpx,
        "post",
        lambda url, json=None, **k: FakeResp(200, {"data": [{"status": "ok", "id": "tkt-receipt-1"}]}),
    )
    sos = client.post("/sos", headers=_h(user), json={**STOP_UNIVERMAG, "accuracy_m": 5}).json()
    monkeypatch.setattr(
        push.httpx, "post", lambda url, json=None, **k: FakeResp(200, {"data": {"tkt-receipt-1": {"status": "ok"}}})
    )
    with SessionLocal() as db:
        assert check_push_receipts(db, now=datetime.now(UTC) + timedelta(seconds=30)) == 1
        db.commit()
    ev = [e for e in _events(client, helper) if e["event_type"] == "sos" and e["payload"]["sos_id"] == sos["id"]][0]
    assert ev["delivery"]["push"]["tickets"][0]["status"] == "delivered"
    client.patch(f"/sos/{sos['id']}", headers=_h(user), json={"status": "resolved"})
