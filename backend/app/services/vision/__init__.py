"""Provider chain: tries configured providers in order and always ends with an explicit DEMO."""

from __future__ import annotations

import logging
from dataclasses import asdict
from functools import lru_cache
from typing import Any

from app.core.config import get_settings
from app.core.errors import AppError
from app.services.vision.anthropic_provider import AnthropicProvider
from app.services.vision.base import DetectedObject, VisionResult, VisionUnavailable
from app.services.vision.phrasing import compose, label_text
from app.services.vision.yolo_provider import YoloxProvider

log = logging.getLogger(__name__)
DEFAULT_YOLO_PATH = get_settings().data_dir / "models" / "yolox_nano.onnx"


class DemoProvider:
    """Deterministic scripted scene for Demo Mode / no-AI setups. Always flagged is_demo."""

    name = "demo"

    def available(self) -> bool:
        return True

    def analyze(self, image_bytes: bytes, lang: str = "ru") -> VisionResult:
        return VisionResult(
            provider="demo",
            model="scripted-demo",
            is_demo=True,
            objects=[
                DetectedObject("construction_barrier", 0.91, "center", "near", True),
                DetectedObject("person", 0.78, "left", "mid", False),
                DetectedObject("door", 0.62, "right", "mid", False),
            ],
            free_path="right",
            notes=["DEMO: сценарный ответ, изображение не анализировалось."],
        )


@lru_cache
def providers() -> dict[str, Any]:
    s = get_settings()
    return {
        "anthropic": AnthropicProvider(
            s.anthropic_api_key, s.anthropic_model, s.anthropic_base_url, s.vision_timeout_s
        ),
        "yolo": YoloxProvider(s.yolo_model_path or DEFAULT_YOLO_PATH),
        "demo": DemoProvider(),
    }


def provider_status() -> dict[str, bool]:
    return {name: p.available() for name, p in providers().items()}


def analyze_image(image_bytes: bytes, lang: str = "ru", demo: bool = False) -> dict[str, Any]:
    # A scripted answer must never reach a real user as if it came from the camera, so "demo"
    # is used only when the client explicitly runs in Demo Mode.
    order = ["demo"] if demo else [p for p in get_settings().vision_provider_list if p in providers() and p != "demo"]
    errors: list[str] = []
    for name in order:
        prov = providers()[name]
        if not prov.available():
            continue
        try:
            result = prov.analyze(image_bytes, lang)
        except VisionUnavailable as exc:
            log.warning("vision provider %s failed: %s", name, exc)
            errors.append(f"{name}: {exc}")
            continue
        except Exception as exc:  # corrupt image etc.
            log.exception("vision provider %s crashed", name)
            errors.append(f"{name}: {exc.__class__.__name__}")
            continue
        speech, warnings = compose(result, lang)
        return {
            "provider": result.provider,
            "model": result.model,
            "is_demo": result.is_demo,
            "speech": speech,
            "warnings": warnings,
            "scene": result.scene,
            "free_path": result.free_path,
            "objects": [{**asdict(o), "label_text": label_text(o.label, lang)} for o in result.objects],
            "latency_ms": result.latency_ms,
            "notes": result.notes + ([f"Резервный провайдер после ошибок: {'; '.join(errors)}"] if errors else []),
        }
    raise AppError(503, "vision_unavailable", "Анализ изображения сейчас недоступен. Попробуйте позже.")
