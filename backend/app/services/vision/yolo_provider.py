"""On-premise object detection with YOLOX-nano (Apache-2.0) via onnxruntime.

No API key and no image leaves the server. Detects the 80 COCO classes (people, bicycles, cars,
benches, traffic lights...). It cannot recognise stairs, doors or construction barriers — those
come from the LLM provider when configured. Download the model with
``python -m app.scripts.download_models``.
"""

from __future__ import annotations

import io
import time
from pathlib import Path

import numpy as np
from PIL import Image

from app.services.vision.base import DetectedObject, VisionResult, VisionUnavailable

COCO = [
    "person",
    "bicycle",
    "car",
    "motorcycle",
    "airplane",
    "bus",
    "train",
    "truck",
    "boat",
    "traffic light",
    "fire hydrant",
    "stop sign",
    "parking meter",
    "bench",
    "bird",
    "cat",
    "dog",
    "horse",
    "sheep",
    "cow",
    "elephant",
    "bear",
    "zebra",
    "giraffe",
    "backpack",
    "umbrella",
    "handbag",
    "tie",
    "suitcase",
    "frisbee",
    "skis",
    "snowboard",
    "sports ball",
    "kite",
    "baseball bat",
    "baseball glove",
    "skateboard",
    "surfboard",
    "tennis racket",
    "bottle",
    "wine glass",
    "cup",
    "fork",
    "knife",
    "spoon",
    "bowl",
    "banana",
    "apple",
    "sandwich",
    "orange",
    "broccoli",
    "carrot",
    "hot dog",
    "pizza",
    "donut",
    "cake",
    "chair",
    "couch",
    "potted plant",
    "bed",
    "dining table",
    "toilet",
    "tv",
    "laptop",
    "mouse",
    "remote",
    "keyboard",
    "cell phone",
    "microwave",
    "oven",
    "toaster",
    "sink",
    "refrigerator",
    "book",
    "clock",
    "vase",
    "scissors",
    "teddy bear",
    "hair drier",
    "toothbrush",
]

# Classes relevant for a pedestrian; the rest are ignored to keep speech short.
RELEVANT = {
    "person": False,
    "bicycle": True,
    "car": True,
    "motorcycle": True,
    "bus": True,
    "truck": True,
    "traffic light": False,
    "fire hydrant": True,
    "stop sign": False,
    "parking meter": True,
    "bench": True,
    "dog": False,
    "chair": True,
    "potted plant": True,
    "suitcase": True,
    "skateboard": True,
    "dining table": True,
}

INPUT = 416
STRIDES = (8, 16, 32)


