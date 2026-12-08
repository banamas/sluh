from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Query
from geoalchemy2 import Geography
from geoalchemy2.shape import to_shape
from shapely.geometry import mapping
from sqlalchemy import case, cast, func, or_, select
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.db.session import get_db
from app.models import INFRA_MODELS, Beacon, Building, Entrance, Obstacle, PathSegment, Poi, Region, StreetFeature
from app.services.geo import bearing_deg, haversine_m
from app.services.region_data import feature_collection, get_region, in_coverage
from app.services.vocabulary import category_for

router = APIRouter(prefix="/map", tags=["map"])


def _pt(lon: float, lat: float):
    return func.ST_SetSRID(func.ST_MakePoint(lon, lat), 4326)


def _within(model, lon: float, lat: float, radius: float):
    return func.ST_DWithin(cast(model.geom, Geography), cast(_pt(lon, lat), Geography), radius)


def _dist(model, lon: float, lat: float):
    return func.ST_Distance(cast(model.geom, Geography), cast(_pt(lon, lat), Geography))


@router.get("/regions")
def regions(db: Session = Depends(get_db)) -> list[dict]:
    out = []
    for r in db.scalars(select(Region).order_by(Region.id)):
        c = to_shape(r.center)
        out.append(
            {
                "slug": r.slug,
                "name": r.name,
                "name_kk": r.name_kk,
                "name_en": r.name_en,
                "city": r.city,
                "is_pilot": r.is_pilot,
                "center": [c.x, c.y],
                "bbox": list(to_shape(r.bbox).bounds),
                "boundary": mapping(to_shape(r.boundary)) if r.boundary is not None else None,
                "dataset_version": r.dataset_version,
                "data_updated_at": r.data_updated_at.isoformat() if r.data_updated_at else None,
                "data_version": r.data_version,
                "attribution": r.attribution,
                "config": {k: v for k, v in (r.config or {}).items() if k != "coverage"},
            }
        )
    return out


@router.get("/nearby")
def nearby(
    lat: float,
    lon: float,
    radius: float = Query(150, ge=5, le=1000),
    region: str | None = None,
    limit: int = Query(20, le=100),
    db: Session = Depends(get_db),
) -> dict:
    """Objects around a point with distance and absolute bearing, nearest first."""
    reg = get_region(db, region)
    items = []
    for layer, model in (
        ("poi", Poi),
        ("entrance", Entrance),
        ("obstacle", Obstacle),
        ("beacon", Beacon),
        ("street_feature", StreetFeature),
    ):
        q = select(model).where(model.region_id == reg.id, model.active.is_(True), _within(model, lon, lat, radius))
        if model is StreetFeature:
            q = q.where(StreetFeature.type.in_(("traffic_light", "crossing_signals", "bench", "pole")))
        for row in db.scalars(q):
            g = to_shape(row.geom)
            p = g if g.geom_type == "Point" else g.centroid
            items.append(
                {
                    "layer": layer,
                    "id": row.id,
                    "type": row.type,
                    "category": getattr(row, "category", None),
                    "name": row.name,
                    "risk_level": row.risk_level,
                    "is_demo": row.is_demo,
                    "lat": p.y,
                    "lon": p.x,
                    "distance_m": round(haversine_m(lon, lat, p.x, p.y), 1),
                    "bearing": round(bearing_deg(lon, lat, p.x, p.y)),
                }
            )
    items.sort(key=lambda i: i["distance_m"])
    return {"lat": lat, "lon": lon, "radius_m": radius, "items": items[:limit]}


@router.get("/where")
def where_am_i(lat: float, lon: float, region: str | None = None, db: Session = Depends(get_db)) -> dict:
    """Plain-language position: nearest named street, building address and landmark."""
    reg = get_region(db, region)
    street = db.execute(
        select(PathSegment.street_name, _dist(PathSegment, lon, lat).label("d"))
        .where(
            PathSegment.region_id == reg.id, PathSegment.street_name.is_not(None), _within(PathSegment, lon, lat, 60)
        )
        .order_by("d")
        .limit(1)
    ).first()
    building = db.execute(
        select(Building.address, Building.name, _dist(Building, lon, lat).label("d"))
        .where(Building.region_id == reg.id, Building.address.is_not(None), _within(Building, lon, lat, 40))
        .order_by("d")
        .limit(1)
    ).first()
    landmark = db.execute(
        select(Poi.name, Poi.category, _dist(Poi, lon, lat).label("d"))
        .where(Poi.region_id == reg.id, Poi.active.is_(True), _within(Poi, lon, lat, 120))
        .order_by("d")
        .limit(1)
    ).first()
    in_zone = in_coverage(db, reg, lon, lat)
    return {
        "in_coverage": bool(in_zone),
        "street": street.street_name if street else None,
        "street_distance_m": round(street.d, 1) if street else None,
        "address": building.address if building else None,
        "building_name": building.name if building else None,
        "landmark": {"name": landmark.name, "category": landmark.category, "distance_m": round(landmark.d, 1)}
        if landmark
        else None,
    }


