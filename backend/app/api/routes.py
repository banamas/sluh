from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Query
from geoalchemy2.shape import from_shape, to_shape
from shapely.geometry import LineString, Point
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.deps import get_current_user, get_optional_user
from app.core.errors import AppError
from app.db.session import get_db
from app.models import NavigationEvent, Route, RoutePoint, User
from app.schemas import Destination, RouteCalcIn, RouteEventIn, RouteFinishIn, RouteRecalcIn, RouteTrackIn
from app.services.region_data import get_region, region_for_point
from app.services.route_service import log_event, plan_route

router = APIRouter(prefix="/routes", tags=["routes"])


def _owned(db: Session, route_id: int, user: User | None) -> Route:
    route = db.get(Route, route_id)
    if route is None:
        raise AppError(404, "route_not_found", "Маршрут не найден.")
    if route.user_id is not None and (user is None or (route.user_id != user.id and user.role != "ADMIN")):
        raise AppError(403, "forbidden", "Это чужой маршрут.")
    return route


def _region(db: Session, slug: str | None, lon: float, lat: float):
    if slug:
        return get_region(db, slug)
    reg = region_for_point(db, lon, lat)
    if reg is None:
        raise AppError(
            422, "out_of_coverage", "Вы находитесь вне зоны покрытия SLUH. Сейчас доступна пилотная зона Кокшетау."
        )
    return reg


@router.post("/calculate")
def calculate(body: RouteCalcIn, user: User | None = Depends(get_optional_user), db: Session = Depends(get_db)) -> dict:
    region = _region(db, body.region, body.start.lon, body.start.lat)
    result = plan_route(
        db,
        region,
        (body.start.lon, body.start.lat),
        body.destination,
        lang=body.lang,
        preference=body.entrance_preference,
        user=user,
        save=body.save,
        is_demo=body.is_demo,
        start_label=body.start_label,
    )
    db.commit()
    return result


@router.post("/recalculate")
def recalculate(
    body: RouteRecalcIn, user: User | None = Depends(get_optional_user), db: Session = Depends(get_db)
) -> dict:
    """Re-plan from the current position (deviation, new obstacle or entrance change)."""
    parent = _owned(db, body.route_id, user) if body.route_id else None
    dest = body.destination
    if dest is None:
        if parent is None:
            raise AppError(422, "destination_required", "Укажите пункт назначения.")
        d = to_shape(parent.dest_geom)
        dest = Destination(
            entrance_id=parent.entrance_id,
            poi_id=parent.destination_poi_id,
            lat=d.y,
            lon=d.x,
            name=parent.destination_name,
        )
        if body.reason == "entrance_change":
            dest.entrance_id = None
    region = _region(db, None, body.position.lon, body.position.lat)
    result = plan_route(
        db,
        region,
        (body.position.lon, body.position.lat),
        dest,
        lang=body.lang,
        preference=body.entrance_preference,
        user=user,
        save=parent is None,
        is_demo=body.is_demo,
        parent=parent,
    )
    if parent is not None:
        # Keep one history row per trip: the parent route absorbs the new geometry.
        parent.geometry = from_shape(LineString(result["geometry"]["coordinates"]), srid=4326)
        log_event(
            db,
            route=parent,
            user=user,
            event_type="reroute",
            lat=body.position.lat,
            lon=body.position.lon,
            payload={"reason": body.reason, "new_remaining_m": result["distance_m"]},
            is_demo=body.is_demo or parent.is_demo,
        )
        result["route_id"] = parent.id
    result["reason"] = body.reason
    db.commit()
    return result


@router.get("/history")
def history(
    limit: int = Query(30, le=200), user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> list[dict]:
    rows = db.scalars(
        select(Route).where(Route.user_id == user.id).order_by(Route.created_at.desc()).limit(limit)
    ).all()
    return [route_summary(r) for r in rows]


def route_summary(r: Route) -> dict:
    s, d = to_shape(r.start_geom), to_shape(r.dest_geom)
    actual = (r.finished_at - r.started_at).total_seconds() if r.finished_at and r.started_at else None
    return {
        "id": r.id,
        "created_at": r.created_at.isoformat(),
        "started_at": r.started_at.isoformat() if r.started_at else None,
        "finished_at": r.finished_at.isoformat() if r.finished_at else None,
        "status": r.status,
        "start": {"lat": s.y, "lon": s.x, "label": r.start_label},
        "destination": {
            "lat": d.y,
            "lon": d.x,
            "name": r.destination_name,
            "poi_id": r.destination_poi_id,
            "entrance_id": r.entrance_id,
        },
        "distance_m": r.distance_m,
        "estimated_duration_s": r.estimated_duration_s,
        "actual_duration_s": actual,
        "deviations": r.deviations_count,
        "warnings": r.warnings_count,
        "reroutes": r.reroutes_count,
        "safer_alternative_chosen": r.safer_alternative_chosen,
        "is_demo": r.is_demo,
    }


@router.get("/{route_id}")
def get_route(route_id: int, user: User | None = Depends(get_optional_user), db: Session = Depends(get_db)) -> dict:
    r = _owned(db, route_id, user)
    out = route_summary(r)
    out["geometry"] = (
        {"type": "LineString", "coordinates": [list(c) for c in to_shape(r.geometry).coords]}
        if r.geometry is not None
        else None
    )
    out["events"] = [
        {"type": e.event_type, "at": e.occurred_at.isoformat(), "payload": e.payload}
        for e in db.scalars(
            select(NavigationEvent).where(NavigationEvent.route_id == r.id).order_by(NavigationEvent.occurred_at)
        )
    ]
    return out


@router.post("/{route_id}/events", status_code=201)
def add_event(
    route_id: int, body: RouteEventIn, user: User | None = Depends(get_optional_user), db: Session = Depends(get_db)
) -> dict:
    r = _owned(db, route_id, user)
    ev = log_event(
        db,
        route=r,
        user=user,
        event_type=body.event_type,
        lat=body.lat,
        lon=body.lon,
        payload=body.payload,
        is_demo=body.is_demo or r.is_demo,
        occurred_at=body.occurred_at,
    )
    db.commit()
    return {"id": ev.id, "route": route_summary(r)}


@router.post("/{route_id}/track", status_code=201)
def add_track(
    route_id: int, body: RouteTrackIn, user: User | None = Depends(get_optional_user), db: Session = Depends(get_db)
) -> dict:
    r = _owned(db, route_id, user)
    start = (
        db.scalar(
            select(func.coalesce(func.max(RoutePoint.seq), -1)).where(
                RoutePoint.route_id == r.id, RoutePoint.kind == "track"
            )
        )
        + 1
    )
    for i, p in enumerate(body.points):
        db.add(
            RoutePoint(
                route_id=r.id,
                seq=start + i,
                kind="track",
                geom=from_shape(Point(p.lon, p.lat), srid=4326),
                accuracy_m=p.accuracy_m,
            )
        )
    db.commit()
    return {"stored": len(body.points)}


@router.post("/{route_id}/finish")
def finish(
    route_id: int, body: RouteFinishIn, user: User | None = Depends(get_optional_user), db: Session = Depends(get_db)
) -> dict:
    r = _owned(db, route_id, user)
    now = datetime.now(UTC)
    if r.started_at is None and body.actual_duration_s is not None:
        from datetime import timedelta

        r.started_at = now - timedelta(seconds=body.actual_duration_s)
    # log_event sets status/finished_at and notifies helpers once on the real transition.
    log_event(
        db, route=r, user=user, event_type="arrived" if body.status == "completed" else "cancelled", is_demo=r.is_demo
    )
    db.commit()
    return route_summary(r)