class YoloxProvider:
    name = "yolo"

    def __init__(self, model_path: Path | None):
        self.model_path = model_path
        self._session = None
        self._grids: np.ndarray | None = None
        self._strides: np.ndarray | None = None

    def available(self) -> bool:
        if not self.model_path or not Path(self.model_path).exists():
            return False
        try:
            import onnxruntime  # noqa: F401
        except ImportError:
            return False
        return True

    def _load(self):
        if self._session is None:
            if not self.available():
                raise VisionUnavailable("YOLOX model not installed")
            import onnxruntime as ort

            self._session = ort.InferenceSession(str(self.model_path), providers=["CPUExecutionProvider"])
            grids, strides = [], []
            for s in STRIDES:
                n = INPUT // s
                yv, xv = np.meshgrid(np.arange(n), np.arange(n), indexing="ij")
                g = np.stack((xv, yv), 2).reshape(-1, 2)
                grids.append(g)
                strides.append(np.full((g.shape[0], 1), s))
            self._grids = np.concatenate(grids, 0).astype(np.float32)
            self._strides = np.concatenate(strides, 0).astype(np.float32)
        return self._session

    def analyze(self, image_bytes: bytes, lang: str = "ru") -> VisionResult:
        t0 = time.monotonic()
        sess = self._load()
        img = Image.open(io.BytesIO(image_bytes)).convert("RGB")
        w, h = img.size
        r = min(INPUT / w, INPUT / h)
        resized = img.resize((max(1, int(w * r)), max(1, int(h * r))), Image.BILINEAR)
        canvas = np.full((INPUT, INPUT, 3), 114, dtype=np.uint8)
        arr = np.asarray(resized)[:, :, ::-1]  # RGB -> BGR as in YOLOX training
        canvas[: arr.shape[0], : arr.shape[1]] = arr
        blob = canvas.transpose(2, 0, 1)[None].astype(np.float32)
        out = sess.run(None, {sess.get_inputs()[0].name: blob})[0][0]

        xy = (out[:, :2] + self._grids) * self._strides
        wh = np.exp(out[:, 2:4]) * self._strides
        scores = out[:, 4:5] * out[:, 5:]
        cls = scores.argmax(1)
        conf = scores[np.arange(len(cls)), cls]
        keep = conf > 0.3
        boxes = np.concatenate([xy - wh / 2, xy + wh / 2], 1)[keep] / r
        cls, conf = cls[keep], conf[keep]
        objects: list[DetectedObject] = []
        for i in _nms(boxes, conf, 0.45):
            label = COCO[int(cls[i])]
            if label not in RELEVANT:
                continue
            x1, y1, x2, y2 = boxes[i]
            nb = [max(0.0, x1 / w), max(0.0, y1 / h), min(1.0, x2 / w), min(1.0, y2 / h)]
            objects.append(
                DetectedObject(
                    label=label,
                    confidence=round(float(conf[i]), 3),
                    position=_position(nb),
                    distance=_distance(nb),
                    hazard=RELEVANT[label],
                    box=[round(v, 3) for v in nb],
                )
            )
        objects.sort(key=lambda o: (-_proximity_rank(o), -o.confidence))
        return VisionResult(
            provider=self.name,
            model="yolox-nano (COCO)",
            is_demo=False,
            objects=objects[:8],
            free_path=_free_path(objects),
            latency_ms=int((time.monotonic() - t0) * 1000),
            notes=[
                "Детектор распознаёт людей, транспорт и уличную мебель; лестницы и двери — только через LLM-провайдер."
            ],
        )


def _nms(boxes: np.ndarray, scores: np.ndarray, thr: float) -> list[int]:
    order = scores.argsort()[::-1]
    keep: list[int] = []
    while order.size:
        i = int(order[0])
        keep.append(i)
        xx1 = np.maximum(boxes[i, 0], boxes[order[1:], 0])
        yy1 = np.maximum(boxes[i, 1], boxes[order[1:], 1])
        xx2 = np.minimum(boxes[i, 2], boxes[order[1:], 2])
        yy2 = np.minimum(boxes[i, 3], boxes[order[1:], 3])
        inter = np.maximum(0, xx2 - xx1) * np.maximum(0, yy2 - yy1)
        area = (boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])
        iou = inter / (area[i] + area[order[1:]] - inter + 1e-9)
        order = order[1:][iou < thr]
    return keep


def _position(b: list[float]) -> str:
    cx = (b[0] + b[2]) / 2
    return "left" if cx < 0.36 else "right" if cx > 0.64 else "center"


def _distance(b: list[float]) -> str:
    area = (b[2] - b[0]) * (b[3] - b[1])
    if b[3] > 0.9 or area > 0.25:
        return "near"
    if area > 0.06:
        return "mid"
    return "far"


def _proximity_rank(o: DetectedObject) -> int:
    return {"near": 3, "mid": 2, "far": 1}.get(o.distance, 0) + (1 if o.position == "center" else 0)


def _free_path(objects: list[DetectedObject]) -> str | None:
    """Rough estimate: which third of the frame has no near/mid object. Phrased as 'probably'."""
    blocked = {o.position for o in objects if o.distance in ("near", "mid")}
    if not blocked:
        return None
    for side in ("center", "right", "left"):
        if side not in blocked:
            return side
    return "none"
