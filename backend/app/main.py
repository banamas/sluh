import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager

import anyio
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api import admin, ai, auth, caregiver, demo, map, reports, routes, sos, stats, sync, trusted, users, ws
from app.core.config import get_settings
from app.core.errors import install_error_handlers

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("sluh")

settings = get_settings()
settings.assert_safe_for_production()


def _monitor_tick() -> None:
    from app.db.session import SessionLocal
    from app.services.events import check_push_receipts, check_stale_locations

    with SessionLocal() as db:
        changed = check_stale_locations(db) + check_push_receipts(db)
        if changed:
            db.commit()


async def _monitor() -> None:
    """Periodic check: helpers learn when a navigating user's position stopped updating."""
    while True:
        await asyncio.sleep(settings.monitor_interval_s)
        try:
            await anyio.to_thread.run_sync(_monitor_tick)
        except Exception as exc:  # never let the monitor kill the app
            log.warning("stale-location monitor failed: %s", exc)


@asynccontextmanager
async def lifespan(_: FastAPI):
    task = asyncio.create_task(_monitor()) if settings.monitor_interval_s > 0 else None
    yield
    if task:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task


app = FastAPI(
    title="SLUH API",
    version="0.2.2",
    description="Sound-based Local Urban Help — assistive pedestrian navigation backend. "
    "SLUH является вспомогательной системой навигации. Данные об инфраструктуре могут быть неполными или изменяться.",
    lifespan=lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)
install_error_handlers(app)

for r in (auth, users, trusted, map, sync, routes, reports, sos, caregiver, admin, ai, stats, demo):
    app.include_router(r.router)
app.include_router(ws.router)


@app.get("/health", tags=["meta"])
def health() -> dict:
    from sqlalchemy import text

    from app.db.session import engine
    from app.services.vision import provider_status

    try:
        with engine.connect() as c:
            c.execute(text("SELECT 1"))
        db_ok = True
    except Exception:
        db_ok = False
    return {
        "status": "ok" if db_ok else "degraded",
        "database": db_ok,
        "vision": provider_status(),
        "push": {
            "enabled": settings.push_enabled,
            "provider": "expo",
            "access_token": bool(settings.expo_access_token),
        },
        "telegram": bool(settings.telegram_bot_token),
        "version": app.version,
    }
