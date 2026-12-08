from app.db.base import Base
from app.models.activity import NavigationEvent, Report, Route, RoutePoint, SosEvent
from app.models.core import ROLES, Caregiver, Region, User
from app.models.infra import (
    BEACON_STATUSES,
    BEACON_TYPES,
    PHYSICAL_BEACON_STATUSES,
    RISK_LEVELS,
    Beacon,
    Building,
    DangerZone,
    Entrance,
    Obstacle,
    PathSegment,
    Poi,
    SafeZone,
    StreetFeature,
)
from app.models.trust import INVITE_STATUSES, LocationPoint, Notification, PushToken, TrustedInvite

INFRA_MODELS = {
    "buildings": Building,
    "entrances": Entrance,
    "pois": Poi,
    "path_segments": PathSegment,
    "street_features": StreetFeature,
    "obstacles": Obstacle,
    "danger_zones": DangerZone,
    "safe_zones": SafeZone,
    "beacons": Beacon,
}

__all__ = [
    "BEACON_STATUSES",
    "BEACON_TYPES",
    "Base",
    "Beacon",
    "Building",
    "Caregiver",
    "DangerZone",
    "Entrance",
    "INFRA_MODELS",
    "INVITE_STATUSES",
    "LocationPoint",
    "NavigationEvent",
    "Notification",
    "Obstacle",
    "PHYSICAL_BEACON_STATUSES",
    "PathSegment",
    "Poi",
    "PushToken",
    "RISK_LEVELS",
    "ROLES",
    "Region",
    "Report",
    "Route",
    "RoutePoint",
    "SafeZone",
    "SosEvent",
    "StreetFeature",
    "TrustedInvite",
    "User",
]
