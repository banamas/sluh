from datetime import datetime

from geoalchemy2 import Geometry
from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base, TimestampMixin

ROLES = ("USER", "CAREGIVER", "ADMIN")


class Region(TimestampMixin, Base):
    """A coverage area (pilot zone, whole city, province...). Nothing city-specific is hardcoded:
    a new city is a new row plus its data files."""

    __tablename__ = "regions"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    slug: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(255))
    name_kk: Mapped[str | None] = mapped_column(String(255))
    name_en: Mapped[str | None] = mapped_column(String(255))
    city: Mapped[str] = mapped_column(String(128))
    country: Mapped[str] = mapped_column(String(2), default="KZ")
    timezone: Mapped[str] = mapped_column(String(64), default="Asia/Almaty")
    default_language: Mapped[str] = mapped_column(String(5), default="ru")
    is_pilot: Mapped[bool] = mapped_column(Boolean, default=True)
    bbox = mapped_column(Geometry("POLYGON", srid=4326), nullable=False)
    # Exact coverage polygon (may be non-rectangular). ``bbox`` stays its bounding rectangle.
    boundary = mapped_column(Geometry("GEOMETRY", srid=4326))
    center = mapped_column(Geometry("POINT", srid=4326), nullable=False)
    config: Mapped[dict] = mapped_column(JSONB, default=dict, server_default="{}")
    attribution: Mapped[str | None] = mapped_column(String(512))
    data_version: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    dataset_version: Mapped[str | None] = mapped_column(String(64))
    # Snapshot time of the newest source extract (not the import time).
    data_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class User(TimestampMixin, Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    full_name: Mapped[str] = mapped_column(String(255), default="")
    role: Mapped[str] = mapped_column(String(16), default="USER", index=True)
    phone: Mapped[str | None] = mapped_column(String(32))
    language: Mapped[str] = mapped_column(String(5), default="ru")
    telegram_chat_id: Mapped[str | None] = mapped_column(String(64))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)
    settings: Mapped[dict] = mapped_column(JSONB, default=dict, server_default="{}")

    # Live status shared with caregivers.
    last_location = mapped_column(Geometry("POINT", srid=4326))
    last_location_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_accuracy_m: Mapped[float | None] = mapped_column(Float)
    last_heading: Mapped[float | None] = mapped_column(Float)
    last_speed_mps: Mapped[float | None] = mapped_column(Float)
    battery_level: Mapped[float | None] = mapped_column(Float)
    nav_status: Mapped[str] = mapped_column(String(24), default="idle")
    active_route_id: Mapped[int | None] = mapped_column(Integer)
    location_source: Mapped[str | None] = mapped_column(String(16))
    # "foreground" | "background" — tells the helper whether updates can be expected right now.
    client_state: Mapped[str | None] = mapped_column(String(16))

    # Privacy switches owned by the assisted user (apply to every trusted contact at once).
    location_sharing: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    route_notifications: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")


class Caregiver(TimestampMixin, Base):
    """Active link "trusted contact (helper) -> assisted user".

    Created only through the two-sided invite flow (TrustedInvite): the user invites, the helper
    accepts the code, the user confirms and chooses what is shared. Either side can remove it."""

    __tablename__ = "caregivers"
    __table_args__ = (UniqueConstraint("caregiver_id", "user_id", name="uq_caregiver_user"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    caregiver_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    relation: Mapped[str | None] = mapped_column(String(64))
    can_view_location: Mapped[bool] = mapped_column(Boolean, default=True)
    can_view_routes: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    notify_routes: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    notify_sos: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    invite_id: Mapped[int | None] = mapped_column(Integer)

    caregiver: Mapped[User] = relationship(foreign_keys=[caregiver_id])
    user: Mapped[User] = relationship(foreign_keys=[user_id])
