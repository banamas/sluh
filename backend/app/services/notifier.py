"""Real-time notifications for trusted contacts (helpers) and admins.

What reaches a helper is decided by the assisted user, per helper and globally:

* ``location`` — live position (User.location_sharing and Caregiver.can_view_location);
* ``route``    — route started / arrived / finished (User.route_notifications, Caregiver.notify_routes
  and Caregiver.can_view_routes);
* ``sos``      — SOS alerts (Caregiver.notify_sos; on by default for every confirmed helper);
* ``status``   — technical status changes (stale position) of users the helper may locate;
* ``any``      — link-level notices (sharing paused, link removed) for every confirmed helper.

Channels: WebSocket (open helper cabinet), Expo push (helper's phone) and Telegram (optional).
Every event is also stored in ``notifications`` so the cabinet shows it even if no channel
delivered. Each delivery report says exactly which channel confirmed what.
User data is never broadcast on the admin channel.
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections import defaultdict
from typing import Any

import anyio
import httpx
from fastapi import WebSocket
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models import Caregiver, Notification, User
from app.services import push

log = logging.getLogger(__name__)

KINDS = ("location", "route", "sos", "status", "any")


class Hub:
    def __init__(self) -> None:
        self._subs: dict[str, set[WebSocket]] = defaultdict(set)
        self._lock = asyncio.Lock()

    async def subscribe(self, channel: str, ws: WebSocket) -> None:
        async with self._lock:
            self._subs[channel].add(ws)

    async def unsubscribe(self, ws: WebSocket) -> None:
        async with self._lock:
            for subs in self._subs.values():
                subs.discard(ws)

    def listeners(self, channel: str) -> int:
        return len(self._subs.get(channel, ()))

    async def publish(self, channel: str, message: dict[str, Any]) -> int:
        data = json.dumps(message, ensure_ascii=False, default=str)
        delivered = 0
        for ws in list(self._subs.get(channel, ())):
            try:
                await ws.send_text(data)
                delivered += 1
            except Exception:  # client went away
                await self.unsubscribe(ws)
        return delivered


hub = Hub()


def caregiver_channel(caregiver_id: int) -> str:
    return f"caregiver:{caregiver_id}"


ADMIN_CHANNEL = "admin"


def links_of(db: Session, user: User, kind: str) -> list[tuple[User, Caregiver]]:
    """Helpers allowed to receive ``kind`` about ``user`` (consent is checked here, server-side)."""
    rows = db.execute(
        select(User, Caregiver).join(Caregiver, Caregiver.caregiver_id == User.id).where(Caregiver.user_id == user.id)
    ).all()
    out = []
    for cg, link in rows:
        if not cg.is_active:
            continue
        if kind == "location" and not (user.location_sharing and link.can_view_location):
            continue
        if kind == "route" and not (user.route_notifications and link.notify_routes and link.can_view_routes):
            continue
        if kind == "sos" and not link.notify_sos:
            continue
        if kind == "status" and not (user.location_sharing and link.can_view_location):
            continue
        out.append((cg, link))
    return out


def caregivers_of(db: Session, user_id: int) -> list[User]:
    """All confirmed helpers of a user (no permission filter) — for access checks only."""
    return list(
        db.scalars(select(User).join(Caregiver, Caregiver.caregiver_id == User.id).where(Caregiver.user_id == user_id))
    )


def publish_sync(channel: str, message: dict[str, Any]) -> int:
    """Publish from sync endpoint code (runs in a worker thread)."""
    try:
        return anyio.from_thread.run(hub.publish, channel, message)
    except RuntimeError:  # not inside an anyio worker thread (e.g. scripts, background monitor)
        return 0


def notification_dict(n: Notification) -> dict[str, Any]:
    return {
        "id": n.id,
        "event_type": n.event_type,
        "user_id": n.subject_user_id,
        "title": n.title,
        "body": n.body,
        "payload": n.payload,
        "delivery": n.delivery,
        "is_demo": n.is_demo,
        "created_at": n.created_at.isoformat() if n.created_at else None,
        "read_at": n.read_at.isoformat() if n.read_at else None,
    }


def notify_caregivers(
    db: Session,
    user: User,
    message: dict[str, Any],
    telegram_text: str | None = None,
    location: tuple[float, float] | None = None,
    kind: str = "location",
) -> dict[str, Any]:
    """Live-only message (not stored): position updates and SOS status changes."""
    result: dict[str, Any] = {"websocket": 0, "telegram": [], "caregivers": []}
    for cg, _ in links_of(db, user, kind):
        result["caregivers"].append(cg.id)
        result["websocket"] += publish_sync(caregiver_channel(cg.id), message)
        if telegram_text and cg.telegram_chat_id:
            ok = send_telegram(cg.telegram_chat_id, telegram_text, location)
            result["telegram"].append({"caregiver_id": cg.id, "delivered": ok})
    return result


def record_event(
    db: Session,
    user: User,
    *,
    event_type: str,
    kind: str,
    title: str,
    body: str,
    payload: dict[str, Any] | None = None,
    live_message: dict[str, Any] | None = None,
    critical: bool = False,
    telegram_text: str | None = None,
    location: tuple[float, float] | None = None,
    is_demo: bool = False,
) -> dict[str, Any]:
    """Store an event for each permitted helper and push it through every available channel."""
    summary: dict[str, Any] = {
        "caregivers": [],
        "websocket": 0,
        "push_devices": 0,
        "push_accepted": 0,
        "push_errors": [],
        "telegram": [],
        "events": [],
    }
    for cg, _ in links_of(db, user, kind):
        n = Notification(
            recipient_id=cg.id,
            subject_user_id=user.id,
            event_type=event_type,
            title=title,
            body=body,
            payload=payload or {},
            is_demo=is_demo,
        )
        db.add(n)
        db.flush()
        ws = 0
        if live_message is not None:
            ws += publish_sync(caregiver_channel(cg.id), live_message)
        ws_event = publish_sync(caregiver_channel(cg.id), {"type": "event", "event": notification_dict(n)})
        ws = max(ws, ws_event)
        p = push.send_to_user(
            db,
            cg.id,
            title,
            body,
            {"event_id": n.id, "event_type": event_type, "user_id": user.id},
            critical=critical,
        )
        tg = None
        if telegram_text and cg.telegram_chat_id:
            tg = send_telegram(cg.telegram_chat_id, telegram_text, location)
            summary["telegram"].append({"caregiver_id": cg.id, "delivered": tg})
        n.delivery = {
            "websocket_live": ws,
            "push": {
                "devices": p["devices"],
                "accepted": p["accepted"],
                "tickets": p["tickets"],
                "errors": p["errors"],
            },
            "telegram": tg,
        }
        summary["caregivers"].append(cg.id)
        summary["websocket"] += ws
        summary["push_devices"] += p["devices"]
        summary["push_accepted"] += p["accepted"]
        summary["push_errors"].extend(p["errors"])
        summary["events"].append(n.id)
    return summary


def send_telegram(chat_id: str, text: str, location: tuple[float, float] | None = None) -> bool:
    token = get_settings().telegram_bot_token
    if not token:
        return False
    base = f"https://api.telegram.org/bot{token}"
    try:
        r = httpx.post(f"{base}/sendMessage", json={"chat_id": chat_id, "text": text}, timeout=8)
        if location and r.status_code == 200:
            httpx.post(
                f"{base}/sendLocation",
                json={"chat_id": chat_id, "latitude": location[1], "longitude": location[0]},
                timeout=8,
            )
        return r.status_code == 200
    except httpx.HTTPError as exc:
        log.warning("telegram delivery failed: %s", exc)
        return False
