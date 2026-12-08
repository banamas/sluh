"""Trusted contact (helper) API — the assisted user stays in control of every link."""

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import get_current_user, require_roles
from app.core.errors import AppError
from app.db.session import get_db
from app.models import Caregiver, TrustedInvite, User
from app.schemas import ContactPatchIn, InviteAcceptIn, InviteConfirmIn, InviteCreateIn
from app.services import trusted
from app.services.events import display_name
from app.services.notifier import caregiver_channel, publish_sync
from app.services.push import send_to_user

router = APIRouter(prefix="/trusted", tags=["trusted contacts"])
AssistedUser = require_roles("USER")
Helper = require_roles("CAREGIVER", "ADMIN")


# --- assisted user ---------------------------------------------------------------------------
@router.post("/invites", status_code=201)
def create_invite(body: InviteCreateIn, user: User = Depends(AssistedUser), db: Session = Depends(get_db)) -> dict:
    inv = trusted.create_invite(db, user, body.relation)
    db.commit()
    out = trusted.invite_dict(inv, db)
    out["share_text"] = (
        f"{display_name(user)} приглашает вас стать доверенным контактом в SLUH. "
        f"Войдите в SLUH как помощник и введите код {out['code']} (действует до "
        f"{inv.expires_at.strftime('%d.%m %H:%M')} UTC). Ссылка: {out['link']} или {out['web_link']}"
    )
    return out


@router.get("/invites")
def my_invites(user: User = Depends(AssistedUser), db: Session = Depends(get_db)) -> list[dict]:
    trusted.expire_old(db)
    db.commit()
    rows = db.scalars(
        select(TrustedInvite)
        .where(TrustedInvite.inviter_id == user.id, TrustedInvite.status.in_(("pending", "awaiting_confirmation")))
        .order_by(TrustedInvite.created_at.desc())
    )
    return [trusted.invite_dict(i, db) for i in rows]


@router.post("/invites/{invite_id}/confirm")
def confirm(
    invite_id: int, body: InviteConfirmIn, user: User = Depends(AssistedUser), db: Session = Depends(get_db)
) -> dict:
    link = trusted.confirm_invite(db, user, invite_id, body.model_dump())
    db.commit()
    db.refresh(link)
    publish_sync(caregiver_channel(link.caregiver_id), {"type": "link_confirmed", "user_id": user.id})
    send_to_user(
        db,
        link.caregiver_id,
        "SLUH: подключение подтверждено",
        f"Вы подключены как доверенный контакт: {display_name(user)}.",
        {"event_type": "link_confirmed", "user_id": user.id},
    )
    db.commit()
    return trusted.contact_dict(link, user)


@router.post("/invites/{invite_id}/decline")
def decline(invite_id: int, user: User = Depends(AssistedUser), db: Session = Depends(get_db)) -> dict:
    inv = trusted.decline_invite(db, user, invite_id)
    db.commit()
    return trusted.invite_dict(inv, db)


@router.delete("/invites/{invite_id}", status_code=204)
def revoke(invite_id: int, user: User = Depends(AssistedUser), db: Session = Depends(get_db)) -> None:
    trusted.decline_invite(db, user, invite_id)
    db.commit()


@router.get("/contacts")
def contacts(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    links = db.scalars(select(Caregiver).where(Caregiver.user_id == user.id).order_by(Caregiver.id)).all()
    return {
        "location_sharing": user.location_sharing,
        "route_notifications": user.route_notifications,
        "contacts": [trusted.contact_dict(link, user) for link in links],
    }


@router.patch("/contacts/{link_id}")
def update_contact(
    link_id: int, body: ContactPatchIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> dict:
    link = db.get(Caregiver, link_id)
    if link is None or link.user_id != user.id:
        raise AppError(404, "not_found", "Доверенный контакт не найден.")
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(link, k, v)
    db.commit()
    return trusted.contact_dict(link, user)


@router.delete("/contacts/{link_id}", status_code=204)
def remove_contact(link_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> None:
    link = db.get(Caregiver, link_id)
    if link is None or link.user_id != user.id:
        raise AppError(404, "not_found", "Доверенный контакт не найден.")
    cg_id = link.caregiver_id
    db.delete(link)
    db.commit()
    publish_sync(caregiver_channel(cg_id), {"type": "link_removed", "user_id": user.id})


# --- helper ----------------------------------------------------------------------------------
@router.post("/accept")
def accept(body: InviteAcceptIn, helper: User = Depends(Helper), db: Session = Depends(get_db)) -> dict:
    inv = trusted.accept_invite(db, helper, body.code)
    db.commit()
    inviter = db.get(User, inv.inviter_id)
    send_to_user(
        db,
        inviter.id,
        "SLUH: помощник ввёл код",
        f"{helper.full_name or helper.email} хочет стать вашим доверенным контактом. Откройте SLUH, чтобы подтвердить.",
        {"event_type": "invite_accepted", "invite_id": inv.id},
    )
    db.commit()
    return {
        "status": inv.status,
        "user_name": display_name(inviter),
        "message": f"Код принят. Осталось подтверждение в приложении SLUH у пользователя {display_name(inviter)}.",
    }
