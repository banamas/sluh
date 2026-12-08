"""Beacon registry import (CSV or GeoJSON) with row-level validation.

CSV header (UTF-8, comma or semicolon separated):
name,beacon_type,latitude,longitude,uuid,major,minor,installation_status,last_verified_at,
source,confidence,description,associated_entrance,purpose,announcement

Rules that keep the registry honest:
* ``installed`` / ``verified`` need a valid UUID + major + minor (a physical transmitter);
* ``verified`` needs ``last_verified_at`` (who checks a beacon must say when);
* ``virtual_demo`` rows are always flagged demo and never matched against real BLE scans;
* ``planned`` rows may omit radio identifiers.
"""

from __future__ import annotations

import csv
import io
import json
import re
from datetime import UTC, datetime
from typing import Any

from geoalchemy2.shape import from_shape
from shapely.geometry import Point
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import BEACON_STATUSES, BEACON_TYPES, PHYSICAL_BEACON_STATUSES, Beacon, Entrance, User
from app.services.region_data import region_for_point

UUID_RE = re.compile(r"^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$")
PURPOSES = ("entrance", "stairs", "stop", "crossing", "landmark", "embankment", "ramp")
CSV_FIELDS = [
    "name",
    "beacon_type",
    "latitude",
    "longitude",
    "uuid",
    "major",
    "minor",
    "installation_status",
    "last_verified_at",
    "source",
    "confidence",
    "description",
    "associated_entrance",
    "purpose",
    "announcement",
]


def parse_rows(filename: str, content: bytes) -> list[dict[str, Any]]:
    text = content.decode("utf-8-sig")
    if filename.lower().endswith((".geojson", ".json")) or text.lstrip().startswith("{"):
        data = json.loads(text)
        feats = data.get("features", []) if data.get("type") == "FeatureCollection" else [data]
        rows = []
        for f in feats:
            p = dict(f.get("properties") or {})
            g = f.get("geometry") or {}
            if g.get("type") == "Point":
                p.setdefault("longitude", g["coordinates"][0])
                p.setdefault("latitude", g["coordinates"][1])
            rows.append(p)
        return rows
    sample = text[:2000]
    dialect = csv.Sniffer().sniff(sample, delimiters=",;\t") if sample.strip() else csv.excel
    return [dict(r) for r in csv.DictReader(io.StringIO(text), dialect=dialect)]


def _num(v: Any, kind=float) -> Any:
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    return kind(str(v).replace(",", ".").strip()) if kind is float else kind(str(v).strip())


