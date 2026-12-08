"""Turn detections into short, cautious speech. Confidence decides the wording:
>= 0.75 "Перед вами ...", 0.5–0.75 "Похоже, ...", below that only "возможно препятствие"."""

from __future__ import annotations

from app.services.vision.base import DetectedObject, VisionResult

HIGH, MID, LOW = 0.75, 0.5, 0.3

LABELS = {
    "person": ("человек", "адам", "a person"),
    "bicycle": ("велосипед", "велосипед", "a bicycle"),
    "car": ("автомобиль", "көлік", "a car"),
    "motorcycle": ("мотоцикл", "мотоцикл", "a motorcycle"),
    "bus": ("автобус", "автобус", "a bus"),
    "truck": ("грузовик", "жүк көлігі", "a truck"),
    "scooter": ("самокат", "самокат", "a scooter"),
    "dog": ("собака", "ит", "a dog"),
    "pole": ("столб", "бағана", "a pole"),
    "bench": ("скамейка", "орындық", "a bench"),
    "chair": ("стул", "орындық", "a chair"),
    "potted plant": ("кадка с растением", "гүл құмырасы", "a plant pot"),
    "fire hydrant": ("гидрант", "гидрант", "a fire hydrant"),
    "parking meter": ("паркомат", "паркомат", "a parking meter"),
    "suitcase": ("чемодан", "чемодан", "a suitcase"),
    "skateboard": ("скейтборд", "скейтборд", "a skateboard"),
    "dining table": ("стол", "үстел", "a table"),
    "traffic light": ("светофор", "бағдаршам", "a traffic light"),
    "stop sign": ("дорожный знак", "жол белгісі", "a road sign"),
    "stairs_up": ("лестница вверх", "жоғары баспалдақ", "stairs going up"),
    "stairs_down": ("лестница вниз", "төмен баспалдақ", "stairs going down"),
    "curb": ("бордюр", "жиек тас", "a curb"),
    "door": ("дверь", "есік", "a door"),
    "entrance": ("вход", "кіреберіс", "an entrance"),
    "construction_barrier": ("строительное ограждение", "құрылыс қоршауы", "a construction barrier"),
    "fence": ("забор", "қоршау", "a fence"),
    "pit": ("яма", "шұңқыр", "a hole"),
    "puddle": ("лужа", "шалшық", "a puddle"),
    "ice": ("лёд", "мұз", "ice"),
    "broken_pavement": ("разбитое покрытие", "бұзылған жабын", "broken pavement"),
    "crosswalk": ("пешеходный переход", "жаяу өткел", "a crosswalk"),
    "wall": ("стена", "қабырға", "a wall"),
    "vehicle_barrier": ("шлагбаум", "шлагбаум", "a barrier"),
    "tree": ("дерево", "ағаш", "a tree"),
    "sign": ("знак", "белгі", "a sign"),
    "other": ("препятствие", "кедергі", "an obstacle"),
}
LANG_IDX = {"ru": 0, "kk": 1, "en": 2}

POS = {
    "ru": {"left": "слева", "center": "прямо перед вами", "right": "справа"},
    "kk": {"left": "сол жақта", "center": "тура алдыңызда", "right": "оң жақта"},
    "en": {"left": "on your left", "center": "straight ahead", "right": "on your right"},
}
NEAR = {"ru": ", близко", "kk": ", жақын", "en": ", close"}
T = {
    "ru": {
        "high": "{obj} {pos}{near}",
        "mid": "Похоже, {pos} {obj}{near}",
        "low": "Впереди возможно препятствие",
        "free": {
            "left": "Слева, вероятно, свободный проход",
            "center": "Прямо, вероятно, свободно",
            "right": "Справа, вероятно, свободный проход",
            "none": "Свободного прохода не видно, остановитесь",
        },
        "nothing": "Препятствий в кадре не обнаружено. Это не гарантирует, что путь свободен.",
        "demo": "Демонстрационный анализ, не реальная камера.",
    },
    "kk": {
        "high": "{obj} {pos}{near}",
        "mid": "{pos} {obj} болуы мүмкін{near}",
        "low": "Алда кедергі болуы мүмкін",
        "free": {
            "left": "Сол жақта өту бос болуы мүмкін",
            "center": "Тура бос болуы мүмкін",
            "right": "Оң жақта өту бос болуы мүмкін",
            "none": "Бос өту көрінбейді, тоқтаңыз",
        },
        "nothing": "Кадрда кедергі табылмады. Бұл жолдың бос екеніне кепілдік емес.",
        "demo": "Демонстрациялық талдау, нақты камера емес.",
    },
    "en": {
        "high": "{obj} {pos}{near}",
        "mid": "Possibly {obj} {pos}{near}",
        "low": "Possible obstacle ahead",
        "free": {
            "left": "The left side is probably clear",
            "center": "Straight ahead is probably clear",
            "right": "The right side is probably clear",
            "none": "No clear path visible, please stop",
        },
        "nothing": "No obstacles detected in the frame. This does not guarantee the way is clear.",
        "demo": "Demo analysis, not a real camera.",
    },
}


def label_text(label: str, lang: str) -> str:
    return LABELS.get(label, LABELS["other"])[LANG_IDX.get(lang, 0)]


def object_phrase(o: DetectedObject, lang: str) -> str | None:
    t = T.get(lang, T["ru"])
    pos = POS.get(lang, POS["ru"])[o.position]
    near = NEAR[lang] if o.distance == "near" else ""
    obj = label_text(o.label, lang)
    if o.confidence >= HIGH:
        s = t["high"].format(obj=obj, pos=pos, near=near)
        if lang == "ru" and o.position == "center":
            s = f"Перед вами {obj}{near}"
        return s[0].upper() + s[1:]
    if o.confidence >= MID:
        return t["mid"].format(obj=obj, pos=pos, near=near)
    if o.confidence >= LOW and (o.hazard or o.distance == "near"):
        return t["low"]
    return None


def compose(result: VisionResult, lang: str, max_items: int = 3) -> tuple[str, list[str]]:
    """Returns (speech, warnings). Hazards and near objects are spoken first."""
    t = T.get(lang, T["ru"])
    ordered = sorted(result.objects, key=lambda o: (not o.hazard, o.distance != "near", -o.confidence))
    phrases: list[str] = []
    warnings: list[str] = []
    for o in ordered:
        p = object_phrase(o, lang)
        if p and p not in phrases:
            phrases.append(p)
            if o.hazard and o.confidence >= LOW:
                warnings.append(p)
        if len(phrases) >= max_items:
            break
    if result.scene and (not phrases or result.provider == "anthropic"):
        phrases.append(result.scene.rstrip("."))
    if result.free_path:
        phrases.append(t["free"][result.free_path])
    if not phrases:
        phrases.append(t["nothing"])
    speech = ". ".join(phrases) + "."
    if result.is_demo:
        speech = f"{t['demo']} {speech}"
    return speech, warnings
