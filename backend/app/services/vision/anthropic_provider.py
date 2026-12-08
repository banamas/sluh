"""Scene understanding through Claude's vision API (requires ANTHROPIC_API_KEY).

The model is asked for strict JSON with per-object confidence. These confidences are the model's
own estimates (not calibrated probabilities), so phrasing stays cautious either way.
"""

from __future__ import annotations

import base64
import io
import json
import re
import time

import httpx
from PIL import Image

from app.services.vision.base import DetectedObject, VisionResult, VisionUnavailable

PROMPT = """You assist a blind pedestrian. Analyse this photo taken from chest height, facing forward.
Return ONLY compact JSON, no prose:
{"objects":[{"label":"<one of: person, bicycle, car, scooter, dog, pole, bench, stairs_up, stairs_down, curb, door, entrance, construction_barrier, fence, pit, puddle, ice, broken_pavement, crosswalk, traffic_light, wall, vehicle_barrier, tree, sign, other>","confidence":0.0-1.0,"position":"left|center|right","distance":"near|mid|far","hazard":true|false}],
 "free_path":"left|center|right|none|unknown",
 "scene":"<one short sentence in %(lang_name)s describing what is directly ahead, max 18 words>"}
Rules: list at most 6 objects, nearest and most relevant to walking first. "near" means within ~3 m.
Do not guess text you cannot read. If unsure, lower the confidence instead of inventing objects."""

LANG_NAMES = {"ru": "Russian", "kk": "Kazakh", "en": "English"}


class AnthropicProvider:
    name = "anthropic"

    def __init__(self, api_key: str | None, model: str, base_url: str, timeout: float):
        self.api_key = api_key
        self.model = model
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    def available(self) -> bool:
        return bool(self.api_key)

    def analyze(self, image_bytes: bytes, lang: str = "ru") -> VisionResult:
        if not self.api_key:
            raise VisionUnavailable("ANTHROPIC_API_KEY is not set")
        t0 = time.monotonic()
        jpeg = _downscale(image_bytes)
        body = {
            "model": self.model,
            "max_tokens": 600,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "image",
                            "source": {
                                "type": "base64",
                                "media_type": "image/jpeg",
                                "data": base64.b64encode(jpeg).decode(),
                            },
                        },
                        {"type": "text", "text": PROMPT % {"lang_name": LANG_NAMES.get(lang, "Russian")}},
                    ],
                }
            ],
        }
        headers = {"x-api-key": self.api_key, "anthropic-version": "2023-06-01", "content-type": "application/json"}
        try:
            resp = httpx.post(f"{self.base_url}/v1/messages", json=body, headers=headers, timeout=self.timeout)
        except httpx.HTTPError as exc:
            raise VisionUnavailable(f"network error: {exc}") from exc
        if resp.status_code != 200:
            raise VisionUnavailable(f"API status {resp.status_code}: {resp.text[:200]}")
        text = "".join(block.get("text", "") for block in resp.json().get("content", []) if block.get("type") == "text")
        data = _parse_json(text)
        objects = []
        for o in data.get("objects", [])[:6]:
            try:
                objects.append(
                    DetectedObject(
                        label=str(o.get("label", "other")),
                        confidence=max(0.0, min(1.0, float(o.get("confidence", 0.5)))),
                        position=o.get("position", "center")
                        if o.get("position") in ("left", "center", "right")
                        else "center",
                        distance=o.get("distance", "unknown")
                        if o.get("distance") in ("near", "mid", "far")
                        else "unknown",
                        hazard=bool(o.get("hazard", False)),
                    )
                )
            except (TypeError, ValueError):
                continue
        free = data.get("free_path")
        return VisionResult(
            provider=self.name,
            model=self.model,
            is_demo=False,
            objects=objects,
            scene=(data.get("scene") or None),
            free_path=free if free in ("left", "center", "right", "none") else None,
            latency_ms=int((time.monotonic() - t0) * 1000),
            notes=["Уверенность — оценка языковой модели, не откалиброванная вероятность."],
        )


def _downscale(image_bytes: bytes, max_side: int = 1024) -> bytes:
    img = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    img.thumbnail((max_side, max_side))
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=80)
    return buf.getvalue()


def _parse_json(text: str) -> dict:
    match = re.search(r"\{.*\}", text, re.S)
    if not match:
        raise VisionUnavailable("model returned no JSON")
    try:
        return json.loads(match.group(0))
    except json.JSONDecodeError as exc:
        raise VisionUnavailable("model returned invalid JSON") from exc
