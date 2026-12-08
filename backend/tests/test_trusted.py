"""Trusted contact (helper) linking, permissions and privacy."""

import json
import uuid
from datetime import UTC, datetime

import pytest

from app.services import trusted
from tests.conftest import STOP_UNIVERMAG


def _register(client, role: str, name: str) -> dict:
    email = f"{name.lower()}-{uuid.uuid4().hex[:8]}@test.sluh.kz"
    r = client.post(
        "/auth/register",
        json={"email": email, "password": "Password123!", "full_name": name, "role": role, "phone": "+77001112233"},
    )
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}", "_id": r.json()["user"]["id"]}


def _h(h):
    return {"Authorization": h["Authorization"]}


@pytest.fixture()
def pair(client):
    trusted.reset_attempts()
    return _register(client, "USER", "Гульнара"), _register(client, "CAREGIVER", "Асхат")


def _link(client, user, helper, **perms):
    inv = client.post("/trusted/invites", headers=_h(user), json={"relation": "сестра"}).json()
    assert client.post("/trusted/accept", headers=_h(helper), json={"code": inv["code"]}).status_code == 200
    r = client.post(f"/trusted/invites/{inv['id']}/confirm", headers=_h(user), json=perms)
    assert r.status_code == 200, r.text
    return r.json()


def test_invite_flow_requires_both_sides(client, pair):
    user, helper = pair
    inv = client.post("/trusted/invites", headers=_h(user), json={"relation": "сестра"})
    assert inv.status_code == 201
    inv = inv.json()
    assert len(inv["code"]) == 9 and inv["code"][4] == "-"
    assert inv["link"].startswith("sluh://invite/") and "код" in inv["share_text"]
    # Nothing is visible before both steps.
    assert client.get("/caregiver/users", headers=_h(helper)).json() == []
    # The user cannot confirm before the helper entered the code.
    assert client.post(f"/trusted/invites/{inv['id']}/confirm", headers=_h(user), json={}).status_code == 409
    acc = client.post("/trusted/accept", headers=_h(helper), json={"code": inv["code"].lower()})
    assert acc.status_code == 200 and acc.json()["status"] == "awaiting_confirmation"
    assert client.get("/caregiver/users", headers=_h(helper)).json() == []  # still not linked
    pending = client.get("/trusted/invites", headers=_h(user)).json()
    assert pending[0]["status"] == "awaiting_confirmation" and pending[0]["helper"]["name"] == "Асхат"
    link = client.post(
        f"/trusted/invites/{inv['id']}/confirm",
        headers=_h(user),
        json={"can_view_location": True, "notify_routes": True},
    )
    assert link.status_code == 200
    assert "сигналы SOS с координатами" in link.json()["shared_now"]
    cards = client.get("/caregiver/users", headers=_h(helper)).json()
    assert [c["user_id"] for c in cards] == [user["_id"]]
    # A used code cannot link a second helper.
    other = _register(client, "CAREGIVER", "Другой")
    assert client.post("/trusted/accept", headers=_h(other), json={"code": inv["code"]}).status_code == 409


def test_wrong_codes_are_rate_limited(client, pair):
    _, helper = pair
    for _ in range(trusted.MAX_FAILED_ATTEMPTS):
        assert client.post("/trusted/accept", headers=_h(helper), json={"code": "ZZZZ-ZZZZ"}).status_code == 404
    assert client.post("/trusted/accept", headers=_h(helper), json={"code": "ZZZZ-ZZZZ"}).status_code == 429


def test_only_helpers_accept_and_only_users_invite(client, pair):
    user, helper = pair
    assert client.post("/trusted/invites", headers=_h(helper), json={}).status_code == 403
    inv = client.post("/trusted/invites", headers=_h(user), json={}).json()
    assert client.post("/trusted/accept", headers=_h(user), json={"code": inv["code"]}).status_code == 403


def test_legacy_email_linking_is_disabled(client, user_h):
    r = client.post("/users/me/caregivers", headers=user_h, json={"user_email": "caregiver@demo.sluh.kz"})
    assert r.status_code == 410 and "код приглашения" in r.json()["error"]["message"]


