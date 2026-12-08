"""Trusted contact (helper) linking with two-sided consent.

1. The assisted user creates an invite -> a one-time code (and a link) valid INVITE_TTL_HOURS.
2. The helper, signed in with their own account, enters the code -> "awaiting_confirmation".
3. The assisted user sees who accepted, chooses what to share and confirms -> the link is active.

Nobody can be linked silently: the helper must know the code, and nothing is shared until the
assisted user confirms that specific person. Either side can remove the link at any time.
"""

from __future__ import annotations

import secrets
import threading
import time
from collections import defaultdict, deque
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import AppError
from app.models import Caregiver, TrustedInvite, User

# No 0/O/1/I/L: the code is read aloud and typed by hand. 8 symbols of 31 -> ~8.5e11 variants.
ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
CODE_LEN = 8
MAX_FAILED_ATTEMPTS = 8
ATTEMPT_WINDOW_S = 15 * 60

_attempts: dict[int, deque[float]] = defaultdict(deque)
_attempts_lock = threading.Lock()


def new_code() -> str:
    return "".join(secrets.choice(ALPHABET) for _ in range(CODE_LEN))


def normalize_code(code: str) -> str:
    return "".join(ch for ch in code.upper() if ch.isalnum())


def pretty_code(code: str) -> str:
    return f"{code[:4]}-{code[4:]}"


def spoken_code(code: str) -> str:
    """Letters and digits separated so a screen reader / TTS reads them one by one."""
    return ", ".join(code)


def _check_rate(user_id: int) -> None:
    now = time.monotonic()
    with _attempts_lock:
        q = _attempts[user_id]
        while q and now - q[0] > ATTEMPT_WINDOW_S:
            q.popleft()
        if len(q) >= MAX_FAILED_ATTEMPTS:
            raise AppError(429, "too_many_attempts", "Слишком много неверных кодов. Попробуйте через 15 минут.")


def _failed(user_id: int) -> None:
    with _attempts_lock:
        _attempts[user_id].append(time.monotonic())


def reset_attempts() -> None:
    with _attempts_lock:
        _attempts.clear()


def expire_old(db: Session) -> None:
    now = datetime.now(UTC)
    for inv in db.scalars(
        select(TrustedInvite).where(
            TrustedInvite.status.in_(("pending", "awaiting_confirmation")), TrustedInvite.expires_at < now
        )
    ):
        inv.status = "expired"


def invite_dict(inv: TrustedInvite, db: Session) -> dict[str, Any]:
    cg = db.get(User, inv.caregiver_id) if inv.caregiver_id else None
    s = get_settings()
    return {
        "id": inv.id,
        "code": pretty_code(inv.code),
        "spoken_code": spoken_code(inv.code),
        "status": inv.status,
        "relation": inv.relation,
        "expires_at": inv.expires_at.isoformat(),
        "created_at": inv.created_at.isoformat() if inv.created_at else None,
        "accepted_at": inv.accepted_at.isoformat() if inv.accepted_at else None,
        "link": f"sluh://invite/{inv.code}",
        "web_link": f"{s.admin_public_url.rstrip('/')}/caregiver?invite={inv.code}",
        "helper": {"name": cg.full_name or cg.email, "email": cg.email, "phone": cg.phone} if cg else None,
    }


def create_invite(db: Session, user: User, relation: str | None) -> TrustedInvite:
    expire_old(db)
    open_invites = db.scalars(
        select(TrustedInvite).where(TrustedInvite.inviter_id == user.id, TrustedInvite.status == "pending")
    ).all()
    for inv in open_invites:  # one live code at a time keeps things simple to explain by voice
        inv.status = "revoked"
    for _ in range(5):
        code = new_code()
        if not db.scalar(select(TrustedInvite.id).where(TrustedInvite.code == code)):
            break
    inv = TrustedInvite(
        code=code,
        inviter_id=user.id,
        status="pending",
        relation=relation,
        expires_at=datetime.now(UTC) + timedelta(hours=get_settings().invite_ttl_hours),
    )
    db.add(inv)
    db.flush()
    return inv