@router.get("/search")
def search(
    q: str = Query(min_length=2, max_length=100),
    lat: float | None = None,
    lon: float | None = None,
    category: str | None = None,
    region: str | None = None,
    limit: int = Query(10, le=50),
    db: Session = Depends(get_db),
) -> list[dict]:
    """Fuzzy POI search (trigram on name + alias match), nearest first when a position is known."""
    reg = get_region(db, region)
    ql = q.lower().strip()
    haystack = func.lower(
        func.concat_ws(" ", Poi.name, Poi.name_kk, Poi.name_en, func.array_to_string(Poi.aliases, " "))
    )
    sim = func.greatest(
        func.word_similarity(ql, haystack), func.similarity(func.lower(func.coalesce(Poi.name, "")), ql)
    )
    score = func.greatest(sim, case((Poi.category == ql, 0.6), else_=0.0))
    wanted_cat = category_for(ql)
    query = select(Poi, (score + case((haystack.contains(ql), 0.2), else_=0.0)).label("sim")).where(
        Poi.region_id == reg.id,
        Poi.active.is_(True),
        or_(sim > 0.45, haystack.contains(ql), Poi.category == ql, Poi.category == (wanted_cat or "__none__")),
    )
    if category:
        query = query.where(Poi.category == category)
    rows = db.execute(query.limit(200)).all()
    out = []
    for poi, s in rows:
        p = to_shape(poi.geom)
        d = haversine_m(lon, lat, p.x, p.y) if lat is not None and lon is not None else None
        exact = ql == (poi.name or "").lower() or ql in [a.lower() for a in (poi.aliases or [])]
        out.append(
            {
                "id": poi.id,
                "name": poi.name,
                "name_kk": poi.name_kk,
                "category": poi.category,
                "address": poi.address,
                "lat": p.y,
                "lon": p.x,
                "score": round(float(s or 0) + (0.5 if exact else 0), 3),
                "distance_m": round(d, 1) if d is not None else None,
                "is_demo": poi.is_demo,
            }
        )
    wanted = category_for(ql)
    if wanted:
        # "аптека" means "the nearest pharmacy", not "something whose name sounds like it".
        for r in out:
            if r["category"] == wanted:
                r["score"] = round(r["score"] + 1.0, 3)
        out.sort(
            key=lambda r: (r["category"] != wanted, r["distance_m"] if r["distance_m"] is not None else 0, -r["score"])
        )
    else:
        out.sort(key=lambda r: (-r["score"], r["distance_m"] or 0))
    return out[:limit]


@router.get("/obstacles")
def obstacles(
    region: str | None = None,
    since: datetime | None = None,
    include_inactive: bool = False,
    db: Session = Depends(get_db),
) -> dict:
    """Obstacles as GeoJSON. ``since`` lets a navigating client poll only for changes."""
    reg = get_region(db, region)
    q = select(Obstacle).where(Obstacle.region_id == reg.id)
    if since:
        q = q.where(Obstacle.updated_at > since)
        include_inactive = True  # deactivations matter to the client too
    if not include_inactive:
        now = datetime.now(UTC)
        q = q.where(Obstacle.active.is_(True), or_(Obstacle.valid_until.is_(None), Obstacle.valid_until > now))
    fc = feature_collection(list(db.scalars(q)))
    fc["server_time"] = datetime.now(UTC).isoformat()
    return fc


@router.get("/entrances")
def entrances(
    region: str | None = None, poi_id: int | None = None, building_id: int | None = None, db: Session = Depends(get_db)
) -> dict:
    reg = get_region(db, region)
    q = select(Entrance).where(Entrance.region_id == reg.id, Entrance.active.is_(True))
    if poi_id:
        q = q.where(Entrance.poi_id == poi_id)
    if building_id:
        q = q.where(Entrance.building_id == building_id)
    return feature_collection(list(db.scalars(q)))


@router.get("/beacons")
def beacons(region: str | None = None, include_planned: bool = False, db: Session = Depends(get_db)) -> dict:
    """Beacons for clients. Planned sites are excluded unless asked for: they are not transmitters."""
    reg = get_region(db, region)
    q = select(Beacon).where(Beacon.region_id == reg.id, Beacon.active.is_(True))
    if not include_planned:
        q = q.where(Beacon.installation_status.not_in(("planned", "map_checked")))
    return feature_collection(list(db.scalars(q)))


@router.get("/layers/{layer}")
def layer(layer: str, region: str | None = None, db: Session = Depends(get_db)) -> dict:
    model = INFRA_MODELS.get(layer)
    if model is None:
        raise AppError(404, "unknown_layer", "Такого слоя карты нет.")
    reg = get_region(db, region)
    return feature_collection(list(db.scalars(select(model).where(model.region_id == reg.id, model.active.is_(True)))))
