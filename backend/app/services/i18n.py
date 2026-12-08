"""Server-side phrasing (ru / kk / en). The mobile app has its own copy for offline use;
both deliberately avoid absolute safety claims."""

from __future__ import annotations

LANGS = ("ru", "kk", "en")

MANEUVERS = {
    "depart": {"ru": "Начните движение{street}", "kk": "Қозғалысты бастаңыз{street}", "en": "Start walking{street}"},
    "continue": {"ru": "Продолжайте прямо", "kk": "Тура жүре беріңіз", "en": "Continue straight"},
    "slight_right": {
        "ru": "Поверните немного вправо{street}",
        "kk": "Сәл оңға бұрылыңыз{street}",
        "en": "Bear right{street}",
    },
    "slight_left": {
        "ru": "Поверните немного влево{street}",
        "kk": "Сәл солға бұрылыңыз{street}",
        "en": "Bear left{street}",
    },
    "turn_right": {"ru": "Поверните направо{street}", "kk": "Оңға бұрылыңыз{street}", "en": "Turn right{street}"},
    "turn_left": {"ru": "Поверните налево{street}", "kk": "Солға бұрылыңыз{street}", "en": "Turn left{street}"},
    "sharp_right": {
        "ru": "Резко поверните направо{street}",
        "kk": "Күрт оңға бұрылыңыз{street}",
        "en": "Turn sharply right{street}",
    },
    "sharp_left": {
        "ru": "Резко поверните налево{street}",
        "kk": "Күрт солға бұрылыңыз{street}",
        "en": "Turn sharply left{street}",
    },
    "cross_road": {
        "ru": "Переход дороги{signals}{length}",
        "kk": "Жолдан өту{signals}{length}",
        "en": "Road crossing{signals}{length}",
    },
    "stairs": {
        "ru": "Лестница{length}. Держитесь за поручень",
        "kk": "Баспалдақ{length}. Тұтқадан ұстаңыз",
        "en": "Stairs{length}. Use the handrail",
    },
    "road_section": {
        "ru": "Участок без тротуара{length}. Держитесь края дороги",
        "kk": "Тротуарсыз учаске{length}. Жол шетімен жүріңіз",
        "en": "No sidewalk{length}. Keep to the edge of the road",
    },
    "arrive": {"ru": "Вы прибыли{street}", "kk": "Сіз жеттіңіз{street}", "en": "You have arrived{street}"},
}

STREET_JOIN = {"ru": " на {s}", "kk": ": {s}", "en": " onto {s}"}
ARRIVE_JOIN = {"ru": ": {s}", "kk": ": {s}", "en": ": {s}"}
SIGNALS = {"ru": ", регулируемый, со светофором", "kk": ", бағдаршаммен", "en": ", with traffic lights"}
NO_SIGNALS = {"ru": ", нерегулируемый", "kk": ", бағдаршамсыз", "en": ", no traffic lights"}
LENGTH = {"ru": ", около {n} {m}", "kk": ", шамамен {n} метр", "en": ", about {n} metres"}

