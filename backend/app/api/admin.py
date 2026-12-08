"""Admin panel API: visual editing of every infrastructure layer + report moderation.

Generic endpoints cover all layers: POST/PUT/DELETE /admin/{layer}[/{id}] where layer is one of
obstacles, entrances, beacons, danger_zones, safe_zones, pois, path_segments, street_features,
buildings. Any change bumps the region data version so routing and offline bundles refresh.

"verified": true on create/update records that the object was checked on site (who and when);
that is the only way an object counts as verified accessibility data.
"""

import csv
import io
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from fastapi.responses import Response
from geoalchemy2.shape import from_shape, to_shape
from shapely.geometry import MultiPolygon, shape
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.reports import report_dict
from app.core.deps import require_roles
from app.core.errors import AppError
from app.db.session import get_db
from app.models import (
    BEACON_STATUSES,
    BEACON_TYPES,
    INFRA_MODELS,
    PHYSICAL_BEACON_STATUSES,
    Beacon,
    Obstacle,
    Report,
    User,
)
from app.schemas import InfraIn, InfraPatch, ReportReviewIn, RouteCalcIn, UserOut
from app.services.beacon_import import CSV_FIELDS, UUID_RE, import_beacons
from app.services.map_status import beacon_stats, map_status
from app.services.notifier import ADMIN_CHANNEL, publish_sync
from app.services.region_data import bump_version, get_region, graph_for, region_for_point, to_feature
from app.services.route_service import plan_route

router = APIRouter(prefix="/admin", tags=["admin"])
Admin = require_roles("ADMIN")

GEOMETRY_TYPES = {
    "obstacles": ("Point", "LineString", "Polygon"),
    "entrances": ("Point",),
    "beacons": ("Point",),
    "pois": ("Point",),
    "street_features": ("Point",),
    "danger_zones": ("Polygon",),
    "safe_zones": ("Polygon",),
    "path_segments": ("LineString",),
    "buildings": ("Polygon", "MultiPolygon"),
}

# Model-specific attributes an admin may set (anything else in ``attributes`` is rejected).
ATTRIBUTES = {
    "obstacles": {
        "warning_radius_m",
        "blocks_passage",
        "voice_warning",
        "voice_warning_kk",
        "voice_warning_en",
        "valid_from",
        "valid_until",
    },
    "danger_zones": {"warning_radius_m", "voice_warning", "valid_until"},
    "entrances": {"entrance_type", "is_primary", "building_id", "poi_id", "facing_bearing"},
    "beacons": {
        "uuid",
        "major",
        "minor",
        "tx_power",
        "zone",
        "purpose",
        "entrance_id",
        "poi_id",
        "announcement",
        "announcement_kk",
        "announcement_en",
        "beacon_type",
        "installation_status",
        "confidence",
    },
    "pois": {"category", "name_kk", "name_en", "aliases", "address", "building_id", "opening_hours"},
    "path_segments": {
        "street_name",
        "surface",
        "width_m",
        "lit",
        "tactile_paving",
        "crossing_type",
        "has_traffic_signals",
        "incline",
    },
    "street_features": set(),
    "safe_zones": set(),
    "buildings": {"address", "levels"},
}
REQUIRED = {"pois": {"category"}}
DATETIME_FIELDS = {"valid_from", "valid_until"}


def _model(layer: str):
    model = INFRA_MODELS.get(layer)
    if model is None:
        raise AppError(404, "unknown_layer", "Такого слоя нет.")
    return model


def _geom(layer: str, geojson: dict[str, Any]):
    try:
        g = shape(geojson)
    except Exception as exc:
        raise AppError(422, "bad_geometry", "Некорректная геометрия.") from exc
    if g.is_empty or g.geom_type not in GEOMETRY_TYPES[layer]:
        raise AppError(422, "bad_geometry", f"Для этого слоя нужна геометрия: {', '.join(GEOMETRY_TYPES[layer])}.")
    if layer == "buildings" and g.geom_type == "Polygon":
        g = MultiPolygon([g])
    if not g.is_valid:
        g = g.buffer(0)
    return g


