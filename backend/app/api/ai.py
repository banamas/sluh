from fastapi import APIRouter, Depends, File, Form, UploadFile
from sqlalchemy.orm import Session

from app.core.deps import get_optional_user
from app.core.errors import AppError
from app.db.session import get_db
from app.models import Route, User
from app.services.route_service import log_event
from app.services.vision import analyze_image, provider_status

router = APIRouter(prefix="/ai", tags=["ai"])
MAX_IMAGE_BYTES = 8 * 1024 * 1024


@router.get("/status")
def status() -> dict:
    st = provider_status()
    return {"providers": st, "real_provider_available": any(v for k, v in st.items() if k != "demo")}


@router.post("/analyze-image")
async def analyze(
    image: UploadFile = File(...),
    lang: str = Form("ru"),
    demo: bool = Form(False),
    route_id: int | None = Form(None),
    lat: float | None = Form(None),
    lon: float | None = Form(None),
    user: User | None = Depends(get_optional_user),
    db: Session = Depends(get_db),
) -> dict:
    """Single-frame analysis ("Что передо мной?"). Frames are processed in memory and not stored."""
    data = await image.read()
    if not data:
        raise AppError(422, "empty_image", "Не удалось получить снимок. Попробуйте ещё раз.")
    if len(data) > MAX_IMAGE_BYTES:
        raise AppError(413, "image_too_large", "Снимок слишком большой.")
    lang = lang if lang in ("ru", "kk", "en") else "ru"
    from starlette.concurrency import run_in_threadpool

    result = await run_in_threadpool(analyze_image, data, lang, demo)
    route = db.get(Route, route_id) if route_id else None
    if route is not None and user is not None and route.user_id not in (None, user.id):
        route = None
    log_event(
        db,
        route=route,
        user=user,
        event_type="ai_analysis",
        lat=lat,
        lon=lon,
        payload={
            "provider": result["provider"],
            "objects": len(result["objects"]),
            "warnings": len(result["warnings"]),
        },
        is_demo=result["is_demo"],
    )
    db.commit()
    return result
