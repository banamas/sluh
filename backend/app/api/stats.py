from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy import Integer, cast, func, select
from sqlalchemy.orm import Session

from app.core.deps import get_current_user, require_roles
from app.db.session import get_db
from app.models import NavigationEvent, Obstacle, Report, Route, SosEvent, User

router = APIRouter(prefix="/stats", tags=["stats"])


def _overview(db: Session, since: datetime, include_demo: bool, user_id: int | None = None) -> dict:
    def flt(model, q):
        q = q.where(model.created_at >= since)
        if not include_demo and hasattr(model, "is_demo"):
            q = q.where(model.is_demo.is_(False))
        if user_id is not None and hasattr(model, "user_id"):
            q = q.where(model.user_id == user_id)
        return q

    count = lambda model, *where: db.scalar(flt(model, select(func.count()).select_from(model).where(*where))) or 0  # noqa: E731
    durations = db.scalar(
        flt(
            Route,
            select(func.avg(func.extract("epoch", Route.finished_at - Route.started_at))).where(
                Route.status == "completed", Route.started_at.is_not(None)
            ),
        )
    )
    ai_found = (
        db.scalar(
            flt(
                NavigationEvent,
                select(func.coalesce(func.sum(cast(NavigationEvent.payload["warnings"].astext, Integer)), 0)).where(
                    NavigationEvent.event_type == "ai_analysis"
                ),
            )
        )
        or 0
    )
    totals = {
        "routes": count(Route),
        "routes_completed": count(Route, Route.status == "completed"),
        "warnings": count(NavigationEvent, NavigationEvent.event_type == "warning"),
        "obstacles_detected": int(ai_found) + count(NavigationEvent, NavigationEvent.event_type == "obstacle_detected"),
        "reports": count(Report),
        "reports_pending": count(Report, Report.status == "pending"),
        "sos": count(SosEvent),
        "reroutes": count(NavigationEvent, NavigationEvent.event_type == "reroute"),
        "deviations": int(db.scalar(flt(Route, select(func.coalesce(func.sum(Route.deviations_count), 0)))) or 0),
        "safer_routes_chosen": count(Route, Route.safer_alternative_chosen.is_(True)),
        "avg_route_duration_s": round(float(durations), 1) if durations else None,
        "active_obstacles": db.scalar(select(func.count()).select_from(Obstacle).where(Obstacle.active.is_(True)))
        if user_id is None
        else None,
    }
    day = func.date_trunc("day", Route.created_at)
    per_day = db.execute(flt(Route, select(day.label("d"), func.count()).group_by("d").order_by("d"))).all()
    ev_day = func.date_trunc("day", NavigationEvent.occurred_at)
    warn_day = db.execute(
        flt(
            NavigationEvent,
            select(ev_day.label("d"), NavigationEvent.event_type, func.count())
            .where(NavigationEvent.event_type.in_(("warning", "reroute", "sos")))
            .group_by("d", NavigationEvent.event_type)
            .order_by("d"),
        )
    ).all()
    series: dict[str, dict[str, int]] = {}
    for d, n in per_day:
        series.setdefault(d.date().isoformat(), {})["routes"] = n
    for d, t, n in warn_day:
        series.setdefault(d.date().isoformat(), {})[t + "s" if t != "sos" else "sos"] = n
    by_type = db.execute(flt(Report, select(Report.report_type, func.count()).group_by(Report.report_type))).all()
    return {
        "since": since.isoformat(),
        "include_demo": include_demo,
        "totals": totals,
        "daily": [{"date": k, **v} for k, v in sorted(series.items())],
        "reports_by_type": {t: n for t, n in by_type},
    }


@router.get("/overview")
def overview(
    days: int = Query(30, ge=1, le=365),
    include_demo: bool = True,
    _: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
) -> dict:
    return _overview(db, datetime.now(UTC) - timedelta(days=days), include_demo)


@router.get("/me")
def my_stats(
    days: int = Query(90, ge=1, le=365), user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> dict:
    return _overview(db, datetime.now(UTC) - timedelta(days=days), True, user.id)
