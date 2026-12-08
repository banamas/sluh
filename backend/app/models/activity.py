from datetime import datetime

from geoalchemy2 import Geometry
from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin


class Report(TimestampMixin, Base):
    """A hazard reported by a user from the street. Becomes an obstacle once an admin approves it."""

    __tablename__ = "reports"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    region_id: Mapped[int | None] = mapped_column(ForeignKey("regions.id", ondelete="SET NULL"), index=True)
    geom = mapped_column(Geometry("POINT", srid=4326, spatial_index=True), nullable=False)
    accuracy_m: Mapped[float | None] = mapped_column(Float)
    report_type: Mapped[str] = mapped_column(String(48))
    comment: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16), default="pending", index=True)
    reviewed_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    review_note: Mapped[str | None] = mapped_column(Text)
    obstacle_id: Mapped[int | None] = mapped_column(Integer)
    client_ref: Mapped[str | None] = mapped_column(String(64), index=True)
    reported_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class SosEvent(TimestampMixin, Base):
    __tablename__ = "sos_events"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    geom = mapped_column(Geometry("POINT", srid=4326), nullable=True)
    accuracy_m: Mapped[float | None] = mapped_column(Float)
    heading: Mapped[float | None] = mapped_column(Float)
    speed_mps: Mapped[float | None] = mapped_column(Float)
    battery_level: Mapped[float | None] = mapped_column(Float)
    route_id: Mapped[int | None] = mapped_column(Integer)
    message: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16), default="active", index=True)
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)
    # Delivery report per channel; nothing is called "delivered" unless that channel confirmed it.
    notified: Mapped[dict] = mapped_column(JSONB, default=dict, server_default="{}")
    # When the coordinates were measured on the phone (may be earlier than created_at).
    fix_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Set when the alert was queued on the phone without internet and sent later.
    queued_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    client_ref: Mapped[str | None] = mapped_column(String(64), index=True)
    acknowledged_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Route(TimestampMixin, Base):
    """One navigation session: planned geometry plus what actually happened (history & stats)."""

    __tablename__ = "routes"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    region_id: Mapped[int | None] = mapped_column(ForeignKey("regions.id", ondelete="SET NULL"))
    start_geom = mapped_column(Geometry("POINT", srid=4326), nullable=False)
    dest_geom = mapped_column(Geometry("POINT", srid=4326), nullable=False)
    geometry = mapped_column(Geometry("LINESTRING", srid=4326))
    start_label: Mapped[str | None] = mapped_column(String(255))
    destination_name: Mapped[str | None] = mapped_column(String(255))
    destination_poi_id: Mapped[int | None] = mapped_column(Integer)
    entrance_id: Mapped[int | None] = mapped_column(Integer)
    distance_m: Mapped[float] = mapped_column(Float, default=0)
    shortest_distance_m: Mapped[float | None] = mapped_column(Float)
    estimated_duration_s: Mapped[float] = mapped_column(Float, default=0)
    risk_score: Mapped[float] = mapped_column(Float, default=0)
    safer_alternative_chosen: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[str] = mapped_column(String(16), default="planned", index=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deviations_count: Mapped[int] = mapped_column(Integer, default=0)
    warnings_count: Mapped[int] = mapped_column(Integer, default=0)
    reroutes_count: Mapped[int] = mapped_column(Integer, default=0)
    parent_route_id: Mapped[int | None] = mapped_column(Integer)
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)
    summary: Mapped[dict] = mapped_column(JSONB, default=dict, server_default="{}")


class RoutePoint(Base):
    __tablename__ = "route_points"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    route_id: Mapped[int] = mapped_column(ForeignKey("routes.id", ondelete="CASCADE"), index=True)
    seq: Mapped[int] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(String(16), default="track")
    geom = mapped_column(Geometry("POINT", srid=4326), nullable=False)
    accuracy_m: Mapped[float | None] = mapped_column(Float)
    recorded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class NavigationEvent(Base):
    """route_started, warning, deviation, reroute, beacon, last_meters, arrived, cancelled,
    gps_lost, low_accuracy, ai_analysis, obstacle_detected, sos."""

    __tablename__ = "navigation_events"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    route_id: Mapped[int | None] = mapped_column(ForeignKey("routes.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    event_type: Mapped[str] = mapped_column(String(32), index=True)
    geom = mapped_column(Geometry("POINT", srid=4326))
    payload: Mapped[dict] = mapped_column(JSONB, default=dict, server_default="{}")
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
