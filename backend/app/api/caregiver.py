"""Helper (trusted contact) cabinet API.

A helper sees only users who confirmed them, and only what each user allowed (location, routes).
Admins have no implicit access to people's positions: an admin account is treated like any other
helper and needs a confirmed link too.
"""

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, Query
from geoalchemy2.shape import to_shape
from shapely.geometry import LineString, Point
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.api.routes import route_summary
from app.api.sos import sos_dict
from app.core.config import get_settings
from app.core.deps import require_roles
from app.core.errors import AppError
from app.db.session import get_db
from app.models import Caregiver, LocationPoint, Notification, Route, RoutePoint, SosEvent, User
from app.services.events import ago_text
from app.services.geo import LocalProjection
from app.services.notifier import notification_dict

router = APIRouter(prefix="/caregiver", tags=["caregiver"])
CaregiverUser = require_roles("CAREGIVER", "ADMIN")

LIVE_S = 30
RECENT_S = 120


def _links(db: Session, caregiver: User) -> list[tuple[User, Caregiver]]:
    return list(
        db.execute(
            select(User, Caregiver)
            .join(Caregiver, Caregiver.user_id == User.id)
            .where(Caregiver.caregiver_id == caregiver.id)
            .order_by(User.id)
        ).all()
    )


def _check(db: Session, caregiver: User, user_id: int) -> tuple[User, Caregiver]:
    for u, link in _links(db, caregiver):
        if u.id == user_id:
            return u, link
    raise AppError(403, "not_linked", "Этот пользователь не подключал вас как доверенный контакт.")


def freshness(at: datetime | None, now: datetime | None = None) -> dict:
    if at is None:
        return {"state": "none", "age_s": None, "text": "Местоположение ещё не передавалось"}
    age = max(0.0, ((now or datetime.now(UTC)) - at).total_seconds())
    state = "live" if age <= LIVE_S else "recent" if age <= RECENT_S else "stale"
    return {"state": state, "age_s": round(age), "text": f"Последнее обновление {ago_text(age)}"}


def route_progress(r: Route, lon: float | None, lat: float | None) -> dict:
    """Split the planned line at the user's projected position (passed / remaining) and estimate
    the arrival time from the remaining distance. Labelled as an estimate on the client."""
    if r.geometry is None:
        return {}
    coords = list(to_shape(r.geometry).coords)
    out: dict = {"geometry": {"type": "LineString", "coordinates": [list(c) for c in coords]}}
    if lon is None or lat is None or len(coords) < 2:
        return out
    proj = LocalProjection(*coords[0])
    line = LineString([proj.to_xy(*c) for c in coords])
    pt = Point(proj.to_xy(lon, lat))
    along = line.project(pt)
    offset = line.distance(pt)
    passed, remaining = [coords[0]], []
    acc = 0.0
    for a, b in zip(coords, coords[1:], strict=False):
        seg = Point(proj.to_xy(*a)).distance(Point(proj.to_xy(*b)))
        if acc + seg <= along:
            passed.append(b)
        else:
            t = (along - acc) / seg if seg else 0
            cut = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
            if not remaining:
                passed.append(cut)
                remaining = [cut, b]
            else:
                remaining.append(b)
        acc += seg
    if not remaining:
        remaining = [coords[-1]]
    rem_m = max(0.0, line.length - along)
    speed = (r.distance_m / r.estimated_duration_s) if r.estimated_duration_s else 1.1
    out.update(
        {
            "passed": {"type": "LineString", "coordinates": [list(c) for c in passed]},
            "remaining": {"type": "LineString", "coordinates": [list(c) for c in remaining]},
            "remaining_m": round(rem_m),
            "progress": round(min(1.0, along / line.length), 3) if line.length else None,
            "off_route_m": round(offset, 1),
            "eta_s": round(rem_m / speed) if speed else None,
        }
    )
    return out