def accept_invite(db: Session, helper: User, code: str) -> TrustedInvite:
    _check_rate(helper.id)
    expire_old(db)
    inv = db.scalar(select(TrustedInvite).where(TrustedInvite.code == normalize_code(code)))
    if inv is None or inv.status in ("revoked", "declined"):
        _failed(helper.id)
        raise AppError(404, "invite_not_found", "Код приглашения не найден. Проверьте код.")
    if inv.status == "expired":
        raise AppError(410, "invite_expired", "Срок действия кода истёк. Попросите прислать новый.")
    if inv.inviter_id == helper.id:
        raise AppError(422, "own_invite", "Нельзя принять собственное приглашение.")
    if inv.status == "active" or (inv.status == "awaiting_confirmation" and inv.caregiver_id != helper.id):
        raise AppError(409, "invite_used", "Этот код уже использован.")
    if db.scalar(select(Caregiver).where(Caregiver.caregiver_id == helper.id, Caregiver.user_id == inv.inviter_id)):
        raise AppError(409, "already_linked", "Вы уже подключены как доверенный контакт этого пользователя.")
    inv.caregiver_id = helper.id
    inv.status = "awaiting_confirmation"
    inv.accepted_at = datetime.now(UTC)
    db.flush()
    return inv


def confirm_invite(db: Session, user: User, invite_id: int, perms: dict[str, Any]) -> Caregiver:
    expire_old(db)
    inv = db.get(TrustedInvite, invite_id)
    if inv is None or inv.inviter_id != user.id:
        raise AppError(404, "invite_not_found", "Приглашение не найдено.")
    if inv.status != "awaiting_confirmation" or inv.caregiver_id is None:
        raise AppError(409, "invite_not_ready", "Помощник ещё не ввёл код приглашения.")
    now = datetime.now(UTC)
    link = Caregiver(
        caregiver_id=inv.caregiver_id,
        user_id=user.id,
        relation=perms.get("relation") or inv.relation,
        can_view_location=perms.get("can_view_location", True),
        can_view_routes=perms.get("can_view_routes", True),
        notify_routes=perms.get("notify_routes", True),
        notify_sos=True,
        confirmed_at=now,
        invite_id=inv.id,
    )
    db.add(link)
    inv.status, inv.confirmed_at = "active", now
    db.flush()
    return link


def decline_invite(db: Session, user: User, invite_id: int) -> TrustedInvite:
    inv = db.get(TrustedInvite, invite_id)
    if inv is None or inv.inviter_id != user.id:
        raise AppError(404, "invite_not_found", "Приглашение не найдено.")
    if inv.status in ("pending", "awaiting_confirmation"):
        inv.status = "declined" if inv.status == "awaiting_confirmation" else "revoked"
    return inv


SHARED_TEXT = {
    "can_view_location": "текущее местоположение, точность и время обновления, заряд батареи",
    "can_view_routes": "пункт назначения и ход маршрута",
    "notify_routes": "уведомления о начале и завершении маршрута",
    "notify_sos": "сигналы SOS с координатами",
}


def contact_dict(link: Caregiver, user: User) -> dict[str, Any]:
    cg = link.caregiver
    shared = [SHARED_TEXT[k] for k in SHARED_TEXT if getattr(link, k)]
    if not user.location_sharing and link.can_view_location:
        shared = [s for s in shared if s != SHARED_TEXT["can_view_location"]]
    return {
        "id": link.id,
        "caregiver_id": cg.id,
        "name": cg.full_name or cg.email,
        "email": cg.email,
        "phone": cg.phone,
        "relation": link.relation,
        "can_view_location": link.can_view_location,
        "can_view_routes": link.can_view_routes,
        "notify_routes": link.notify_routes,
        "notify_sos": link.notify_sos,
        "confirmed_at": link.confirmed_at.isoformat() if link.confirmed_at else None,
        "shared_now": shared,
    }
