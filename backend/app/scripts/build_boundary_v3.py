"""Build coverage v3 of the pilot zone from real OSM data (reproducible).

v3 = v2 coverage
     ∪ corridor along пр. Нурсултана Назарбаева (central avenue that links the city centre with the
       Bolashak palace, where AQMOLA POWER takes place)
     ∪ «Болашак сарайы» (OSM relation 19054543) with its surroundings (entrances, parking, stops)
     ∪ short corridors along ул. Ауэзова and ул. Абая from the avenue east to ЦОН №1 and the regional
       library, so these key public services are connected to the zone rather than left as islands
     ∪ the city-centre places that matter most to blind pedestrians (app.services.strategic: medicine,
       public services, transport hubs, markets/banks, cultural venues), each with a radius R.

R is found by bisection so that the geodesic area of v3 equals ``--target-km2``. Holes are filled and
only the part connected to v2 is kept, so every new place is reachable on foot through the network.
Data exists only inside the downloaded extracts, so the zone never goes beyond their bounding boxes.

    python -m app.scripts.build_boundary_v3 --target-km2 4.0

Before writing, the current dataset (v2) is copied to versions/v2/ for rollback
(``python -m app.scripts.seed --region kokshetau-pilot --dataset v2``).
"""

from __future__ import annotations

import argparse
import json
import shutil
from datetime import date

from shapely.geometry import MultiPolygon, Polygon, box, mapping
from shapely.ops import transform, unary_union

from app.core.config import get_settings
from app.importers.osm import load_osm, merge_extracts
from app.importers.region_loader import extract_refs, read_meta
from app.services.coverage import area_summary, geodesic_area_m2, load_boundary
from app.services.geo import LocalProjection
from app.services.strategic import CATEGORY_LABELS, element_geometry, strategic_objects

NEW_EXTRACTS = [
    {
        "file": "osm_extract_center.json",
        "area": "центр города (акимат, ЦОН, суд, библиотека, Центральный рынок, проспект Назарбаева)",
    },
    {
        "file": "osm_extract_bolashak.json",
        "area": "проспект Назарбаева к северу от набережной и «Болашак сарайы» (место AQMOLA POWER)",
    },
]


def _round(geom, nd: int = 6):
    return transform(lambda x, y, z=None: (round(x, nd), round(y, nd)), geom)


def _fill(geom):
    polys = list(geom.geoms) if isinstance(geom, MultiPolygon) else [geom]
    return unary_union([Polygon(p.exterior) for p in polys if not p.is_empty])