def status_card(db: Session, u: User, link: Caregiver) -> dict:
    can_loc = link.can_view_location and u.location_sharing
    p = to_shape(u.last_location) if (u.last_location is not None and can_loc) else None
    active_sos = db.scalar(
        select(SosEvent)
        .where(SosEvent.user_id == u.id, SosEvent.status.in_(("active", "acknowledged")))
        .order_by(SosEvent.created_at.desc())
        .limit(1)
    )
    fresh = (
        freshness(u.last_location_at)
        if can_loc
        else {"state": "paused", "age_s": None, "text": "Передача местоположения выключена пользователем"}
    )
    card = {
        "user_id": u.id,
        "link_id": link.id,
        "name": u.full_name or u.email,
        "phone": u.phone,
        "relation": link.relation,
        "nav_status": u.nav_status,
        "client_state": u.client_state if can_loc else None,
        "permissions": {
            "location": link.can_view_location,
            "routes": link.can_view_routes,
            "route_notifications": link.notify_routes and u.route_notifications,
            "sos": link.notify_sos,
        },
        "sharing_paused": not u.location_sharing,
        "freshness": fresh,
        "location": {
            "lat": p.y,
            "lon": p.x,
            "accuracy_m": u.last_accuracy_m,
            "heading": u.last_heading,
            "speed_mps": u.last_speed_mps,
            "source": u.location_source,
            "updated_at": u.last_location_at.isoformat() if u.last_location_at else None,
            "age_s": fresh["age_s"],
            "map_url": get_settings().public_map_url.format(lat=p.y, lon=p.x),
        }
        if p
        else None,
        "battery_level": u.battery_level if can_loc else None,
        "active_route_id": u.active_route_id if link.can_view_routes else None,
        "active_route": None,
        "last_route": None,
        "active_sos": sos_dict(active_sos, u) if active_sos else None,
    }
    if link.can_view_routes:
        last_route = db.scalar(select(Route).where(Route.user_id == u.id).order_by(Route.created_at.desc()).limit(1))
        card["last_route"] = route_summary(last_route) if last_route else None
        active = db.get(Route, u.active_route_id) if u.active_route_id else None
        if active is not None and active.user_id == u.id and active.status in ("planned", "active"):
            prog = route_progress(active, p.x if p else None, p.y if p else None)
            eta_at = None
            if prog.get("eta_s") is not None and u.last_location_at:
                eta_at = (u.last_location_at + timedelta(seconds=prog["eta_s"])).isoformat()
            card["active_route"] = {
                **route_summary(active),
                "remaining_m": prog.get("remaining_m"),
                "progress": prog.get("progress"),
                "eta_at": eta_at,
                "eta_is_estimate": True,
            }
    return card


@router.get("/users")
def users(caregiver: User = Depends(CaregiverUser), db: Session = Depends(get_db)) -> list[dict]:
    return [status_card(db, u, link) for u, link in _links(db, caregiver)]


@router.get("/location")
def location(user_id: int, caregiver: User = Depends(CaregiverUser), db: Session = Depends(get_db)) -> dict:
    u, link = _check(db, caregiver, user_id)
    return status_card(db, u, link)


@router.get("/users/{user_id}/active-route")
def active_route(user_id: int, caregiver: User = Depends(CaregiverUser), db: Session = Depends(get_db)) -> dict:
    u, link = _check(db, caregiver, user_id)
    if not link.can_view_routes:
        raise AppError(403, "routes_not_shared", "Пользователь не делится с вами маршрутами.")
    r = db.get(Route, u.active_route_id) if u.active_route_id else None
    if r is None or r.user_id != u.id or r.status not in ("planned", "active"):
        return {"active": False}
    can_loc = link.can_view_location and u.location_sharing
    p = to_shape(u.last_location) if (u.last_location is not None and can_loc) else None
    track = []
    if can_loc:
        track = [
            list(to_shape(rp.geom).coords[0])
            for rp in db.scalars(
                select(RoutePoint)
                .where(RoutePoint.route_id == r.id, RoutePoint.kind == "track")
                .order_by(RoutePoint.seq)
            )
        ]
    d = to_shape(r.dest_geom)
    return {
        "active": True,
        "route": route_summary(r),
        "destination": {"name": r.destination_name, "lat": d.y, "lon": d.x},
        "track": {"type": "LineString", "coordinates": track} if len(track) > 1 else None,
        **route_progress(r, p.x if p else None, p.y if p else None),
    }


