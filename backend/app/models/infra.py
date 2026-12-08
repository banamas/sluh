"""Urban infrastructure layer.

Every infrastructure object shares the same core attributes (InfraMixin): id, geometry, type,
description, risk level, data source, update time, activity flag and accessibility properties.
Pedestrian network pieces (Road / Sidewalk / Crosswalk / Stair / Ramp / TactilePath) live in
``path_segments`` and are distinguished by ``kind``; street furniture and landmarks
(TrafficLight / Pole / Bench / BusStop marker / tactile tiles) live in ``street_features``.
"""

from datetime import datetime

from geoalchemy2 import Geometry
from sqlalchemy import (
    ARRAY,
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, declared_attr, mapped_column, relationship

from app.db.base import Base, TimestampMixin

RISK_LEVELS = ("none", "low", "medium", "high", "critical")


class InfraMixin(TimestampMixin):
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    type: Mapped[str] = mapped_column(String(48), index=True)
    name: Mapped[str | None] = mapped_column(String(255))
    description: Mapped[str | None] = mapped_column(Text)
    risk_level: Mapped[str] = mapped_column(String(16), default="none", server_default="none")
    source: Mapped[str] = mapped_column(String(32), default="admin", server_default="admin")
    source_ref: Mapped[str | None] = mapped_column(String(64))
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true", index=True)
    accessibility: Mapped[dict] = mapped_column(JSONB, default=dict, server_default="{}")
    # Set only when someone checked the object on site. Ordinary map data (OSM) stays NULL, so
    # "objects on the map" and "objects verified for accessibility" are never mixed up.
    last_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    verified_by: Mapped[int | None] = mapped_column(Integer)

    @declared_attr
    def region_id(cls) -> Mapped[int]:  # noqa: N805
        return mapped_column(ForeignKey("regions.id", ondelete="CASCADE"), index=True)

    @declared_attr.directive
    def __table_args__(cls):  # noqa: N805
        return (CheckConstraint(f"risk_level IN {RISK_LEVELS}", name=f"ck_{cls.__tablename__}_risk"),)


class Building(InfraMixin, Base):
    __tablename__ = "buildings"
    geom = mapped_column(Geometry("MULTIPOLYGON", srid=4326, spatial_index=True), nullable=False)
    address: Mapped[str | None] = mapped_column(String(255))
    levels: Mapped[int | None] = mapped_column(Integer)

    entrances: Mapped[list["Entrance"]] = relationship(back_populates="building")


class Entrance(InfraMixin, Base):
    """A door the user can be guided to. Stored separately from the building on purpose."""

    __tablename__ = "entrances"
    geom = mapped_column(Geometry("POINT", srid=4326, spatial_index=True), nullable=False)
    building_id: Mapped[int | None] = mapped_column(ForeignKey("buildings.id", ondelete="SET NULL"), index=True)
    poi_id: Mapped[int | None] = mapped_column(ForeignKey("pois.id", ondelete="SET NULL"), index=True)
    entrance_type: Mapped[str] = mapped_column(String(24), default="main", server_default="main")
    is_primary: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # Compass bearing (deg) a person faces when standing in front of the door, if surveyed.
    facing_bearing: Mapped[float | None] = mapped_column(Float)

    building: Mapped[Building | None] = relationship(back_populates="entrances")


class Poi(InfraMixin, Base):
    __tablename__ = "pois"
    geom = mapped_column(Geometry("POINT", srid=4326, spatial_index=True), nullable=False)
    category: Mapped[str] = mapped_column(String(48), index=True)
    name_kk: Mapped[str | None] = mapped_column(String(255))
    name_en: Mapped[str | None] = mapped_column(String(255))
    aliases: Mapped[list[str]] = mapped_column(ARRAY(String), default=list, server_default="{}")
    address: Mapped[str | None] = mapped_column(String(255))
    building_id: Mapped[int | None] = mapped_column(ForeignKey("buildings.id", ondelete="SET NULL"))
    opening_hours: Mapped[str | None] = mapped_column(String(255))


class PathSegment(InfraMixin, Base):
    """Walkable network: sidewalk, footway, crosswalk, stairs, ramp, tactile_path, pedestrian,
    road_service, road_residential, road_main. ``type`` holds the kind."""

    __tablename__ = "path_segments"
    geom = mapped_column(Geometry("LINESTRING", srid=4326, spatial_index=True), nullable=False)
    street_name: Mapped[str | None] = mapped_column(String(255))
    surface: Mapped[str | None] = mapped_column(String(32))
    width_m: Mapped[float | None] = mapped_column(Float)
    lit: Mapped[bool | None] = mapped_column(Boolean)
    tactile_paving: Mapped[bool | None] = mapped_column(Boolean)
    crossing_type: Mapped[str | None] = mapped_column(String(32))
    has_traffic_signals: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    incline: Mapped[str | None] = mapped_column(String(16))
    osm_way_id: Mapped[int | None] = mapped_column(BigInteger, index=True)


class StreetFeature(InfraMixin, Base):
    """Point landmarks/furniture: traffic_light, pole, bench, bus_stop_sign, tactile_tile, kerb."""

    __tablename__ = "street_features"
    geom = mapped_column(Geometry("POINT", srid=4326, spatial_index=True), nullable=False)
    osm_node_id: Mapped[int | None] = mapped_column(BigInteger, index=True)


class Obstacle(InfraMixin, Base):
    """Hazards that affect routing and trigger voice warnings.

    ``type`` examples: construction_barrier, pit, broken_pavement, stairs, height_drop,
    temporary_barrier, closed_passage, pole, no_sidewalk, dangerous_road, intersection, other.
    """

    __tablename__ = "obstacles"
    geom = mapped_column(Geometry("GEOMETRY", srid=4326, spatial_index=True), nullable=False)
    warning_radius_m: Mapped[float] = mapped_column(Float, default=20, server_default="20")
    blocks_passage: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    voice_warning: Mapped[str | None] = mapped_column(Text)
    voice_warning_kk: Mapped[str | None] = mapped_column(Text)
    voice_warning_en: Mapped[str | None] = mapped_column(Text)
    valid_from: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    valid_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    report_id: Mapped[int | None] = mapped_column(ForeignKey("reports.id", ondelete="SET NULL"))
    # Demo Mode only: "live" obstacles start inactive and are switched on during the scripted demo
    # to show real-time rerouting. Always paired with is_demo=true.
    demo_role: Mapped[str | None] = mapped_column(String(16))


class DangerZone(InfraMixin, Base):
    __tablename__ = "danger_zones"
    geom = mapped_column(Geometry("POLYGON", srid=4326, spatial_index=True), nullable=False)
    warning_radius_m: Mapped[float] = mapped_column(Float, default=15, server_default="15")
    voice_warning: Mapped[str | None] = mapped_column(Text)
    valid_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class SafeZone(InfraMixin, Base):
    __tablename__ = "safe_zones"
    geom = mapped_column(Geometry("POLYGON", srid=4326, spatial_index=True), nullable=False)


# Life cycle of a real site: planned → map_checked (placement reviewed on the map by a person) →
# installed (transmitter mounted) → verified (checked on site). virtual_demo never becomes physical.
BEACON_STATUSES = ("planned", "map_checked", "virtual_demo", "installed", "verified", "inactive")
# Statuses that correspond to a physical radio transmitter that must be identifiable over BLE.
PHYSICAL_BEACON_STATUSES = ("installed", "verified")
BEACON_TYPES = ("ibeacon", "eddystone", "virtual")


class Beacon(InfraMixin, Base):
    """Beacon registry.

    Only ``installed`` / ``verified`` rows are physical BLE transmitters (UUID/major/minor are then
    mandatory). ``virtual_demo`` beacons exist only in software and fire only in Demo Mode;
    ``planned`` and ``map_checked`` rows are installation sites (proposed / reviewed on the map)
    and never fire at all."""

    __tablename__ = "beacons"

    @declared_attr.directive
    def __table_args__(cls):  # noqa: N805
        return (
            CheckConstraint(f"risk_level IN {RISK_LEVELS}", name="ck_beacons_risk"),
            CheckConstraint(f"installation_status IN {BEACON_STATUSES}", name="ck_beacons_status"),
            CheckConstraint(
                f"installation_status NOT IN {PHYSICAL_BEACON_STATUSES} "
                "OR (uuid IS NOT NULL AND major IS NOT NULL AND minor IS NOT NULL)",
                name="ck_beacons_physical_ids",
            ),
        )

    geom = mapped_column(Geometry("POINT", srid=4326, spatial_index=True), nullable=False)
    beacon_type: Mapped[str] = mapped_column(String(16), default="ibeacon", server_default="ibeacon")
    installation_status: Mapped[str] = mapped_column(
        String(16), default="installed", server_default="installed", index=True
    )
    confidence: Mapped[float | None] = mapped_column(Float)
    uuid: Mapped[str | None] = mapped_column(String(36), index=True)
    major: Mapped[int | None] = mapped_column(Integer)
    minor: Mapped[int | None] = mapped_column(Integer)
    tx_power: Mapped[int] = mapped_column(Integer, default=-59, server_default="-59")
    zone: Mapped[str | None] = mapped_column(String(64))
    purpose: Mapped[str] = mapped_column(String(32), default="landmark", server_default="landmark")
    entrance_id: Mapped[int | None] = mapped_column(ForeignKey("entrances.id", ondelete="SET NULL"))
    poi_id: Mapped[int | None] = mapped_column(ForeignKey("pois.id", ondelete="SET NULL"))
    announcement: Mapped[str | None] = mapped_column(Text)
    announcement_kk: Mapped[str | None] = mapped_column(Text)
    announcement_en: Mapped[str | None] = mapped_column(Text)
