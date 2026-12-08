"""Demo Mode helpers. Only obstacles flagged is_demo + demo_role="live" can be toggled here."""

from fastapi import APIRouter, Depends
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.deps import get_current_user, require_roles
from app.core.errors import AppError
from app.db.session import get_db
from app.models import Obstacle, User
from app.services.notifier import ADMIN_CHANNEL, publish_sync
from app.services.region_data import bump_version, to_feature

router = APIRouter(prefix="/demo", tags=["demo"])


@router.post("/obstacles/{obstacle_id}/activate")
def activate(obstacle_id: int, _: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    o = db.get(Obstacle, obstacle_id)
    if o is None or not o.is_demo or o.demo_role != "live":
        raise AppError(404, "not_demo_obstacle", "Демо-препятствие не найдено.")
    o.active = True
    bump_version(db, o.region_id)
    db.commit()
    feature = to_feature(o)
    publish_sync(
        ADMIN_CHANNEL, {"type": "layer_changed", "layer": "obstacles", "action": "updated", "feature": feature}
    )
    return feature


@router.post("/reset")
def reset(_: User = Depends(require_roles("ADMIN", "USER")), db: Session = Depends(get_db)) -> dict:
    """Return live demo obstacles to their initial (inactive) state before the next run."""
    res = db.execute(
        update(Obstacle).where(Obstacle.is_demo.is_(True), Obstacle.demo_role == "live").values(active=False)
    )
    db.commit()
    return {"reset": res.rowcount}


@router.get("/scenario")
def scenario(db: Session = Depends(get_db)) -> dict:
    from app.services.region_data import get_region

    reg = get_region(db)
    live = db.scalars(select(Obstacle).where(Obstacle.region_id == reg.id, Obstacle.demo_role == "live")).all()
    return {"region": reg.slug, "scenario": reg.config.get("demo", {}), "live_obstacles": [to_feature(o) for o in live]}
