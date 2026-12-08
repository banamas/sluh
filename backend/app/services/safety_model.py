"""Safety weighting rules shared by the router and hazard analysis.

The numbers are deliberately explicit so they can be tuned with orientation & mobility specialists.
Costs are expressed in "equivalent metres": a high-severity obstacle next to a 30 m segment makes
that segment cost as much as roughly 200 m of clear sidewalk, so the router accepts detours of
that order to avoid it. Nothing here claims absolute safety: it ranks routes by the data we have.
"""

KIND_FACTOR = {
    "sidewalk": 1.0,
    "footway": 1.0,
    "pedestrian": 0.97,
    "tactile_path": 0.9,
    "ramp": 1.0,
    "path": 1.15,
    "crosswalk": 1.0,
    "stairs": 1.3,
    "road_service": 1.7,
    "road_residential": 1.9,
    "road_main": 8.0,
    "approach": 1.0,
}

# Fixed extra cost per traversal (equivalent metres).
KIND_PENALTY = {
    "stairs": 35.0,
    "road_main": 60.0,
}

CROSSING_PENALTY = {
    "traffic_signals": 12.0,
    "marked": 30.0,
    "zebra": 30.0,
    "uncontrolled": 35.0,
    "unmarked": 60.0,
    None: 35.0,
}

SEVERITY_FACTOR = {"none": 1.0, "low": 1.15, "medium": 1.6, "high": 3.5, "critical": 8.0}
SEVERITY_PENALTY = {"none": 0.0, "low": 4.0, "medium": 25.0, "high": 140.0, "critical": 600.0}
SEVERITY_WEIGHT = {"none": 0, "low": 1, "medium": 3, "high": 8, "critical": 20}

DANGER_ZONE_FACTOR = {"none": 1.0, "low": 1.2, "medium": 1.8, "high": 3.0, "critical": 6.0}
SAFE_ZONE_FACTOR = 0.92

# How close (m) a point/line obstacle must be to a walkway to influence routing on it.
OBSTACLE_INFLUENCE_M = 6.0

# Hazard types that are impassable regardless of severity.
BLOCKING_TYPES = {"closed_passage"}


def crossing_penalty(crossing_type: str | None, has_signals: bool) -> float:
    if has_signals:
        return CROSSING_PENALTY["traffic_signals"]
    return CROSSING_PENALTY.get(crossing_type, CROSSING_PENALTY[None])
