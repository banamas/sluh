"""Route planning use-case: resolve destination & entrance, run the safety router, persist."""

from __future__ import annotations

from dataclasses import asdict
from datetime import UTC, datetime
from typing import Any

from geoalchemy2.shape import from_shape, to_shape
from shapely.geometry import LineString, Point
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.models import Entrance, NavigationEvent, Poi, Region, Route, RoutePoint, User
from app.schemas import Destination
from app.services import events, i18n
from app.services.geo import haversine_m
from app.services.guidance import build_maneuvers, route_hazards, summarize
from app.services.region_data import active_hazards, graph_for
from app.services.routing import RoutingError, plan_with_comparison

ENTRANCE_ORDER = {"main": 0, "side": 1, "service": 3, "emergency": 4, "exit": 5}


def entrance_dict(e: Entrance) -> dict[str, Any]:
    p = to_shape(e.geom)
    return {
        "id": e.id,
        "name": e.name,
        "entrance_type": e.entrance_type,
        "is_primary": e.is_primary,
        "lat": p.y,
        "lon": p.x,
        "description": e.description,
        "accessibility": e.accessibility,
        "is_demo": e.is_demo,
        "source": e.source,
        "facing_bearing": e.facing_bearing,
    }


def entrances_for_poi(db: Session, poi: Poi) -> list[Entrance]:
    q = select(Entrance).where(Entrance.active.is_(True))
    if poi.building_id:
        q = q.where((Entrance.poi_id == poi.id) | (Entrance.building_id == poi.building_id))
    else:
        q = q.where(Entrance.poi_id == poi.id)
    rows = list(db.scalars(q))
    rows.sort(key=lambda e: (0 if e.is_primary else 1, ENTRANCE_ORDER.get(e.entrance_type, 2), e.id))
    return rows


def resolve_destination(db: Session, dest: Destination, preference: str) -> dict[str, Any]:
    """Returns {point, name, poi, entrance, entrances}. Entrances are preferred over the
    building centroid so guidance ends at an actual door."""
    if dest.entrance_id:
        ent = db.get(Entrance, dest.entrance_id)
        if not ent or not ent.active:
            raise AppError(404, "entrance_not_found", "Вход не найден.")
        poi = db.get(Poi, ent.poi_id) if ent.poi_id else None
        all_e = entrances_for_poi(db, poi) if poi else [ent]
        p = to_shape(ent.geom)
        return {
            "point": (p.x, p.y),
            "name": dest.name or (poi.name if poi else ent.name),
            "poi": poi,
            "entrance": ent,
            "entrances": all_e,
        }
    if dest.poi_id:
        poi = db.get(Poi, dest.poi_id)
        if not poi or not poi.active:
            raise AppError(404, "poi_not_found", "Не удалось найти этот объект.")
        ents = entrances_for_poi(db, poi)
        chosen = None
        if ents:
            if preference == "side":
                chosen = next((e for e in ents if e.entrance_type == "side"), ents[0])
            else:
                chosen = ents[0]
        p = to_shape(chosen.geom) if chosen else to_shape(poi.geom)
        return {"point": (p.x, p.y), "name": dest.name or poi.name, "poi": poi, "entrance": chosen, "entrances": ents}
    if dest.lat is not None and dest.lon is not None:
        return {
            "point": (dest.lon, dest.lat),
            "name": dest.name or "Точка на карте",
            "poi": None,
            "entrance": None,
            "entrances": [],
        }
    raise AppError(422, "destination_required", "Укажите пункт назначения.")


