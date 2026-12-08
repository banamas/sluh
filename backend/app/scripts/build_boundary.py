"""Build the coverage boundary of the pilot zone from real OSM geometry (reproducible).

Coverage v2 = previous zone (v1 bbox) ∪ embankment strip, where the embankment strip is the land
within ``--width`` metres of the Lake Kopa shoreline (OSM polygon of the lake), limited to the
bbox of the downloaded embankment extract. Water itself is subtracted from the strip.

    python -m app.scripts.build_boundary --region kokshetau-pilot \
        --lake way/22498584 --extract osm_extract_embankment.json --width 200
"""

from __future__ import annotations

import argparse
import json

from shapely.geometry import Polygon, box, mapping
from shapely.ops import unary_union

from app.core.config import get_settings
from app.importers.osm import load_osm
from app.services.coverage import area_summary
from app.services.geo import LocalProjection


def _round(geom, nd: int = 6):
    from shapely.ops import transform

    return transform(lambda x, y, z=None: (round(x, nd), round(y, nd)), geom)


def lake_polygon(raws: list[dict], ref: str) -> Polygon:
    kind, oid = ref.split("/")
    nodes = {}
    for raw in raws:
        for e in raw["elements"]:
            if e["type"] == "node":
                nodes.setdefault(e["id"], e)
    for raw in raws:
        for e in raw["elements"]:
            if e["type"] == kind and e["id"] == int(oid):
                coords = [(nodes[n]["lon"], nodes[n]["lat"]) for n in e["nodes"] if n in nodes]
                if len(coords) < 4 or coords[0] != coords[-1]:
                    raise SystemExit(f"{ref} is not a closed polygon in the extracts")
                return Polygon(coords)
    raise SystemExit(f"{ref} not found in the extracts")


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--region", default="kokshetau-pilot")
    p.add_argument("--lake", default="way/22498584", help="OSM ref of the lake polygon (озеро Копа)")
    p.add_argument("--extract", default="osm_extract_embankment.json")
    p.add_argument("--previous", default="versions/v1/region.json")
    p.add_argument("--width", type=float, default=200.0, help="strip width inland from the shore, m")
    p.add_argument("--out", default="boundary.geojson")
    args = p.parse_args()

    region_dir = get_settings().data_dir / "regions" / args.region
    prev_meta_path = region_dir / args.previous
    prev = json.loads(prev_meta_path.read_text(encoding="utf-8"))
    prev_zone = box(*prev["bbox"])

    emb_raw = load_osm(region_dir / args.extract)
    base_raw = load_osm((prev_meta_path.parent / prev["osm_extract"]).resolve())
    lake = lake_polygon([emb_raw, base_raw], args.lake)
    eb = emb_raw["bounds"]
    emb_bbox = box(eb["minlon"], eb["minlat"], eb["maxlon"], eb["maxlat"])

    proj = LocalProjection(*prev["center"])
    shore_m = proj.geom_to_m(lake.exterior)
    strip_m = shore_m.buffer(args.width).intersection(proj.geom_to_m(emb_bbox)).difference(proj.geom_to_m(lake))
    strip = proj.geom_to_ll(strip_m.simplify(2.0))
    strip = max(strip.geoms, key=lambda g: g.area) if strip.geom_type == "MultiPolygon" else strip
    coverage = unary_union([prev_zone, strip]).simplify(0.00002, preserve_topology=True)
    strip, coverage = _round(strip), _round(coverage)

    fc = {
        "type": "FeatureCollection",
        "name": f"{args.region} coverage boundary",
        "features": [
            {
                "type": "Feature",
                "properties": {
                    "role": "coverage",
                    "name": "Пилотная зона SLUH v2",
                    "method": f"union(v1 bbox, embankment strip); strip = land within {args.width:.0f} m of {args.lake} "
                    f"shoreline inside the embankment extract bbox",
                },
                "geometry": mapping(coverage),
            },
            {
                "type": "Feature",
                "properties": {
                    "role": "embankment",
                    "name": "Набережная озера Копа (береговая полоса)",
                    "source": f"OSM {args.lake} (озеро Копа / Қопа көлі) + extract {args.extract}",
                },
                "geometry": mapping(strip),
            },
            {
                "type": "Feature",
                "properties": {"role": "previous", "name": "Пилотная зона v1 (bbox)", "bbox": prev["bbox"]},
                "geometry": mapping(prev_zone),
            },
        ],
    }
    out = region_dir / args.out
    out.write_text(json.dumps(fc, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Wrote {out}")
    print(
        "v1 area:", area_summary(prev_zone), "| strip:", area_summary(strip), "| v2 coverage:", area_summary(coverage)
    )


if __name__ == "__main__":
    main()
