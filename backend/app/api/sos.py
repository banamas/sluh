from datetime import UTC, datetime

from fastapi import APIRouter, Depends
from geoalchemy2.shape import from_shape, to_shape
from shapely.geometry import Point
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.deps import get_current_user
from app.core.errors import AppError
from app.db.session import get_db
from app.models import Caregiver, SosEvent, User
from app.schemas import SosIn, SosUpdateIn
from app.services.events import display_name, local_time
from app.services.notifier import notify_caregivers, record_event
from app.services.push import send_to_user
from app.services.route_service import log_event

router = APIRouter(prefix="/sos", tags=["sos"])


def sos_dict(e: SosEvent, user: User | None = None) -> dict:
    p = to_shape(e.geom) if e.geom is not None else None
    return {
        "id": e.id,
        "user_id": e.user_id,
        "user_name": user.full_name if user else None,
        "phone": user.phone if user else None,
        "status": e.status,
        "lat": p.y if p else None,
        "lon": p.x if p else None,
        "accuracy_m": e.accuracy_m,
        "heading": e.heading,
        "speed_mps": e.speed_mps,
        "battery_level": e.battery_level,
        "route_id": e.route_id,
        "message": e.message,
        "is_demo": e.is_demo,
        "notified": e.notified,
        "fix_at": e.fix_at.isoformat() if e.fix_at else None,
        "queued_at": e.queued_at.isoformat() if e.queued_at else None,
        "created_at": e.created_at.isoformat() if e.created_at else None,
        "acknowledged_at": e.acknowledged_at.isoformat() if e.acknowledged_at else None,
        "resolved_at": e.resolved_at.isoformat() if e.resolved_at else None,
        "map_url": get_settings().public_map_url.format(lat=p.y, lon=p.x) if p else None,
    }


def _response(ev: SosEvent, user: User) -> dict:
    n = ev.notified or {}
    tg_ok = sum(1 for t in n.get("telegram", []) if t.get("delivered"))
    ws = n.get("websocket", 0)
    push_ok = n.get("push_accepted", 0)
    linked = len(n.get("caregivers", []))
    # "delivered_online": a helper's open cabinet received it or Telegram confirmed it.
    delivered = ws + tg_ok
    if linked == 0:
        status_text = "Сигнал сохранён на сервере, но доверенный контакт не подключён. Позвоните по номеру 112."
    elif delivered:
        status_text = "Сигнал получен в кабинете помощника."
    elif push_ok:
        status_text = (
            "Сигнал принят сервером. Уведомление отправлено на телефон помощника, подтверждения прочтения пока нет."
        )
    else:
        status_text = "Сигнал принят сервером, но помощник сейчас не в сети. Позвоните помощнику или по номеру 112."
    return {
        **sos_dict(ev, user),
        "accepted": True,
        "caregivers_linked": linked,
        "delivered_online": delivered,
        "push_accepted": push_ok,
        "delivery_text": status_text,
        "message": "SOS активирован. Отправляю ваше местоположение доверенному контакту.",
    }


