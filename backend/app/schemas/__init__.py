"""Request/response models. Validation messages are mapped to friendly text by core.errors."""

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

Lang = Literal["ru", "kk", "en"]
Risk = Literal["none", "low", "medium", "high", "critical"]


class LatLon(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)


# --- auth ---------------------------------------------------------------------------------
class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    full_name: str = Field(default="", max_length=255)
    role: Literal["USER", "CAREGIVER"] = "USER"
    phone: str | None = Field(default=None, max_length=32)
    language: Lang = "ru"


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    email: str
    full_name: str
    role: str
    phone: str | None = None
    language: str
    telegram_chat_id: str | None = None
    settings: dict[str, Any] = {}
    is_demo: bool = False
    location_sharing: bool = True
    route_notifications: bool = True


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int
    user: UserOut


class UserUpdate(BaseModel):
    full_name: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=32)
    language: Lang | None = None
    telegram_chat_id: str | None = Field(default=None, max_length=64)
    settings: dict[str, Any] | None = None
    location_sharing: bool | None = None
    route_notifications: bool | None = None


class LocationIn(LatLon):
    accuracy_m: float | None = Field(default=None, ge=0, le=10000)
    heading: float | None = Field(default=None, ge=0, le=360)
    speed_mps: float | None = Field(default=None, ge=0, le=100)
    battery_level: float | None = Field(default=None, ge=0, le=1)
    nav_status: Literal["idle", "navigating", "last_meters", "arrived", "sos"] = "idle"
    route_id: int | None = None
    source: Literal["gps", "demo"] = "gps"
    # When the phone measured this fix. The server stores this time (not the arrival time), so a
    # delayed upload is never shown to helpers as a fresh position.
    fix_at: datetime | None = None
    client_state: Literal["foreground", "background"] | None = None


class PresenceIn(BaseModel):
    client_state: Literal["foreground", "background"]


# --- routing ------------------------------------------------------------------------------
class Destination(BaseModel):
    poi_id: int | None = None
    entrance_id: int | None = None
    lat: float | None = None
    lon: float | None = None
    name: str | None = None


class RouteCalcIn(BaseModel):
    region: str | None = None
    start: LatLon
    destination: Destination
    entrance_preference: Literal["main", "any", "side"] = "main"
    lang: Lang = "ru"
    is_demo: bool = False
    save: bool = True
    start_label: str | None = None


class RouteRecalcIn(BaseModel):
    route_id: int | None = None
    position: LatLon
    destination: Destination | None = None
    reason: Literal["deviation", "obstacle", "manual", "entrance_change"] = "deviation"
    lang: Lang = "ru"
    is_demo: bool = False
    entrance_preference: Literal["main", "any", "side"] = "main"


class RouteEventIn(BaseModel):
    event_type: Literal[
        "route_started",
        "warning",
        "deviation",
        "reroute",
        "beacon",
        "last_meters",
        "arrived",
        "cancelled",
        "gps_lost",
        "low_accuracy",
        "ai_analysis",
        "obstacle_detected",
        "offline",
    ]
    lat: float | None = None
    lon: float | None = None
    payload: dict[str, Any] = {}
    is_demo: bool = False
    occurred_at: datetime | None = None


class RouteTrackIn(BaseModel):
    points: list[LocationIn] = Field(max_length=500)


class RouteFinishIn(BaseModel):
    status: Literal["completed", "cancelled"] = "completed"
    actual_duration_s: float | None = Field(default=None, ge=0)


# --- reports ------------------------------------------------------------------------------
REPORT_TYPES = (
    "construction_barrier",
    "pit",
    "closed_passage",
    "broken_pavement",
    "stairs",
    "pole",
    "height_drop",
    "temporary_barrier",
    "other",
)


class ReportIn(LatLon):
    report_type: str
    comment: str | None = Field(default=None, max_length=1000)
    accuracy_m: float | None = Field(default=None, ge=0, le=10000)
    client_ref: str | None = Field(default=None, max_length=64)
    region: str | None = None

    @field_validator("report_type")
    @classmethod
    def _type(cls, v: str) -> str:
        if v not in REPORT_TYPES:
            raise ValueError("unknown report type")
        return v


class ReportReviewIn(BaseModel):
    decision: Literal["approve", "reject"]
    note: str | None = Field(default=None, max_length=1000)
    risk_level: Risk = "medium"
    warning_radius_m: float = Field(default=20, ge=3, le=200)
    blocks_passage: bool = False
    valid_days: int = Field(default=14, ge=1, le=3650)


# --- SOS ----------------------------------------------------------------------------------
class SosIn(BaseModel):
    lat: float | None = Field(default=None, ge=-90, le=90)
    lon: float | None = Field(default=None, ge=-180, le=180)
    accuracy_m: float | None = None
    heading: float | None = None
    speed_mps: float | None = None
    battery_level: float | None = Field(default=None, ge=0, le=1)
    route_id: int | None = None
    message: str | None = Field(default=None, max_length=500)
    is_demo: bool = False
    fix_at: datetime | None = None
    queued_at: datetime | None = None
    client_ref: str | None = Field(default=None, max_length=64)


class SosUpdateIn(BaseModel):
    status: Literal["acknowledged", "resolved", "cancelled"]


# --- admin --------------------------------------------------------------------------------
class InfraIn(BaseModel):
    """Generic payload for admin-created infrastructure objects. ``geometry`` is GeoJSON."""

    region: str | None = None
    type: str = Field(min_length=1, max_length=48)
    name: str | None = Field(default=None, max_length=255)
    description: str | None = Field(default=None, max_length=2000)
    risk_level: Risk = "none"
    geometry: dict[str, Any]
    active: bool = True
    is_demo: bool = False
    accessibility: dict[str, Any] = {}
    attributes: dict[str, Any] = {}
    verified: bool = False


class InfraPatch(BaseModel):
    type: str | None = Field(default=None, max_length=48)
    name: str | None = Field(default=None, max_length=255)
    description: str | None = Field(default=None, max_length=2000)
    risk_level: Risk | None = None
    geometry: dict[str, Any] | None = None
    active: bool | None = None
    accessibility: dict[str, Any] | None = None
    attributes: dict[str, Any] | None = None
    verified: bool | None = None


class InfraVerify(BaseModel):
    verified: bool


# --- trusted contacts ---------------------------------------------------------------------
class InviteCreateIn(BaseModel):
    relation: str | None = Field(default=None, max_length=64)


class InviteAcceptIn(BaseModel):
    code: str = Field(min_length=6, max_length=24)


class InviteConfirmIn(BaseModel):
    can_view_location: bool = True
    can_view_routes: bool = True
    notify_routes: bool = True
    relation: str | None = Field(default=None, max_length=64)


class ContactPatchIn(BaseModel):
    can_view_location: bool | None = None
    can_view_routes: bool | None = None
    notify_routes: bool | None = None
    relation: str | None = Field(default=None, max_length=64)


class PushTokenIn(BaseModel):
    token: str = Field(min_length=10, max_length=255)
    platform: Literal["android", "ios", "web", "unknown"] = "unknown"
    device_name: str | None = Field(default=None, max_length=128)


class PushTokenDel(BaseModel):
    token: str = Field(min_length=10, max_length=255)
