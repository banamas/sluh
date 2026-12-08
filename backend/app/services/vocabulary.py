"""Spoken category words (ru / kk / en) -> POI category. Mirrored in mobile/src/voice/vocabulary.ts."""

CATEGORY_WORDS: dict[str, tuple[str, ...]] = {
    "university": (
        "университет",
        "универ",
        "вуз",
        "университетке",
        "университетті",
        "университетке",
        "university",
        "uni",
    ),
    "college": ("колледж", "колледжге", "college"),
    "school": ("школа", "школу", "мектеп", "мектепке", "school"),
    "pharmacy": ("аптека", "аптеку", "аптеке", "дәріхана", "дәріханаға", "pharmacy", "drugstore", "chemist"),
    "shop": ("магазин", "магазинчик", "дүкен", "дүкенге", "shop", "store"),
    "supermarket": ("супермаркет", "торговый центр", "тц", "сауда орталығы", "supermarket", "mall"),
    "bus_stop": ("остановка", "остановку", "остановке", "аялдама", "аялдамаға", "bus stop", "stop"),
    "clinic": ("поликлиника", "больница", "клиника", "емхана", "аурухана", "clinic", "hospital"),
    "bank": ("банк", "банкке", "bank"),
    "atm": ("банкомат", "atm", "cash machine"),
    "cafe": ("кафе", "кофейня", "столовая", "кафеге", "cafe", "coffee"),
    "restaurant": ("ресторан", "restaurant"),
    "post_office": ("почта", "пошта", "post office"),
    "library": ("библиотека", "кітапхана", "library"),
    "toilets": ("туалет", "дәретхана", "toilet", "restroom"),
    "police": ("полиция", "полиция бөлімі", "police"),
    "government": ("акимат", "әкімдік", "городской акимат", "city hall"),
    "public_service": ("цон", "центр обслуживания населения", "халыққа қызмет көрсету орталығы", "public service centre"),
    "community_centre": ("дворец", "дворец культуры", "дом культуры", "сарайы", "мәдениет үйі", "palace", "community centre"),
    "bus_station": ("автовокзал", "автовокзалға", "bus station"),
    "station": ("вокзал", "жд вокзал", "железнодорожный вокзал", "темір жол вокзалы", "railway station", "train station"),
}

WORD_TO_CATEGORY = {w: cat for cat, words in CATEGORY_WORDS.items() for w in words}


def category_for(text: str) -> str | None:
    t = text.lower().strip()
    if t in WORD_TO_CATEGORY:
        return WORD_TO_CATEGORY[t]
    for w, cat in sorted(WORD_TO_CATEGORY.items(), key=lambda kv: -len(kv[0])):
        if len(w) > 3 and w in t.split():
            return cat
    return None
