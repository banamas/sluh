"""AI context module: independent of the navigation engine.

Providers return detections with a confidence score; ``phrasing`` turns them into cautious speech.
No provider result is presented as a guaranteed fact.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol


@dataclass
class DetectedObject:
    label: str  # canonical English key, e.g. "person", "construction_barrier", "stairs"
    confidence: float
    position: str = "center"  # left | center | right
    distance: str = "unknown"  # near | mid | far | unknown
    hazard: bool = False
    box: list[float] | None = None  # normalized [x1, y1, x2, y2]


@dataclass
class VisionResult:
    provider: str
    model: str
    is_demo: bool
    objects: list[DetectedObject] = field(default_factory=list)
    scene: str | None = None  # short free-text scene description (LLM providers only)
    free_path: str | None = None  # left | center | right | none | None (unknown)
    latency_ms: int = 0
    notes: list[str] = field(default_factory=list)


class VisionProvider(Protocol):
    name: str

    def available(self) -> bool: ...

    def analyze(self, image_bytes: bytes, lang: str) -> VisionResult: ...


class VisionUnavailable(Exception):
    pass