@router.get("/users/{user_id}/routes")
def user_routes(
    user_id: int,
    limit: int = Query(20, le=100),
    caregiver: User = Depends(CaregiverUser),
    db: Session = Depends(get_db),
) -> list[dict]:
    _, link = _check(db, caregiver, user_id)
    if not link.can_view_routes:
        return []
    rows = db.scalars(select(Route).where(Route.user_id == user_id).order_by(Route.created_at.desc()).limit(limit))
    out = []
    for r in rows:
        s = route_summary(r)
        s["geometry"] = (
            {"type": "LineString", "coordinates": [list(c) for c in to_shape(r.geometry).coords]}
            if r.geometry is not None
            else None
        )
        out.append(s)
    return out


@router.get("/users/{user_id}/history")
def location_history(
    user_id: int,
    hours: int = Query(24, ge=1, le=24 * 90),
    caregiver: User = Depends(CaregiverUser),
    db: Session = Depends(get_db),
) -> dict:
    """Movement history within the agreed retention period (LOCATION_HISTORY_DAYS)."""
    u, link = _check(db, caregiver, user_id)
    if not (link.can_view_location and u.location_sharing):
        raise AppError(403, "location_not_shared", "Пользователь не делится с вами местоположением.")
    since = datetime.now(UTC) - timedelta(hours=hours)
    pts = db.scalars(
        select(LocationPoint)
        .where(LocationPoint.user_id == u.id, LocationPoint.recorded_at >= since)
        .order_by(LocationPoint.recorded_at)
    ).all()
    return {
        "retention_days": get_settings().location_history_days,
        "points": [
            {
                "lat": to_shape(p.geom).y,
                "lon": to_shape(p.geom).x,
                "accuracy_m": p.accuracy_m,
                "at": p.recorded_at.isoformat(),
                "nav_status": p.nav_status,
                "source": p.source,
            }
            for p in pts
        ],
    }


@router.get("/sos")
def sos_feed(caregiver: User = Depends(CaregiverUser), db: Session = Depends(get_db)) -> list[dict]:
    ids = {u.id: u for u, link in _links(db, caregiver) if link.notify_sos}
    if not ids:
        return []
    rows = db.scalars(select(SosEvent).where(SosEvent.user_id.in_(ids)).order_by(SosEvent.created_at.desc()).limit(100))
    return [sos_dict(e, ids[e.user_id]) for e in rows]


@router.get("/events")
def events(
    limit: int = Query(50, le=200),
    unread_only: bool = False,
    caregiver: User = Depends(CaregiverUser),
    db: Session = Depends(get_db),
) -> dict:
    q = select(Notification).where(Notification.recipient_id == caregiver.id)
    if unread_only:
        q = q.where(Notification.read_at.is_(None))
    rows = db.scalars(q.order_by(Notification.created_at.desc()).limit(limit)).all()
    unread = db.scalar(
        select(Notification.id)
        .where(Notification.recipient_id == caregiver.id, Notification.read_at.is_(None))
        .limit(1)
    )
    return {"has_unread": unread is not None, "events": [notification_dict(n) for n in rows]}


@router.post("/events/read")
def mark_read(caregiver: User = Depends(CaregiverUser), db: Session = Depends(get_db)) -> dict:
    db.execute(
        update(Notification)
        .where(Notification.recipient_id == caregiver.id, Notification.read_at.is_(None))
        .values(read_at=datetime.now(UTC))
    )
    db.commit()
    return {"ok": True}


@router.delete("/links/{user_id}", status_code=204)
def leave(user_id: int, caregiver: User = Depends(CaregiverUser), db: Session = Depends(get_db)) -> None:
    """The helper can also end the link (e.g. no longer able to help)."""
    _, link = _check(db, caregiver, user_id)
    db.delete(link)
    db.commit()