def _attrs(layer: str, attrs: dict[str, Any]) -> dict[str, Any]:
    bad = set(attrs) - ATTRIBUTES[layer]
    if bad:
        raise AppError(422, "bad_attributes", f"Недопустимые поля: {', '.join(sorted(bad))}.")
    out = dict(attrs)
    for k in DATETIME_FIELDS & set(out):
        if isinstance(out[k], str) and out[k]:
            out[k] = datetime.fromisoformat(out[k])
    if out.get("uuid"):
        out["uuid"] = str(out["uuid"]).upper()
        if not UUID_RE.match(out["uuid"]):
            raise AppError(422, "bad_uuid", "UUID в формате XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX.")
    if "installation_status" in out and out["installation_status"] not in BEACON_STATUSES:
        raise AppError(422, "bad_status", f"Статус маячка: {', '.join(BEACON_STATUSES)}.")
    if "beacon_type" in out and out["beacon_type"] not in BEACON_TYPES:
        raise AppError(422, "bad_beacon_type", f"Тип маячка: {', '.join(BEACON_TYPES)}.")
    return out


def _check_beacon(row: Beacon) -> None:
    """Physical beacons must carry radio identifiers; virtual ones are always demo."""
    if row.installation_status in PHYSICAL_BEACON_STATUSES and not (
        row.uuid and row.major is not None and row.minor is not None
    ):
        raise AppError(
            422,
            "missing_attributes",
            "Заполните: major, minor, uuid (для установленного или проверенного маячка).",
        )
    if row.installation_status == "virtual_demo":
        row.is_demo = True
        row.beacon_type = "virtual"
    if row.installation_status == "inactive":
        row.active = False


def _set_verified(row: Any, verified: bool | None, admin: User) -> None:
    if verified is None:
        return
    if verified:
        row.last_verified_at, row.verified_by = datetime.now(UTC), admin.id
    else:
        row.last_verified_at, row.verified_by = None, None


def _changed(db: Session, row: Any, layer: str, action: str) -> dict:
    bump_version(db, row.region_id)
    db.commit()
    feature = to_feature(row) if action != "deleted" else {"id": f"{layer}:{row.id}"}
    publish_sync(ADMIN_CHANNEL, {"type": "layer_changed", "layer": layer, "action": action, "feature": feature})
    return feature


# --- map status & beacon registry (declared before the generic /{layer} routes) -------------
@router.get("/map/status")
def get_map_status(region: str | None = None, _: User = Depends(Admin), db: Session = Depends(get_db)) -> dict:
    reg = get_region(db, region)
    try:
        graph = graph_for(db, reg)
    except Exception:
        graph = None
    return map_status(db, reg, graph)


@router.get("/beacons/stats")
def get_beacon_stats(region: str | None = None, _: User = Depends(Admin), db: Session = Depends(get_db)) -> dict:
    reg = get_region(db, region)
    return beacon_stats(db, reg.id)


@router.get("/beacons/registry")
def beacon_registry(
    region: str | None = None,
    status: str | None = Query(None, pattern="^(planned|map_checked|virtual_demo|installed|verified|inactive)$"),
    _: User = Depends(Admin),
    db: Session = Depends(get_db),
) -> list[dict]:
    reg = get_region(db, region)
    q = select(Beacon).where(Beacon.region_id == reg.id).order_by(Beacon.installation_status, Beacon.id)
    if status:
        q = q.where(Beacon.installation_status == status)
    return [_beacon_row(b) for b in db.scalars(q)]