HAZARDS = {
    "construction_barrier": {"ru": "строительное ограждение", "kk": "құрылыс қоршауы", "en": "construction barrier"},
    "construction_zone": {"ru": "зона строительных работ", "kk": "құрылыс аймағы", "en": "construction zone"},
    "pit": {"ru": "яма", "kk": "шұңқыр", "en": "pothole"},
    "broken_pavement": {"ru": "разбитая плитка", "kk": "бұзылған плитка", "en": "broken pavement"},
    "stairs": {"ru": "лестница", "kk": "баспалдақ", "en": "stairs"},
    "height_drop": {"ru": "резкий перепад высоты", "kk": "биіктіктің күрт ауысуы", "en": "sudden drop"},
    "temporary_barrier": {"ru": "временное ограждение", "kk": "уақытша қоршау", "en": "temporary barrier"},
    "closed_passage": {"ru": "закрытый проход", "kk": "жабық өткел", "en": "closed passage"},
    "pole": {"ru": "столб", "kk": "бағана", "en": "pole"},
    "no_sidewalk": {"ru": "участок без тротуара", "kk": "тротуарсыз учаске", "en": "no sidewalk"},
    "dangerous_road": {"ru": "опасный участок дороги", "kk": "жолдың қауіпті учаскесі", "en": "dangerous road section"},
    "intersection": {"ru": "сложный перекрёсток", "kk": "күрделі қиылыс", "en": "complex intersection"},
    "heavy_traffic": {
        "ru": "интенсивное движение транспорта",
        "kk": "көліктің қарқынды қозғалысы",
        "en": "heavy traffic",
    },
    "ice": {"ru": "гололёд", "kk": "көктайғақ", "en": "ice"},
    "other": {"ru": "препятствие", "kk": "кедергі", "en": "obstacle"},
}

HAZARD_TEMPLATE = {"ru": "Внимание. Впереди {h}", "kk": "Назар аударыңыз. Алда {h}", "en": "Caution. Ahead: {h}"}

DISCLAIMER = {
    "ru": "SLUH является вспомогательной системой навигации. Данные об инфраструктуре могут быть неполными или изменяться.",
    "kk": "SLUH — көмекші навигация жүйесі. Инфрақұрылым туралы деректер толық болмауы немесе өзгеруі мүмкін.",
    "en": "SLUH is an assistive navigation system. Infrastructure data may be incomplete or change.",
}

SAFETY_NOTE = {
    "ru": "Маршрут построен с учётом доступных данных о препятствиях.",
    "kk": "Маршрут кедергілер туралы қолжетімді деректерді ескере отырып құрылды.",
    "en": "The route accounts for the available obstacle data.",
}

SAFER = {
    "ru": "Есть более безопасный маршрут по доступным данным. Он на {n} {m} длиннее.",
    "kk": "Қолжетімді деректер бойынша қауіпсіздеу маршрут бар. Ол {n} метрге ұзағырақ.",
    "en": "A safer route based on available data is {n} metres longer.",
}


def plural_ru(n: int, forms: tuple[str, str, str] = ("метр", "метра", "метров")) -> str:
    n = abs(n)
    if n % 10 == 1 and n % 100 != 11:
        return forms[0]
    if 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14:
        return forms[1]
    return forms[2]


def _l(lang: str) -> str:
    return lang if lang in LANGS else "ru"


def maneuver_text(
    mtype: str, lang: str, street: str | None = None, signals: bool | None = None, length: float | None = None
) -> str:
    lang = _l(lang)
    tpl = MANEUVERS.get(mtype, MANEUVERS["continue"])[lang]
    street_part = ""
    if street:
        if lang == "ru" and mtype != "arrive" and street.lower().startswith("улица "):
            street = "улицу " + street[6:]  # accusative after "на"
        street_part = (ARRIVE_JOIN if mtype == "arrive" else STREET_JOIN)[lang].format(s=street)
    sig = ""
    if mtype == "cross_road" and signals is not None:
        sig = (SIGNALS if signals else NO_SIGNALS)[lang]
    n = int((length or 0) + 0.5)
    length_part = LENGTH[lang].format(n=n, m=plural_ru(n)) if length and length >= 4 else ""
    return tpl.format(street=street_part, signals=sig, length=length_part)


def hazard_name(htype: str, lang: str) -> str:
    return HAZARDS.get(htype, HAZARDS["other"])[_l(lang)]


def hazard_text(htype: str, lang: str, custom: str | None = None) -> str:
    if custom:
        return custom
    return HAZARD_TEMPLATE[_l(lang)].format(h=hazard_name(htype, lang))


def safer_text(extra_m: float, lang: str) -> str:
    n = int(extra_m + 0.5)  # half-up, same as the mobile app
    return SAFER[_l(lang)].format(n=n, m=plural_ru(n))
