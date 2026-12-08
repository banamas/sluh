"""WebSocket feed: helpers receive their users' location/route/SOS events; admins receive
infrastructure changes (never people's positions).

Auth: send {"type": "auth", "token": "<jwt>"} as the first message (keeps the token out of URLs
and server logs). ``/ws?token=`` is still accepted for older clients.
"""

import asyncio
import json

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.core.security import decode_token
from app.db.session import SessionLocal
from app.models import User
from app.services.notifier import ADMIN_CHANNEL, caregiver_channel, hub

router = APIRouter()


def _resolve(token: str | None) -> tuple[int | None, str | None]:
    if not token:
        return None, None
    try:
        payload = decode_token(token)
    except Exception:
        return None, None
    with SessionLocal() as db:
        user = db.get(User, int(payload["sub"]))
        if not user or not user.is_active:
            return None, None
        return user.id, user.role


@router.websocket("/ws")
async def feed(ws: WebSocket, token: str | None = None) -> None:
    await ws.accept()
    if token is None:
        try:
            first = await asyncio.wait_for(ws.receive_text(), timeout=10)
            token = json.loads(first).get("token")
        except (TimeoutError, ValueError, WebSocketDisconnect, AttributeError):
            token = None
    uid, role = _resolve(token)
    if uid is None:
        await ws.close(code=4401)
        return
    if role not in ("CAREGIVER", "ADMIN"):
        await ws.close(code=4403)
        return
    await hub.subscribe(caregiver_channel(uid), ws)
    if role == "ADMIN":
        await hub.subscribe(ADMIN_CHANNEL, ws)
    await ws.send_json({"type": "hello", "role": role})
    try:
        while True:
            msg = await ws.receive_text()
            if msg == "ping":
                await ws.send_text("pong")
    except WebSocketDisconnect:
        pass
    finally:
        await hub.unsubscribe(ws)
