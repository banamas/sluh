from fastapi import APIRouter, Depends
from geoalchemy2.shape import from_shape, to_shape
from shapely.geometry import Point
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import get_current_user
from app.db.session import get_db
from app.models import Report, User
from app.schemas import ReportIn
from app.services.notifier import ADMIN_CHANNEL, publish_sync
from app.services.region_data import get_region, region_for_point

router = APIRouter(prefix="/reports", tags=["reports"])


def report_dict(r: Report) -> dict:
    p = to_shape(r.geom)
    return {
        "id": r.id,
        "report_type": r.report_type,
        "comment": r.comment,
        "status": r.status,
        "lat": p.y,
        "lon": p.x,
        "accuracy_m": r.accuracy_m,
        "user_id": r.user_id,
        "reported_at": r.reported_at.isoformat() if r.reported_at else None,
        "reviewed_at": r.reviewed_at.isoformat() if r.reviewed_at else None,
        "review_note": r.review_note,
        "obstacle_id": r.obstacle_id,
        "client_ref": r.client_ref,
    }


@router.post("", status_code=201)
def create_report(body: ReportIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """GPS, type, time, user and comment are stored; an admin confirms before it affects routing."""
    if body.client_ref:
        existing = db.scalar(select(Report).where(Report.client_ref == body.client_ref, Report.user_id == user.id))
        if existing:  # offline queue retried the same report
            return {**report_dict(existing), "message": "Спасибо. Информация сохранена."}
    region = get_region(db, body.region) if body.region else region_for_point(db, body.lon, body.lat)
    r = Report(
        user_id=user.id,
        region_id=region.id if region else None,
        geom=from_shape(Point(body.lon, body.lat), srid=4326),
        accuracy_m=body.accuracy_m,
        report_type=body.report_type,
        comment=body.comment,
        client_ref=body.client_ref,
    )
    db.add(r)
    db.commit()
    publish_sync(ADMIN_CHANNEL, {"type": "report", "report": report_dict(r)})
    return {**report_dict(r), "message": "Спасибо. Информация сохранена."}


@router.get("/mine")
def my_reports(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    rows = db.scalars(select(Report).where(Report.user_id == user.id).order_by(Report.created_at.desc()).limit(100))
    return [report_dict(r) for r in rows]