@router.post("", status_code=201)
def create_sos(body: SosIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """Stores the alert and pushes it to every confirmed helper. This is NOT an emergency-services
    call: the response says exactly which channels confirmed delivery."""
    if body.client_ref:
        dup = db.scalar(select(SosEvent).where(SosEvent.user_id == user.id, SosEvent.client_ref == body.client_ref))
        if dup is not None:  # offline queue retry
            return _response(dup, user)
    has_pos = body.lat is not None and body.lon is not None
    now = datetime.now(UTC)
    fix_at = min(body.fix_at.astimezone(UTC), now) if body.fix_at else (now if has_pos else None)
    ev = SosEvent(
        user_id=user.id,
        geom=from_shape(Point(body.lon, body.lat), srid=4326) if has_pos else None,
        accuracy_m=body.accuracy_m,
        heading=body.heading,
        speed_mps=body.speed_mps,
        battery_level=body.battery_level,
        route_id=body.route_id,
        message=body.message,
        is_demo=body.is_demo,
        fix_at=fix_at,
        queued_at=body.queued_at,
        client_ref=body.client_ref,
    )
    db.add(ev)
    user.nav_status = "sos"
    if has_pos and (user.last_location_at is None or fix_at >= user.last_location_at):
        user.last_location = ev.geom
        user.last_location_at = fix_at
        user.last_accuracy_m = body.accuracy_m
    db.flush()
    payload = sos_dict(ev, user)
    demo = "[DEMO] " if body.is_demo else ""
    delayed = f" Отправлено с задержкой (нажато в {local_time(body.queued_at)})." if body.queued_at else ""
    where = (
        f"Координаты: {body.lat:.6f}, {body.lon:.6f} (±{int(body.accuracy_m or 0)} м), измерены в {local_time(fix_at)}."
        if has_pos
        else "Координаты недоступны."
    )
    battery = f" Батарея {round(body.battery_level * 100)}%." if body.battery_level is not None else ""
    text = f"{demo}SOS от {user.full_name or user.email}. {where}{battery}{delayed} {payload['map_url'] or ''}".strip()
    summary = record_event(
        db,
        user,
        event_type="sos",
        kind="sos",
        title=f"{demo}SOS: {display_name(user)}",
        body=f"{where}{battery}{delayed}",
        payload={"sos_id": ev.id, "lat": body.lat, "lon": body.lon, "fix_at": fix_at.isoformat() if fix_at else None},
        live_message={"type": "sos", "sos": payload},
        critical=True,
        telegram_text=text,
        location=(body.lon, body.lat) if has_pos else None,
        is_demo=body.is_demo,
    )
    ev.notified = summary
    log_event(
        db,
        route=None,
        user=user,
        event_type="sos",
        lat=body.lat,
        lon=body.lon,
        payload={"sos_id": ev.id},
        is_demo=body.is_demo,
    )
    db.commit()
    return _response(ev, user)


@router.get("/mine")
def my_sos(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    rows = db.scalars(
        select(SosEvent).where(SosEvent.user_id == user.id).order_by(SosEvent.created_at.desc()).limit(50)
    )
    return [sos_dict(e, user) for e in rows]


@router.get("/{sos_id}")
def get_sos(sos_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    ev = db.get(SosEvent, sos_id)
    if ev is None:
        raise AppError(404, "not_found", "Сигнал SOS не найден.")
    _check_access(db, ev, user)
    owner = db.get(User, ev.user_id)
    out = sos_dict(ev, owner)
    if ev.acknowledged_by:
        helper = db.get(User, ev.acknowledged_by)
        out["acknowledged_by_name"] = helper.full_name if helper else None
    return out


def _check_access(db: Session, ev: SosEvent, user: User) -> None:
    is_owner = ev.user_id == user.id
    is_caregiver = (
        db.scalar(select(Caregiver).where(Caregiver.caregiver_id == user.id, Caregiver.user_id == ev.user_id))
        is not None
    )
    if not (is_owner or is_caregiver):
        raise AppError(403, "forbidden", "Нет доступа к этому сигналу.")


@router.patch("/{sos_id}")
def update_sos(
    sos_id: int, body: SosUpdateIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> dict:
    ev = db.get(SosEvent, sos_id)
    if ev is None:
        raise AppError(404, "not_found", "Сигнал SOS не найден.")
    _check_access(db, ev, user)
    now = datetime.now(UTC)
    ev.status = body.status
    if body.status == "acknowledged":
        ev.acknowledged_by, ev.acknowledged_at = user.id, now
    else:
        ev.resolved_at = now
        owner = db.get(User, ev.user_id)
        if owner and owner.nav_status == "sos":
            owner.nav_status = "idle"
    db.commit()
    owner = db.get(User, ev.user_id)
    notify_caregivers(db, owner, {"type": "sos_update", "sos": sos_dict(ev, owner)}, kind="sos")
    if body.status == "acknowledged" and user.id != ev.user_id:
        # The person who pressed SOS hears that someone is on it (their app may be in background).
        send_to_user(
            db,
            ev.user_id,
            "SLUH: помощник принял сигнал",
            f"Ваш SOS принят помощником: {display_name(user)}. Ожидайте звонка или сообщения.",
            {"event_type": "sos_acknowledged", "sos_id": ev.id},
            critical=True,
        )
        db.commit()
    return sos_dict(ev, owner)