def plan_route(
    db: Session,
    region: Region,
    start: tuple[float, float],
    dest: Destination,
    *,
    lang: str = "ru",
    preference: str = "main",
    user: User | None = None,
    save: bool = True,
    is_demo: bool = False,
    start_label: str | None = None,
    parent: Route | None = None,
) -> dict[str, Any]:
    target = resolve_destination(db, dest, preference)
    graph = graph_for(db, region)
    hazards = active_hazards(db, region)
    try:
        result = plan_with_comparison(graph, start, target["point"], hazards)
    except RoutingError as exc:
        raise AppError(422, exc.code, _routing_message(exc.code)) from exc

    plan = result["plan"]
    coords = plan.coords
    approach_m = 0.0
    if target["entrance"] is not None or target["poi"] is not None:
        # Final unmapped metres from the walkway to the door: guided by last-meters mode.
        approach_m = haversine_m(*coords[-1], *target["point"])
        if approach_m > 0.5:
            coords = coords + [target["point"]]
    maneuvers = build_maneuvers(graph, plan, lang, target["name"])
    if approach_m > 0.5 and maneuvers:
        maneuvers[-1].distance_along_m = round(plan.length_m + approach_m, 1)
    hazards_on_route = route_hazards(graph, plan, hazards, lang)
    distance = plan.length_m + approach_m
    speed = float(region.config.get("walking_speed_mps", 1.1))
    duration = distance / speed

    comparison = {
        "baseline_distance_m": round(result["shortest"].length_m, 1),
        "baseline_risk": result["shortest"].risk,
        "safest_distance_m": round(plan.length_m, 1),
        "safest_risk": plan.risk,
        "extra_m": result["extra_m"],
        "safer_alternative_chosen": result["safer_alternative_chosen"],
        "message": i18n.safer_text(result["extra_m"], lang) if result["safer_alternative_chosen"] else None,
    }

    route_id = None
    if save:
        row = Route(
            user_id=user.id if user else None,
            region_id=region.id,
            start_geom=from_shape(Point(start), srid=4326),
            dest_geom=from_shape(Point(target["point"]), srid=4326),
            geometry=from_shape(LineString(coords), srid=4326),
            start_label=start_label,
            destination_name=target["name"],
            destination_poi_id=target["poi"].id if target["poi"] else None,
            entrance_id=target["entrance"].id if target["entrance"] else None,
            distance_m=round(distance, 1),
            shortest_distance_m=comparison["baseline_distance_m"],
            estimated_duration_s=round(duration),
            risk_score=plan.risk,
            safer_alternative_chosen=comparison["safer_alternative_chosen"],
            status="planned",
            is_demo=is_demo,
            parent_route_id=parent.id if parent else None,
            summary=summarize(maneuvers, hazards_on_route),
        )
        db.add(row)
        db.flush()
        for i, c in enumerate(coords):
            db.add(RoutePoint(route_id=row.id, seq=i, kind="planned", geom=from_shape(Point(c), srid=4326)))
        route_id = row.id

    return {
        "route_id": route_id,
        "region": region.slug,
        "profile": "safest",
        "distance_m": round(distance, 1),
        "duration_s": round(duration),
        "network_distance_m": round(plan.length_m, 1),
        "approach_m": round(approach_m, 1),
        "start_snap_m": round(plan.start_snap_m, 1),
        "geometry": {"type": "LineString", "coordinates": [list(c) for c in coords]},
        "destination": {
            "name": target["name"],
            "lat": target["point"][1],
            "lon": target["point"][0],
            "poi_id": target["poi"].id if target["poi"] else None,
            "entrance": entrance_dict(target["entrance"]) if target["entrance"] else None,
            "entrances": [entrance_dict(e) for e in target["entrances"]],
        },
        "maneuvers": [asdict(m) for m in maneuvers],
        "hazards": [asdict(h) for h in hazards_on_route],
        "summary": summarize(maneuvers, hazards_on_route),
        "comparison": comparison,
        "safety_note": i18n.SAFETY_NOTE[lang],
        "disclaimer": i18n.DISCLAIMER[lang],
        "computed_at": datetime.now(UTC).isoformat(),
    }


def _routing_message(code: str) -> str:
    return {
        "out_of_coverage": "Эта точка вне пилотной зоны SLUH. Маршрут можно построить только внутри зоны покрытия.",
        "no_route": "Не удалось построить маршрут с учётом известных препятствий. Попробуйте другой вход или обратитесь за помощью.",
        "no_network": "Для этой зоны ещё нет данных о пешеходных путях.",
    }.get(code, "Не удалось построить маршрут.")


def log_event(
    db: Session,
    *,
    route: Route | None,
    user: User | None,
    event_type: str,
    lat: float | None = None,
    lon: float | None = None,
    payload: dict | None = None,
    is_demo: bool = False,
    occurred_at: datetime | None = None,
) -> NavigationEvent:
    ev = NavigationEvent(
        route_id=route.id if route else None,
        user_id=user.id if user else None,
        event_type=event_type,
        geom=from_shape(Point(lon, lat), srid=4326) if lat is not None and lon is not None else None,
        payload=payload or {},
        is_demo=is_demo,
    )
    if occurred_at:
        ev.occurred_at = occurred_at
    db.add(ev)
    if route is not None:
        prev = route.status
        owner = db.get(User, route.user_id) if route.user_id else None
        if event_type == "warning":
            route.warnings_count += 1
        elif event_type == "deviation":
            route.deviations_count += 1
        elif event_type == "reroute":
            route.reroutes_count += 1
            if (payload or {}).get("reason") == "deviation":
                route.deviations_count += 1
        elif event_type == "route_started":
            route.status = "active"
            route.started_at = route.started_at or datetime.now(UTC)
            if owner and prev != "active":
                owner.active_route_id = route.id
                db.flush()
                events.route_started(db, owner, route)
        elif event_type in ("arrived", "cancelled"):
            final = "completed" if event_type == "arrived" else "cancelled"
            route.status = final
            route.finished_at = datetime.now(UTC)
            # Only a real transition notifies (the phone may send both an event and /finish).
            if owner and prev in ("planned", "active"):
                if owner.active_route_id == route.id:
                    owner.active_route_id = None
                db.flush()
                events.route_finished(db, owner, route, final)
    return ev
