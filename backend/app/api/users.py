from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends
from geoalchemy2.shape import from_shape
from shapely.geometry import Point
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.deps import get_current_user
from app.core.errors import AppError
from app.db.session import get_db
from app.models import Caregiver, LocationPoint, PushToken, User
from app.schemas import LocationIn, PresenceIn, PushTokenDel, PushTokenIn, UserOut, UserUpdate
from app.services import trusted
from app.services.notifier import notify_caregivers

router = APIRouter(prefix="/users", tags=["users"])

# Faster updates are accepted but not re-broadcast (protects battery of the helper's dashboard too).
MIN_BROADCAST_INTERVAL_S = 3
HISTORY_INTERVAL_S = 30


@router.get("/me", response_model=UserOut)
def me(user: User = Depends(get_current_user)) -> User:
    return user


@router.patch("/me", response_model=UserOut)
def update_me(body: UserUpdate, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> User:
    data = body.model_dump(exclude_unset=True)
    if "settings" in data:
        user.settings = {**(user.settings or {}), **data.pop("settings")}
    for k, v in data.items():
        setattr(user, k, v)
    if data.get("location_sharing") is False:
        # Pausing means helpers must not keep seeing an old point as if it were current.
        notify_caregivers(db, user, {"type": "sharing_paused", "user_id": user.id}, kind="any")
    db.commit()
    return user


@router.post("/me/location")
def update_location(body: LocationIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """Live position shared with the user's helpers — only with their consent (checked here)."""
    if not user.location_sharing:
        user.nav_status = body.nav_status
        user.active_route_id = body.route_id
        db.commit()
        return {"ok": True, "shared": False, "reason": "location_sharing_off"}
    now = datetime.now(UTC)
    fix_at = body.fix_at.astimezone(UTC) if body.fix_at else now
    if fix_at > now + timedelta(seconds=5):
        fix_at = now  # phone clock ahead: never claim a time in the future
    if user.last_location_at and fix_at < user.last_location_at:
        return {"ok": True, "shared": False, "reason": "older_than_stored"}
    throttled = bool(
        user.last_location_at and (fix_at - user.last_location_at).total_seconds() < MIN_BROADCAST_INTERVAL_S
    )
    user.last_location = from_shape(Point(body.lon, body.lat), srid=4326)
    user.last_location_at = fix_at
    user.last_accuracy_m = body.accuracy_m
    user.last_heading = body.heading
    user.last_speed_mps = body.speed_mps
    if body.battery_level is not None:
        user.battery_level = body.battery_level
    user.nav_status = body.nav_status
    user.active_route_id = body.route_id
    user.location_source = body.source
    if body.client_state:
        user.client_state = body.client_state
    _store_history(db, user, body, fix_at)
    db.commit()
    if throttled:
        return {"ok": True, "shared": True, "broadcast": False}
    notify_caregivers(
        db,
        user,
        {
            "type": "location",
            "user_id": user.id,
            "lat": body.lat,
            "lon": body.lon,
            "accuracy_m": body.accuracy_m,
            "heading": body.heading,
            "battery_level": user.battery_level,
            "nav_status": body.nav_status,
            "route_id": body.route_id,
            "source": body.source,
            "client_state": user.client_state,
            "at": fix_at.isoformat(),
        },
        kind="location",
    )
    return {"ok": True, "shared": True, "broadcast": True}


def _store_history(db: Session, user: User, body: LocationIn, fix_at: datetime) -> None:
    days = get_settings().location_history_days
    if days <= 0:
        return
    last = db.scalar(
        select(LocationPoint.recorded_at)
        .where(LocationPoint.user_id == user.id)
        .order_by(LocationPoint.recorded_at.desc())
        .limit(1)
    )
    if last and (fix_at - last).total_seconds() < HISTORY_INTERVAL_S:
        return
    db.add(
        LocationPoint(
            user_id=user.id,
            geom=from_shape(Point(body.lon, body.lat), srid=4326),
            accuracy_m=body.accuracy_m,
            source=body.source,
            nav_status=body.nav_status,
            route_id=body.route_id,
            recorded_at=fix_at,
        )
    )
    # Agreed retention: older points are deleted, not just hidden.
    db.execute(
        delete(LocationPoint).where(
            LocationPoint.user_id == user.id, LocationPoint.recorded_at < fix_at - timedelta(days=days)
        )
    )


@router.post("/me/presence")
def presence(body: PresenceIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """App went to background / came back: helpers then know whether updates can be expected."""
    user.client_state = body.client_state
    db.commit()
    notify_caregivers(
        db, user, {"type": "presence", "user_id": user.id, "client_state": body.client_state}, kind="location"
    )
    return {"ok": True}


@router.delete("/me/location-history", status_code=204)
def clear_history(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> None:
    db.execute(delete(LocationPoint).where(LocationPoint.user_id == user.id))
    db.commit()


# --- push tokens -------------------------------------------------------------------------------
@router.post("/me/push-tokens", status_code=201)
def register_push(body: PushTokenIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    row = db.scalar(select(PushToken).where(PushToken.token == body.token))
    if row is None:
        row = PushToken(token=body.token, user_id=user.id)
        db.add(row)
    # A phone that changed accounts must stop receiving the previous account's alerts.
    row.user_id, row.platform, row.device_name, row.active, row.last_error = (
        user.id,
        body.platform,
        body.device_name,
        True,
        None,
    )
    db.commit()
    return {"id": row.id, "active": True}


@router.delete("/me/push-tokens", status_code=204)
def unregister_push(body: PushTokenDel, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> None:
    db.execute(delete(PushToken).where(PushToken.token == body.token, PushToken.user_id == user.id))
    db.commit()


# --- trusted contacts (legacy paths kept for older app builds) ---------------------------------
@router.get("/me/caregivers")
def my_caregivers(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    links = db.scalars(select(Caregiver).where(Caregiver.user_id == user.id)).all()
    return [trusted.contact_dict(c, user) for c in links]


@router.post("/me/caregivers", status_code=410)
def add_caregiver_removed() -> None:
    """Linking by e-mail without the helper's consent was removed: use /trusted/invites."""
    raise AppError(
        410,
        "use_invites",
        "Подключение помощника по email отключено. Создайте код приглашения в разделе «Доверенный контакт».",
    )


@router.delete("/me/caregivers/{link_id}", status_code=204)
def remove_caregiver(link_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> None:
    link = db.get(Caregiver, link_id)
    if not link or link.user_id != user.id:
        raise AppError(404, "not_found", "Связь не найдена.")
    db.delete(link)
    db.commit()
