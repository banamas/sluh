"""Export a region's offline bundle as a JSON file (shipped inside the mobile app so the pilot
zone works with no server and no internet).

    python -m app.scripts.export_bundle --region kokshetau-pilot --out ../mobile/assets/data/region-bundle.json
"""

import argparse
import json
from pathlib import Path

from app.api.sync import build_bundle
from app.db.session import SessionLocal


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--region", default=None)
    p.add_argument("--out", required=True)
    args = p.parse_args()
    with SessionLocal() as db:
        data = build_bundle(db, args.region)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":"), default=str), encoding="utf-8")
    print(f"Wrote {out} ({out.stat().st_size // 1024} KB, data_version={data['region']['data_version']})")


if __name__ == "__main__":
    main()
