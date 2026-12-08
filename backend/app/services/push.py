"""Push notifications through the Expo Push Service (FCM on Android, APNs on iOS).

Statuses are reported honestly:
* ``accepted`` — Expo accepted the message (a ticket id was issued). It is NOT yet on the phone.
* ``delivered`` — a later receipt from Expo says FCM/APNs took it (see ``check_receipts``).
* ``error`` — rejected (bad token, missing FCM/APNs credentials in the Expo project, network...).

Credentials: no server key is needed for Expo push itself; the *Expo project* must have FCM (Android,
google-services.json + FCM V1 key) and APNs (iOS) credentials configured via EAS. EXPO_ACCESS_TOKEN is
only required when "enhanced push security" is enabled for the project.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models import PushToken

log = logging.getLogger(__name__)


def _headers() -> dict[str, str]:
    h = {"Accept": "application/json", "Content-Type": "application/json"}
    token = get_settings().expo_access_token
    if token:
        h["Authorization"] = f"Bearer {token}"
    return h


def is_expo_token(token: str) -> bool:
    return token.startswith(("ExponentPushToken[", "ExpoPushToken[")) and token.endswith("]")


def tokens_for(db: Session, user_id: int) -> list[PushToken]:
    return list(db.scalars(select(PushToken).where(PushToken.user_id == user_id, PushToken.active.is_(True))))


def send_to_user(
    db: Session,
    user_id: int,
    title: str,
    body: str,
    data: dict[str, Any] | None = None,
    *,
    critical: bool = False,
) -> dict[str, Any]:
    """Send one notification to every active device of a user. Never raises."""
    s = get_settings()
    rows = tokens_for(db, user_id)
    result: dict[str, Any] = {"devices": len(rows), "accepted": 0, "errors": [], "tickets": []}
    if not s.push_enabled:
        result["skipped"] = "push_disabled"
        return result
    if not rows:
        return result
    messages = [
        {
            "to": r.token,
            "title": title,
            "body": body,
            "data": data or {},
            "sound": "default",
            "priority": "high",
            # Android channel created by the app; SOS uses a separate high-importance channel.
            "channelId": "sos" if critical else "events",
            **({"interruptionLevel": "time-sensitive"} if critical else {}),
        }
        for r in rows
    ]
    try:
        resp = httpx.post(s.expo_push_url, json=messages, headers=_headers(), timeout=8)
        payload = resp.json()
    except (httpx.HTTPError, ValueError) as exc:
        log.warning("push send failed: %s", exc)
        result["errors"].append({"error": "network", "message": str(exc)[:200]})
        return result
    if resp.status_code != 200:
        result["errors"].append({"error": f"http_{resp.status_code}", "message": str(payload)[:300]})
        return result
    for row, ticket in zip(rows, payload.get("data", []), strict=False):
        if ticket.get("status") == "ok":
            result["accepted"] += 1
            result["tickets"].append({"token_id": row.id, "ticket_id": ticket.get("id"), "status": "accepted"})
            row.last_error = None
        else:
            err = (ticket.get("details") or {}).get("error") or "error"
            result["errors"].append({"token_id": row.id, "error": err, "message": ticket.get("message")})
            row.last_error = f"{datetime.now(UTC).isoformat()} {err}: {ticket.get('message')}"[:500]
            if err == "DeviceNotRegistered":
                row.active = False
    return result


def check_receipts(ticket_ids: list[str]) -> dict[str, dict[str, Any]]:
    """Ask Expo whether FCM/APNs took the messages. Returns {ticket_id: {status, error?}}."""
    if not ticket_ids:
        return {}
    try:
        resp = httpx.post(get_settings().expo_receipts_url, json={"ids": ticket_ids}, headers=_headers(), timeout=8)
        data = resp.json().get("data", {})
    except (httpx.HTTPError, ValueError) as exc:
        log.warning("push receipts failed: %s", exc)
        return {}
    out = {}
    for tid, rec in data.items():
        if rec.get("status") == "ok":
            out[tid] = {"status": "delivered"}
        else:
            out[tid] = {
                "status": "error",
                "error": (rec.get("details") or {}).get("error"),
                "message": rec.get("message"),
            }
    return out