def _beacon_row(b: Beacon) -> dict:
    p = to_shape(b.geom)
    return {
        "id": b.id,
        "name": b.name,
        "beacon_type": b.beacon_type,
        "latitude": p.y,
        "longitude": p.x,
        "uuid": b.uuid,
        "major": b.major,
        "minor": b.minor,
        "installation_status": b.installation_status,
        "last_verified_at": b.last_verified_at.isoformat() if b.last_verified_at else None,
        "source": b.source,
        "confidence": b.confidence,
        "description": b.description,
        "associated_entrance": b.entrance_id,
        "purpose": b.purpose,
        "active": b.active,
        "is_demo": b.is_demo,
    }


@router.get("/beacons/registry.csv")
def beacon_registry_csv(region: str | None = None, _: User = Depends(Admin), db: Session = Depends(get_db)) -> Response:
    reg = get_region(db, region)
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=CSV_FIELDS, extrasaction="ignore")
    w.writeheader()
    for b in db.scalars(select(Beacon).where(Beacon.region_id == reg.id).order_by(Beacon.id)):
        row = _beacon_row(b)
        row["announcement"] = b.announcement
        w.writerow(row)
    return Response(
        "﻿" + buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="sluh-beacons.csv"'},
    )


@router.post("/beacons/import")
def beacon_import(
    file: UploadFile = File(...),
    dry_run: bool = Form(True),
    admin: User = Depends(Admin),
    db: Session = Depends(get_db),
) -> dict:
    """Validate (dry_run=true) or import a CSV/GeoJSON file. All-or-nothing."""
    content = file.file.read(2_000_001)
    if len(content) > 2_000_000:
        raise AppError(413, "file_too_large", "Файл больше 2 МБ.")
    res = import_beacons(db, admin, file.filename or "beacons.csv", content, dry_run)
    if res["created"]:
        for rid in set(db.scalars(select(Beacon.region_id).where(Beacon.source_ref == f"import/{admin.id}"))):
            bump_version(db, rid)
        db.commit()
    else:
        db.rollback()
    return res


# --- generic layer CRUD ---------------------------------------------------------------------
@router.get("/{layer}")
def list_layer(
    layer: str,
    region: str | None = None,
    include_inactive: bool = True,
    _: User = Depends(Admin),
    db: Session = Depends(get_db),
) -> dict:
    model = _model(layer)
    reg = get_region(db, region)
    q = select(model).where(model.region_id == reg.id)
    if not include_inactive:
        q = q.where(model.active.is_(True))
    return {"type": "FeatureCollection", "features": [to_feature(r) for r in db.scalars(q)]}


@router.post("/{layer}", status_code=201)
def create(layer: str, body: InfraIn, admin: User = Depends(Admin), db: Session = Depends(get_db)) -> dict:
    model = _model(layer)
    g = _geom(layer, body.geometry)
    attrs = _attrs(layer, body.attributes)
    missing = REQUIRED.get(layer, set()) - set(attrs)
    if missing:
        raise AppError(422, "missing_attributes", f"Заполните: {', '.join(sorted(missing))}.")
    region = get_region(db, body.region) if body.region else region_for_point(db, g.centroid.x, g.centroid.y)
    if region is None:
        raise AppError(422, "out_of_coverage", "Объект находится вне зоны покрытия.")
    row = model(
        region_id=region.id,
        type=body.type,
        name=body.name,
        description=body.description,
        risk_level=body.risk_level,
        source="admin",
        source_ref=f"user/{admin.id}",
        is_demo=body.is_demo,
        active=body.active,
        accessibility=body.accessibility,
        geom=from_shape(g, srid=4326),
        **attrs,
    )
    if layer == "beacons":
        row.installation_status = row.installation_status or "installed"
        _check_beacon(row)
    if layer == "obstacles" and row.valid_from is None:
        row.valid_from = datetime.now(UTC)
    _set_verified(row, body.verified or None, admin)
    db.add(row)
    db.flush()
    return _changed(db, row, layer, "created")