def _bbox(raw: dict) -> Polygon:
    b = raw["bounds"]
    return box(b["minlon"], b["minlat"], b["maxlon"], b["maxlat"])


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--region", default="kokshetau-pilot")
    p.add_argument("--target-km2", type=float, default=4.0)
    p.add_argument("--anchor", default="relation/19054543", help="«Болашак сарайы» in OSM")
    p.add_argument("--anchor-buffer", type=float, default=200.0, help="m around the palace")
    p.add_argument("--avenue", default="Назарбаев", help="name part of the central avenue")
    p.add_argument("--corridor", type=float, default=90.0, help="m on each side of the avenue")
    p.add_argument(
        "--links",
        default="Әуезов:69.3935,Абай:69.3935",
        help="name part:east limit (lon) of streets that link key places to the avenue",
    )
    p.add_argument("--link-corridor", type=float, default=45.0, help="m on each side of a link street")
    p.add_argument("--version", default="v3")
    p.add_argument("--dry-run", action="store_true")
    args = p.parse_args()

    region_dir = get_settings().data_dir / "regions" / args.region
    meta, base = read_meta(region_dir)
    prev_version = str(meta.get("dataset_version", "v2")).split("-")[0]
    if prev_version == args.version:
        raise SystemExit(f"region.json is already {args.version}; roll back with seed --dataset first")
    prev_cov = load_boundary(base, meta)
    old_fc = json.loads((base / meta["boundary"]).read_text(encoding="utf-8"))

    old_raws = [load_osm((base / r["file"]).resolve()) for r in extract_refs(meta)]
    new_raws = [load_osm(region_dir / x["file"]) for x in NEW_EXTRACTS]
    merged = merge_extracts(old_raws + new_raws)
    nodes = {e["id"]: e for e in merged["elements"] if e["type"] == "node"}
    ways = {e["id"]: e for e in merged["elements"] if e["type"] == "way"}

    proj = LocalProjection(*meta["center"])
    data_m = proj.geom_to_m(unary_union([_bbox(r) for r in old_raws + new_raws]))
    new_data = unary_union([_bbox(r) for r in new_raws])
    prev_m = proj.geom_to_m(prev_cov)

    kind, oid = args.anchor.split("/")
    anchor_el = next(e for e in merged["elements"] if e["type"] == kind and e["id"] == int(oid))
    anchor = element_geometry(anchor_el, nodes, ways)
    avenue = unary_union(
        [
            element_geometry(e, nodes, ways)
            for e in merged["elements"]
            if e["type"] == "way"
            and (e.get("tags") or {}).get("highway")
            and args.avenue in (e["tags"].get("name", "") + (e["tags"].get("name:ru") or ""))
        ]
    )
    links = []
    for spec in filter(None, args.links.split(",")):
        name, east = spec.split(":")
        street = unary_union(
            [
                element_geometry(e, nodes, ways)
                for e in merged["elements"]
                if e["type"] == "way"
                and (e.get("tags") or {}).get("highway")
                and name in (e["tags"].get("name", "") + (e["tags"].get("name:ru") or ""))
            ]
        )
        links.append(street.intersection(box(-180, -90, float(east), 90)).intersection(new_data))
    seeds = [o for o in strategic_objects(merged) if new_data.contains(o["geometry"].representative_point())]
    seeds = [o for o in seeds if not prev_cov.contains(o["geometry"].representative_point())]
    seed_m = [proj.geom_to_m(o["geometry"]) for o in seeds]

    base_parts = [
        prev_m,
        proj.geom_to_m(avenue).buffer(args.corridor),
        proj.geom_to_m(anchor).buffer(args.anchor_buffer),
        *[proj.geom_to_m(g).buffer(args.link_corridor) for g in links if not g.is_empty],
    ]

    def zone(radius: float):
        z = unary_union(base_parts + [g.buffer(radius) for g in seed_m]).intersection(data_m)
        z = _fill(z)
        if isinstance(z, MultiPolygon):  # keep what is connected to v2 (reachable on foot)
            z = unary_union([g for g in z.geoms if g.intersects(prev_m)])
        return z.simplify(2.0)

    def final(radius: float):
        return _round(proj.geom_to_ll(zone(radius)).simplify(0.00001, preserve_topology=True))

    target = args.target_km2 * 1e6
    lo, hi = 0.0, 800.0
    if geodesic_area_m2(final(lo)) > target:
        raise SystemExit("v2 + corridor + palace already exceed the target: reduce --corridor")
    for _ in range(40):
        mid = (lo + hi) / 2
        if geodesic_area_m2(final(mid)) < target:
            lo = mid
        else:
            hi = mid
    radius = round(hi, 1)  # the smallest radius that reaches the target
    cov_m = zone(radius)
    coverage = final(hi)
    added = coverage.difference(prev_cov)
    centre = _round(proj.geom_to_ll(cov_m.difference(prev_m)))

    inside = [o for o in strategic_objects(merged) if coverage.contains(o["geometry"].representative_point())]
    print(f"radius around places: {radius} m; corridor ±{args.corridor:.0f} m; palace +{args.anchor_buffer:.0f} m")
    print("v2:", area_summary(prev_cov), "| v3:", area_summary(coverage), "| added:", area_summary(added))
    for cat, label in CATEGORY_LABELS.items():
        print(f"  {label}: {sum(1 for o in inside if o['category'] == cat)} in v3")
    outside = [o for o in seeds if not coverage.contains(o["geometry"].representative_point())]
    print(f"strategic places in the new extracts left outside (not connected or beyond the budget): {len(outside)}")
    for o in sorted(outside, key=lambda o: o["category"]):
        print(f"    {o['category']:9} {o['kind']:16} {o['lat']:.4f}, {o['lon']:.4f}  {o['name'] or '—'}")
    if args.dry_run:
        return

    # 1. keep v2 for rollback
    snap = region_dir / "versions" / prev_version
    snap.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(base / meta["boundary"], snap / "boundary.geojson")
    prev_meta = dict(meta)
    prev_meta["osm_extracts"] = [dict(r, file=f"../../{r['file']}") for r in extract_refs(meta)]
    for key in ("demo_layer", "beacon_plan"):
        if prev_meta.get(key):
            prev_meta[key] = f"../../{meta[key]}"
    (snap / "region.json").write_text(json.dumps(prev_meta, ensure_ascii=False, indent=2), encoding="utf-8")

    # 2. boundary v3 with its parts (the audit and the map-status page read the roles)
    keep = [f for f in old_fc["features"] if f["properties"].get("role") not in ("coverage", "previous")]
    fc = {
        "type": "FeatureCollection",
        "name": f"{args.region} coverage boundary {args.version}",
        "features": [
            {
                "type": "Feature",
                "properties": {
                    "role": "coverage",
                    "name": f"Пилотная зона SLUH {args.version}",
                    "method": (
                        f"union({prev_version}, avenue «{args.avenue}» ±{args.corridor:.0f} m, {args.anchor} +{args.anchor_buffer:.0f} m, "
                        f"link streets {args.links} ±{args.link_corridor:.0f} m, "
                        f"{len(seeds)} strategic places +{radius} m), holes filled, connected part only, "
                        f"R chosen for {args.target_km2} km²"
                    ),
                },
                "geometry": mapping(coverage),
            },
            {
                "type": "Feature",
                "properties": {
                    "role": "centre",
                    "name": "Центр города, проспект Назарбаева и «Болашак сарайы» (добавлено в v3)",
                    "source": f"OSM extracts {', '.join(x['file'] for x in NEW_EXTRACTS)}; anchor {args.anchor}",
                },
                "geometry": mapping(centre),
            },
            *keep,
            {
                "type": "Feature",
                "properties": {"role": "previous", "name": f"Пилотная зона {prev_version}"},
                "geometry": mapping(_round(prev_cov)),
            },
        ],
    }
    (region_dir / meta["boundary"]).write_text(json.dumps(fc, ensure_ascii=False, indent=1), encoding="utf-8")

    # 3. region.json v3
    today = date.today().isoformat()
    meta["dataset_version"] = f"{args.version}-{today}"
    meta["previous_dataset"] = prev_version
    meta["name"] = "Кокшетау — пилотная зона «Центр — набережная Копы — Болашак»"
    meta["name_kk"] = "Көкшетау — «Орталық — Қопа жағалауы — Болашақ» пилоттық аймағы"
    meta["name_en"] = "Kokshetau — City centre, Lake Kopa embankment & Bolashak pilot zone"
    minx, miny, maxx, maxy = coverage.bounds
    meta["bbox"] = [round(minx - 0.0005, 4), round(miny - 0.0005, 4), round(maxx + 0.0005, 4), round(maxy + 0.0005, 4)]
    known = {r["file"] for r in meta["osm_extracts"]}
    for x, raw in zip(NEW_EXTRACTS, new_raws, strict=True):
        if x["file"] in known:
            continue
        b = raw["bounds"]
        meta["osm_extracts"].append(
            {
                "file": x["file"],
                "bbox": [b["minlon"], b["minlat"], b["maxlon"], b["maxlat"]],
                "downloaded_at": today,
                "source": "api.openstreetmap.org /api/0.6/map",
                "area": x["area"],
            }
        )
    meta["osm_attribution"] = (
        "© OpenStreetMap contributors (ODbL). Extracts downloaded via api.openstreetmap.org /api/0.6/map: "
        + "; ".join(f"{r['file']} ({r.get('downloaded_at', '?')})" for r in meta["osm_extracts"])
    )
    (region_dir / "region.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Wrote boundary and region.json ({meta['dataset_version']}); {prev_version} saved in {snap}")


if __name__ == "__main__":
    main()
