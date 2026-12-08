"""Offline bundle: everything the mobile app needs to keep navigating without internet."""

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Response
from geoalchemy2.shape import to_shape
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.models import Beacon, Building, DangerZone, Entrance, Obstacle, PathSegment, Poi, SafeZone, StreetFeature
from app.services.coverage import to_geojson
from app.services.region_data import feature_collection, get_region

# Beacons the phone can actually use: physical ones (BLE) and virtual demo ones (Demo Mode only).
BUNDLE_BEACON_STATUSES = ("installed", "verified", "virtual_demo")

router = APIRouter(prefix="/sync", tags=["sync"])


def build_bundle(db: Session, region_slug: str | None) -> dict:
    reg = get_region(db, region_slug)
    c, bbox = to_shape(reg.center), to_shape(reg.bbox).bounds

    def rows(model, active_only: bool = True):
        q = select(model).where(model.region_id == reg.id)
        if active_only:
            q = q.where(model.active.is_(True))
        return list(db.scalars(q))

    return {
        "format": "sluh-region-bundle/1",
        "generated_at": datetime.now(UTC).isoformat(),
        "region": {
            "slug": reg.slug,
            "name": reg.name,
            "name_kk": reg.name_kk,
            "name_en": reg.name_en,
            "city": reg.city,
            "center": [c.x, c.y],
            "bbox": list(bbox),
            # Exact coverage polygon; the phone uses it for "вне зоны покрытия" checks.
            "boundary": to_geojson(to_shape(reg.boundary)) if reg.boundary is not None else None,
            "dataset_version": reg.dataset_version,
            "data_updated_at": reg.data_updated_at.isoformat() if reg.data_updated_at else None,
            "config": {k: v for k, v in (reg.config or {}).items() if k != "coverage"},
            "attribution": reg.attribution,
            "data_version": reg.data_version,
        },
        "layers": {
            "path_segments": feature_collection(rows(PathSegment)),
            "pois": feature_collection(rows(Poi)),
            "entrances": feature_collection(rows(Entrance)),
            # Inactive demo "live" obstacles are shipped so Demo Mode works offline.
            "obstacles": feature_collection(
                [o for o in rows(Obstacle, active_only=False) if o.active or o.demo_role == "live"]
            ),
            "danger_zones": feature_collection(rows(DangerZone)),
            "safe_zones": feature_collection(rows(SafeZone)),
            "beacons": feature_collection(
                [b for b in rows(Beacon) if b.installation_status in BUNDLE_BEACON_STATUSES]
            ),
            "street_features": feature_collection(
                [
                    f
                    for f in rows(StreetFeature)
                    if f.type in ("traffic_light", "crossing_signals", "crossing_point", "pole", "bench")
                ]
            ),
            "buildings": feature_collection(rows(Building), simplify_m=0.5),
        },
    }


@router.get("/bundle")
def bundle(response: Response, region: str | None = None, db: Session = Depends(get_db)) -> dict:
    data = build_bundle(db, region)
    response.headers["X-Data-Version"] = str(data["region"]["data_version"])
    return data


@router.get("/version")
def version(region: str | None = None, db: Session = Depends(get_db)) -> dict:
    reg = get_region(db, region)
    return {"region": reg.slug, "data_version": reg.data_version}