@router.put("/{layer}/{item_id}")
def update(
    layer: str, item_id: int, body: InfraPatch, admin: User = Depends(Admin), db: Session = Depends(get_db)
) -> dict:
    model = _model(layer)
    row = db.get(model, item_id)
    if row is None:
        raise AppError(404, "not_found", "Объект не найден.")
    data = body.model_dump(exclude_unset=True)
    verified = data.pop("verified", None)
    if "geometry" in data:
        row.geom = from_shape(_geom(layer, data.pop("geometry")), srid=4326)
    for k, v in _attrs(layer, data.pop("attributes", None) or {}).items():
        setattr(row, k, v)
    for k, v in data.items():
        setattr(row, k, v)
    if layer == "beacons":
        _check_beacon(row)
    _set_verified(row, verified, admin)
    if row.source in ("osm", "demo", "plan") and not (row.source_ref or "").endswith("(edited)"):
        row.source_ref = f"{row.source_ref or ''} (edited)"[:64]
    return _changed(db, row, layer, "updated")


@router.delete("/{layer}/{item_id}", status_code=200)
def delete(layer: str, item_id: int, _: User = Depends(Admin), db: Session = Depends(get_db)) -> dict:
    model = _model(layer)
    row = db.get(model, item_id)
    if row is None:
        raise AppError(404, "not_found", "Объект не найден.")
    db.delete(row)
    db.flush()
    return _changed(db, row, layer, "deleted")


# --- reports moderation ---------------------------------------------------------------------
@router.get("/moderation/reports")
def reports(
    status: str | None = Query(None, pattern="^(pending|approved|rejected)$"),
    _: User = Depends(Admin),
    db: Session = Depends(get_db),
) -> list[dict]:
    q = select(Report).order_by(Report.created_at.desc()).limit(300)
    if status:
        q = q.where(Report.status == status)
    return [report_dict(r) for r in db.scalars(q)]


@router.post("/moderation/reports/{report_id}")
def review_report(
    report_id: int, body: ReportReviewIn, admin: User = Depends(Admin), db: Session = Depends(get_db)
) -> dict:
    r = db.get(Report, report_id)
    if r is None:
        raise AppError(404, "not_found", "Сообщение не найдено.")
    if r.status != "pending":
        raise AppError(409, "already_reviewed", "Сообщение уже рассмотрено.")
    now = datetime.now(UTC)
    r.reviewed_by, r.reviewed_at, r.review_note = admin.id, now, body.note
    if body.decision == "reject":
        r.status = "rejected"
        db.commit()
        return report_dict(r)
    if r.region_id is None:
        raise AppError(422, "out_of_coverage", "Сообщение вне зоны покрытия — нельзя создать препятствие.")
    r.status = "approved"
    obstacle = Obstacle(
        region_id=r.region_id,
        type=r.report_type,
        name=None,
        description=(r.comment or "Сообщение пользователя") + " (подтверждено администратором)",
        risk_level=body.risk_level,
        source="user_report",
        source_ref=f"report/{r.id}",
        geom=r.geom,
        warning_radius_m=body.warning_radius_m,
        blocks_passage=body.blocks_passage,
        valid_from=now,
        valid_until=now + timedelta(days=body.valid_days),
        report_id=r.id,
    )
    db.add(obstacle)
    db.flush()
    r.obstacle_id = obstacle.id
    _changed(db, obstacle, "obstacles", "created")
    return report_dict(r)


@router.get("/users/all")
def users(_: User = Depends(Admin), db: Session = Depends(get_db)) -> list[dict]:
    return [UserOut.model_validate(u).model_dump() for u in db.scalars(select(User).order_by(User.id))]


@router.post("/routes/preview")
def preview_route(body: RouteCalcIn, _: User = Depends(Admin), db: Session = Depends(get_db)) -> dict:
    region = get_region(db, body.region) if body.region else region_for_point(db, body.start.lon, body.start.lat)
    if region is None:
        raise AppError(422, "out_of_coverage", "Старт вне зоны покрытия.")
    return plan_route(
        db,
        region,
        (body.start.lon, body.start.lat),
        body.destination,
        lang=body.lang,
        preference=body.entrance_preference,
        save=False,
    )
