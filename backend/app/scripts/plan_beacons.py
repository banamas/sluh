"""Propose BLE beacon installation sites from real OSM objects of the pilot zone.

Every proposal is a *planned* site (no transmitter exists, no UUID). It points at a real OSM
object — a main entrance, a bus stop, a kerb of a crossing on a main road, the top/bottom of stairs,
an entry point to the Lake Kopa embankment — and records which object it is based on.

    python -m app.scripts.plan_beacons --region kokshetau-pilot --max 32

With ``--extend`` the existing plan is kept as it is (same refs, nothing moved) and new sites are
proposed only in the part of the zone added by the current dataset (boundary role "previous" = the
old zone). This is how the v3 sites (city centre, пр. Назарбаева, «Болашак сарайы») were added.
"""

from __future__ import annotations

import argparse
import json
from collections import Counter
from typing import Any

from shapely.geometry import Point, mapping, shape

from app.core.config import get_settings
from app.importers.region_loader import load_layers, read_meta
from app.services.geo import LocalProjection

PUBLIC_CATEGORIES = (
    "university",
    "college",
    "hospital",
    "clinic",
    "government",
    "library",
    "post_office",
    "bank",
    "theatre",
    "community_centre",
    "public_service",
    "social_facility",
    "bus_station",
    "station",
    "market",
    "police",
)
# Venues of public events (AQMOLA POWER at «Болашак сарайы») come first among entrances, then the
# places a blind person most often has to reach alone (medicine, ЦОН, social services, stations).
EVENT_CATEGORIES = ("community_centre", "theatre")
KEY_CATEGORIES = ("hospital", "clinic", "public_service", "government", "social_facility", "station", "bus_station")
NOTE = (
    "Предлагаемое место установки маячка. Физического маячка нет. Перед установкой: проверить место крепления, "
    "питание, высоту (1.5–2.5 м), обзор и согласовать с владельцем объекта."
)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--region", default="kokshetau-pilot")
    p.add_argument("--max", type=int, default=32)
    p.add_argument("--spacing", type=float, default=30.0, help="minimum distance between proposals, m")
    p.add_argument("--extend", action="store_true", help="keep the current plan, add sites only in the new area")
    args = p.parse_args()

    region_dir = get_settings().data_dir / "regions" / args.region
    meta, base = read_meta(region_dir)
    layers, boundary, _ = load_layers(base, meta)
    proj = LocalProjection(*meta["center"])
    emb = previous = None
    if meta.get("boundary"):
        for f in json.loads((base / meta["boundary"]).read_text(encoding="utf-8"))["features"]:
            if f["properties"].get("role") == "embankment":
                emb = shape(f["geometry"])
            if f["properties"].get("role") == "previous":
                previous = shape(f["geometry"])
    out = region_dir / meta.get("beacon_plan", "beacon_plan.geojson")
    existing = json.loads(out.read_text(encoding="utf-8"))["features"] if args.extend and out.exists() else []

    cands: list[tuple[int, dict[str, Any]]] = []  # (priority, feature props + point)

    def add(prio: int, lon: float, lat: float, purpose: str, name: str, basis: str, zone: str | None = None) -> None:
        cands.append((prio, {"lon": lon, "lat": lat, "purpose": purpose, "name": name, "basis": basis, "zone": zone}))

    # 1. Main entrances of buildings with a named public POI.
    poi_by_building = {}
    for poi in layers.pois:
        b = poi.get("_building")
        if b and not poi["_generic"]:
            poi_by_building.setdefault(id(b), poi)
    for e in layers.entrances:
        b = e.get("_building")
        poi = poi_by_building.get(id(b)) if b else None
        if not poi:
            continue
        prio = 0 if e["is_primary"] or e["entrance_type"] == "main" else 2
        if poi["category"] in PUBLIC_CATEGORIES:
            prio -= 1
        if poi["category"] in EVENT_CATEGORIES:
            prio -= 2
        elif poi["category"] in KEY_CATEGORIES:
            prio -= 1
        g = e["geom"]
        add(
            prio,
            g.x,
            g.y,
            "entrance",
            f"План: вход — {poi['name']}",
            f"OSM {e['source_ref']} entrance={e['entrance_type']}",
        )
    # 2. Public objects without a mapped entrance: the POI point (door to be found on site).
    entr_buildings = {id(e["_building"]) for e in layers.entrances if e.get("_building")}
    for poi in layers.pois:
        if (
            poi["category"] in PUBLIC_CATEGORIES
            and not poi["_generic"]
            and id(poi.get("_building")) not in entr_buildings
        ):
            g = poi["geom"]
            add(
                # an event venue first, key public services next; the door itself is found on site
                -3 if poi["category"] in EVENT_CATEGORIES else -2 if poi["category"] in KEY_CATEGORIES else -1,
                g.x,
                g.y,
                "entrance",
                f"План: вход — {poi['name']} (дверь уточнить)",
                f"OSM {poi['source_ref']} {poi['category']}",
            )
    # 3. Bus stops.
    for poi in layers.pois:
        if poi["category"] == "bus_stop":
            g = poi["geom"]
            add(1, g.x, g.y, "stop", f"План: остановка «{poi['name']}»", f"OSM {poi['source_ref']} bus_stop")
    # 4. Crossings over main roads (kerb at one end of the crossing line).
    for s in layers.path_segments:
        if s["type"] != "crosswalk":
            continue
        a = s["geom"].coords[0]
        sig = "со светофором" if s["has_traffic_signals"] else "без светофора"
        prio = 1 if not s["has_traffic_signals"] else 2
        add(
            prio,
            a[0],
            a[1],
            "crossing",
            f"План: переход через {s['street_name'] or 'дорогу'} ({sig})",
            f"OSM {s['source_ref']} footway=crossing",
        )
    # 5. Stairs: both ends.
    for s in layers.path_segments:
        if s["type"] == "stairs":
            for end, label in ((s["geom"].coords[0], "начало"), (s["geom"].coords[-1], "конец")):
                add(1, end[0], end[1], "stairs", f"План: лестница ({label})", f"OSM {s['source_ref']} highway=steps")
    # 6. Embankment entry points: walkway ends inside the strip that touch the street network.
    if emb is not None:
        em = proj.geom_to_m(emb)
        walks = [
            s
            for s in layers.path_segments
            if s["type"] in ("footway", "path", "pedestrian") and em.intersects(proj.geom_to_m(s["geom"]))
        ]
        roads = [
            proj.geom_to_m(s["geom"])
            for s in layers.path_segments
            if s["type"].startswith("road_") or s["type"] == "sidewalk"
        ]
        for s in walks:
            for end in (s["geom"].coords[0], s["geom"].coords[-1]):
                pm = Point(proj.to_xy(*end))
                if em.contains(pm) and any(r.distance(pm) < 3 for r in roads):
                    named = "«Жагалау»" if (s["name"] or "").lower().startswith("жагалау") else "береговая дорожка"
                    add(
                        0,
                        end[0],
                        end[1],
                        "embankment",
                        f"План: вход на набережную ({named})",
                        f"OSM {s['source_ref']} highway={s['type']}",
                        "kopa-embankment",
                    )

    cands.sort(key=lambda c: c[0])
    chosen: list[dict[str, Any]] = []
    taken: list[Point] = []
    per_purpose: Counter = Counter()
    caps = {"entrance": 10, "stop": 6, "crossing": 7, "stairs": 4, "embankment": 6}
    if existing:  # the centre has many public doors (ЦОН, акимат, поликлиники): allow more of them
        caps["entrance"] = 20
    for f in existing:  # kept sites block their neighbourhood
        x, y = f["geometry"]["coordinates"]
        taken.append(Point(proj.to_xy(x, y)))
    for _, c in cands:
        pm = Point(proj.to_xy(c["lon"], c["lat"]))
        if not boundary.contains(Point(c["lon"], c["lat"])):
            continue
        if existing and previous is not None and previous.contains(Point(c["lon"], c["lat"])):
            continue
        if any(pm.distance(t) < args.spacing for t in taken) or per_purpose[c["purpose"]] >= caps.get(c["purpose"], 4):
            continue
        taken.append(pm)
        per_purpose[c["purpose"]] += 1
        chosen.append(c)
        if len(chosen) >= args.max:
            break

    features = list(existing)
    for i, c in enumerate(chosen, start=len(existing) + 1):
        features.append(
            {
                "type": "Feature",
                "geometry": mapping(Point(round(c["lon"], 7), round(c["lat"], 7))),
                "properties": {
                    "ref": f"plan-{i:03d}",
                    "name": c["name"],
                    "purpose": c["purpose"],
                    "installation_status": "planned",
                    "beacon_type": "ibeacon",
                    "basis": c["basis"],
                    "zone": c["zone"],
                    "description": NOTE,
                },
            }
        )
    out.write_text(
        json.dumps(
            {
                "type": "FeatureCollection",
                "name": "SLUH — план размещения BLE-маячков (planned, не установлены)",
                "features": features,
            },
            ensure_ascii=False,
            indent=1,
        ),
        encoding="utf-8",
    )
    print(f"Wrote {out}: {len(features)} planned sites ({len(existing)} kept, {len(chosen)} new)", dict(per_purpose))


if __name__ == "__main__":
    main()
