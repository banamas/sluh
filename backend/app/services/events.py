"""Helper-facing events: texts and triggers (route started / arrived / cancelled, SOS, stale GPS).

Texts avoid gendered verb forms ("Айгерим: маршрут начат"), give exact facts only and never
claim more than the data says (ETA is "ориентировочно", stale positions are labelled as such).
"""

from __future__ import annotations

import math
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from geoalchemy2.shape import to_shape
from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from app.core.config import get_settings
from app.models import Notification, Route, User
from app.services.notifier import record_event


def local_time(dt: datetime | None) -> str:
    if dt is None:
        return "—"
    try:
        tz = ZoneInfo(get_settings().display_timezone)
    except Exception:  # tzdata missing
        tz = UTC
    return dt.astimezone(tz).strftime("%H:%M")


def minutes_text(seconds: float | None) -> str:
    if seconds is None:
        return "—"
    return f"{max(1, math.ceil(seconds / 60))} мин"


def ago_text(seconds: float) -> str:
    if seconds < 60:
        return "меньше минуты назад"
    m = int(seconds // 60)
    if m < 60:
        return f"{m} мин назад"
    return f"{m // 60} ч {m % 60} мин назад"


def display_name(u: User) -> str:
    return (u.full_name or "").split("(")[0].strip() or u.email.split("@")[0]


def route_payload(r: Route) -> dict[str, Any]:
    d = to_shape(r.dest_geom)
    return {
        "route_id": r.id,
        "destination": r.destination_name,
        "destination_lat": d.y,
        "destination_lon": d.x,
        "distance_m": round(r.distance_m or 0),
        "duration_s": round(r.estimated_duration_s or 0),
        "started_at": r.started_at.isoformat() if r.started_at else None,
        "is_demo": r.is_demo,
    }


def route_started(db: Session, user: User, r: Route) -> dict[str, Any]:
    name = display_name(user)
    body = (
        f"Пункт назначения: {r.destination_name or 'точка на карте'}. "
        f"Расстояние: {round(r.distance_m or 0)} м. "
        f"Ориентировочное время: {minutes_text(r.estimated_duration_s)}. "
        f"Маршрут начат в {local_time(r.started_at)}."
    )
    return record_event(
        db,
        user,
        event_type="route_started",
        kind="route",
        title=f"{'[DEMO] ' if r.is_demo else ''}{name}: маршрут начат",
        body=body,
        payload=route_payload(r),
        is_demo=r.is_demo,
    )


def route_finished(db: Session, user: User, r: Route, status: str) -> dict[str, Any]:
    name = display_name(user)
    took = (r.finished_at - r.started_at).total_seconds() if r.finished_at and r.started_at else None
    if status == "completed":
        title, et = f"{name}: прибытие", "arrived"
        body = f"Пункт назначения: {r.destination_name or 'точка на карте'}. Время в пути: {minutes_text(took)}."
    else:
        title, et = f"{name}: маршрут остановлен", "route_cancelled"
        body = f"Маршрут до «{r.destination_name or 'точки на карте'}» завершён без прибытия в {local_time(r.finished_at)}."
    return record_event(
        db,
        user,
        event_type=et,
        kind="route",
        title=("[DEMO] " if r.is_demo else "") + title,
        body=body,
        payload={**route_payload(r), "status": status, "actual_duration_s": round(took) if took else None},
        is_demo=r.is_demo,
    )


def check_push_receipts(db: Session, now: datetime | None = None) -> int:
    """Second stage of push delivery: ask Expo whether FCM/APNs took the messages that were
    "accepted" in the last hour and record "delivered" / "error" per ticket."""
    from app.services.push import check_receipts

    now = now or datetime.now(UTC)
    rows = db.scalars(
        select(Notification).where(
            Notification.created_at >= now - timedelta(hours=1), Notification.created_at <= now - timedelta(seconds=15)
        )
    ).all()
    pending: dict[str, tuple[Notification, dict]] = {}
    for n in rows:
        for t in (n.delivery or {}).get("push", {}).get("tickets", []):
            if t.get("status") == "accepted" and t.get("ticket_id"):
                pending[t["ticket_id"]] = (n, t)
    if not pending:
        return 0
    receipts = check_receipts(list(pending))
    updated = 0
    for tid, rec in receipts.items():
        n, t = pending[tid]
        t["status"] = rec["status"]
        if rec.get("error"):
            t["error"] = rec["error"]
        flag_modified(n, "delivery")  # in-place JSONB change must be flagged explicitly
        updated += 1
    return updated


def check_stale_locations(db: Session, now: datetime | None = None) -> int:
    """During active navigation, tell helpers once per episode that positions stopped arriving.

    Neutral wording on purpose: a gap usually means no signal or a sleeping phone, not danger."""
    now = now or datetime.now(UTC)
    limit = timedelta(minutes=get_settings().stale_location_minutes)
    users = db.scalars(
        select(User).where(
            User.nav_status.in_(("navigating", "last_meters")),
            User.last_location_at.is_not(None),
            User.last_location_at < now - limit,
            User.location_sharing.is_(True),
        )
    ).all()
    sent = 0
    for u in users:
        already = db.scalar(
            select(Notification.id)
            .where(
                Notification.subject_user_id == u.id,
                Notification.event_type == "location_stale",
                Notification.created_at >= u.last_location_at,
            )
            .limit(1)
        )
        if already:
            continue
        age = (now - u.last_location_at).total_seconds()
        bg = " Приложение было свёрнуто." if u.client_state == "background" else ""
        res = record_event(
            db,
            u,
            event_type="location_stale",
            kind="status",
            title=f"{display_name(u)}: нет новых данных о местоположении",
            body=(
                f"Последнее обновление в {local_time(u.last_location_at)} ({ago_text(age)}).{bg} "
                "Возможно, нет связи или телефон ограничил работу в фоне — это не обязательно означает проблему."
            ),
            payload={"last_location_at": u.last_location_at.isoformat(), "age_s": round(age)},
        )
        sent += len(res["events"])
    return sent