def validate_row(db: Session, raw: dict[str, Any], seen: set[str]) -> tuple[dict[str, Any] | None, list[str]]:
    r = {k.strip().lower(): (v.strip() if isinstance(v, str) else v) for k, v in raw.items() if k}
    errs: list[str] = []
    try:
        lat, lon = _num(r.get("latitude")), _num(r.get("longitude"))
    except ValueError:
        lat = lon = None
    if lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180):
        errs.append("некорректные координаты latitude/longitude")
    status = (r.get("installation_status") or "planned").lower()
    if status not in BEACON_STATUSES:
        errs.append(f"installation_status должен быть одним из: {', '.join(BEACON_STATUSES)}")
    btype = (r.get("beacon_type") or ("virtual" if status == "virtual_demo" else "ibeacon")).lower()
    if btype not in BEACON_TYPES:
        errs.append(f"beacon_type должен быть одним из: {', '.join(BEACON_TYPES)}")
    uuid = (r.get("uuid") or "").upper() or None
    try:
        major, minor = _num(r.get("major"), int), _num(r.get("minor"), int)
    except ValueError:
        major = minor = None
        errs.append("major/minor должны быть целыми числами")
    if uuid and not UUID_RE.match(uuid):
        errs.append("UUID в формате XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX")
    for name, v in (("major", major), ("minor", minor)):
        if v is not None and not 0 <= v <= 65535:
            errs.append(f"{name} должен быть от 0 до 65535")
    if status in PHYSICAL_BEACON_STATUSES and not (uuid and major is not None and minor is not None):
        errs.append(f"для статуса {status} обязательны uuid, major и minor (это физический маячок)")
    verified_at = None
    if r.get("last_verified_at"):
        try:
            verified_at = datetime.fromisoformat(str(r["last_verified_at"]).replace("Z", "+00:00"))
            if verified_at.tzinfo is None:
                verified_at = verified_at.replace(tzinfo=UTC)
        except ValueError:
            errs.append("last_verified_at в формате ISO 8601 (2026-10-17 или 2026-10-17T10:00:00+05:00)")
    if status == "verified" and verified_at is None:
        errs.append("для статуса verified укажите last_verified_at — дату проверки на месте")
    try:
        confidence = _num(r.get("confidence"))
    except ValueError:
        confidence = None
        errs.append("confidence — число от 0 до 1")
    if confidence is not None and not 0 <= confidence <= 1:
        errs.append("confidence — число от 0 до 1")
    purpose = (r.get("purpose") or "landmark").lower()
    if purpose not in PURPOSES:
        errs.append(f"purpose должен быть одним из: {', '.join(PURPOSES)}")
    entrance_id = None
    if r.get("associated_entrance"):
        try:
            entrance_id = int(r["associated_entrance"])
            if db.get(Entrance, entrance_id) is None:
                errs.append(f"вход {entrance_id} не найден")
        except ValueError:
            errs.append("associated_entrance — ID входа (число)")
    region = region_for_point(db, lon, lat) if lat is not None and lon is not None else None
    if lat is not None and region is None:
        errs.append("точка вне зоны покрытия SLUH")
    if uuid and major is not None and minor is not None:
        key = f"{uuid}:{major}:{minor}"
        if key in seen:
            errs.append("повтор UUID/major/minor в файле")
        elif db.scalar(select(Beacon.id).where(Beacon.uuid == uuid, Beacon.major == major, Beacon.minor == minor)):
            errs.append("маячок с такими UUID/major/minor уже есть в реестре")
        seen.add(key)
    if not r.get("name"):
        errs.append("укажите name")
    if errs:
        return None, errs
    return {
        "region_id": region.id,
        "name": r["name"][:255],
        "beacon_type": btype,
        "installation_status": status,
        "lat": lat,
        "lon": lon,
        "uuid": uuid,
        "major": major,
        "minor": minor,
        "last_verified_at": verified_at,
        "source": (r.get("source") or "import")[:32],
        "confidence": confidence,
        "description": r.get("description") or None,
        "entrance_id": entrance_id,
        "purpose": purpose,
        "announcement": r.get("announcement") or None,
    }, []


def import_beacons(db: Session, admin: User, filename: str, content: bytes, dry_run: bool) -> dict[str, Any]:
    try:
        rows = parse_rows(filename, content)
    except (ValueError, csv.Error, UnicodeDecodeError) as exc:
        return {
            "ok": False,
            "created": 0,
            "rows": 0,
            "errors": [{"row": 0, "messages": [f"Не удалось прочитать файл: {exc}"]}],
        }
    seen: set[str] = set()
    valid, errors = [], []
    for i, raw in enumerate(rows, start=2 if not filename.lower().endswith((".json", ".geojson")) else 1):
        item, errs = validate_row(db, raw, seen)
        if errs:
            errors.append({"row": i, "name": raw.get("name"), "messages": errs})
        else:
            valid.append(item)
    created = []
    if not dry_run and not errors:
        for v in valid:
            b = Beacon(
                region_id=v["region_id"],
                type=v["beacon_type"],
                name=v["name"],
                description=v["description"],
                beacon_type=v["beacon_type"],
                installation_status=v["installation_status"],
                geom=from_shape(Point(v["lon"], v["lat"]), srid=4326),
                uuid=v["uuid"],
                major=v["major"],
                minor=v["minor"],
                last_verified_at=v["last_verified_at"],
                verified_by=admin.id if v["last_verified_at"] else None,
                source=v["source"],
                source_ref=f"import/{admin.id}",
                confidence=v["confidence"],
                entrance_id=v["entrance_id"],
                purpose=v["purpose"],
                announcement=v["announcement"],
                is_demo=v["installation_status"] == "virtual_demo",
                active=v["installation_status"] != "inactive",
            )
            db.add(b)
            created.append(b)
        db.flush()
    return {
        "ok": not errors,
        "dry_run": dry_run,
        "rows": len(rows),
        "valid": len(valid),
        "created": len(created),
        "errors": errors,
        "preview": [
            {k: (v.isoformat() if isinstance(v, datetime) else v) for k, v in x.items() if k != "region_id"}
            for x in valid[:50]
        ],
        "note": "Файл импортируется целиком: при любой ошибке ничего не сохраняется." if errors else None,
    }