def test_permissions_are_enforced_server_side(client, pair):
    user, helper = pair
    link = _link(client, user, helper, can_view_location=False, can_view_routes=False, notify_routes=False)
    client.post(
        "/users/me/location", headers=_h(user), json={**STOP_UNIVERMAG, "accuracy_m": 5, "nav_status": "navigating"}
    )
    card = client.get("/caregiver/users", headers=_h(helper)).json()[0]
    assert card["location"] is None and card["battery_level"] is None and card["last_route"] is None
    assert card["permissions"]["sos"] is True
    assert client.get(f"/caregiver/users/{user['_id']}/history", headers=_h(helper)).status_code == 403
    assert client.get(f"/caregiver/users/{user['_id']}/active-route", headers=_h(helper)).status_code == 403
    # The user turns location on for this helper.
    client.patch(f"/trusted/contacts/{link['id']}", headers=_h(user), json={"can_view_location": True})
    client.post("/users/me/location", headers=_h(user), json={**STOP_UNIVERMAG, "accuracy_m": 5, "nav_status": "idle"})
    card = client.get("/caregiver/users", headers=_h(helper)).json()[0]
    assert card["location"]["lat"] == STOP_UNIVERMAG["lat"]
    assert card["freshness"]["state"] == "live" and card["freshness"]["text"].startswith("Последнее обновление")


def test_global_pause_hides_position_and_stops_storing(client, pair):
    user, helper = pair
    _link(client, user, helper)
    client.post("/users/me/location", headers=_h(user), json={**STOP_UNIVERMAG, "accuracy_m": 5})
    assert (
        client.patch("/users/me", headers=_h(user), json={"location_sharing": False}).json()["location_sharing"]
        is False
    )
    r = client.post("/users/me/location", headers=_h(user), json={"lat": 53.284, "lon": 69.372, "accuracy_m": 5})
    assert r.json()["shared"] is False
    card = client.get("/caregiver/users", headers=_h(helper)).json()[0]
    assert card["location"] is None and card["sharing_paused"] is True
    assert card["freshness"]["state"] == "paused"
    contacts = client.get("/trusted/contacts", headers=_h(user)).json()
    assert contacts["location_sharing"] is False
    assert all("местоположение" not in s for s in contacts["contacts"][0]["shared_now"])


def test_both_sides_can_remove_the_link(client, pair):
    user, helper = pair
    link = _link(client, user, helper)
    assert client.delete(f"/caregiver/links/{user['_id']}", headers=_h(helper)).status_code == 204
    assert client.get("/caregiver/users", headers=_h(helper)).json() == []
    link = _link(client, user, helper)
    assert client.delete(f"/trusted/contacts/{link['id']}", headers=_h(user)).status_code == 204
    assert client.get(f"/caregiver/location?user_id={user['_id']}", headers=_h(helper)).status_code == 403


def test_admin_has_no_implicit_access_to_positions(client, admin_h, user_h):
    me = client.get("/users/me", headers=user_h).json()
    assert client.get("/caregiver/users", headers=admin_h).json() == []
    assert client.get(f"/caregiver/location?user_id={me['id']}", headers=admin_h).status_code == 403


def test_stale_fix_is_not_shown_as_current(client, pair):
    user, helper = pair
    _link(client, user, helper)
    client.post(
        "/users/me/location",
        headers=_h(user),
        json={**STOP_UNIVERMAG, "accuracy_m": 5, "fix_at": "2026-01-01T10:00:00+05:00"},
    )
    card = client.get("/caregiver/users", headers=_h(helper)).json()[0]
    assert datetime.fromisoformat(card["location"]["updated_at"]) == datetime(2026, 1, 1, 5, 0, tzinfo=UTC)
    assert card["freshness"]["state"] == "stale"
    # An even older fix uploaded later does not overwrite the newer one.
    r = client.post(
        "/users/me/location", headers=_h(user), json={"lat": 53.28, "lon": 69.37, "fix_at": "2025-12-31T10:00:00+05:00"}
    )
    assert r.json()["reason"] == "older_than_stored"


def test_websocket_auth_by_first_message(client, pair):
    user, helper = pair
    _link(client, user, helper)
    token = helper["Authorization"].split()[1]
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"type": "auth", "token": token}))
        assert ws.receive_json()["type"] == "hello"
        client.post("/users/me/location", headers=_h(user), json={**STOP_UNIVERMAG, "accuracy_m": 5})
        msg = ws.receive_json()
        assert msg["type"] == "location" and msg["user_id"] == user["_id"]


def test_login_attempts_are_limited(client):
    from app.api.auth import MAX_FAILURES, reset_login_limits

    reset_login_limits()
    for _ in range(MAX_FAILURES):
        assert client.post("/auth/login", json={"email": "nobody@test.sluh.kz", "password": "wrong"}).status_code == 401
    r = client.post("/auth/login", json={"email": "nobody@test.sluh.kz", "password": "wrong"})
    assert r.status_code == 429 and "15 минут" in r.json()["error"]["message"]
    reset_login_limits()
