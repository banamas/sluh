"""Load region packages and demo accounts.

python -m app.scripts.seed                 # all regions in data/regions + demo accounts
python -m app.scripts.seed --region kokshetau-pilot --no-demo
python -m app.scripts.seed --region kokshetau-pilot --dataset v1   # roll the zone back to v1
"""

from __future__ import annotations

import argparse
import logging
from datetime import UTC, datetime

from sqlalchemy import select

from app.core.config import get_settings
from app.core.security import hash_password
from app.db.session import SessionLocal
from app.importers.region_loader import load_region
from app.models import Caregiver, User

log = logging.getLogger("seed")

DEMO_ACCOUNTS = [
    {"email": "user@demo.sluh.kz", "full_name": "Айгерим (демо-пользователь)", "role": "USER", "phone": "+77000000001"},
    {
        "email": "caregiver@demo.sluh.kz",
        "full_name": "Ержан (демо-помощник)",
        "role": "CAREGIVER",
        "phone": "+77000000002",
    },
    {"email": "admin@demo.sluh.kz", "full_name": "Администратор SLUH (демо)", "role": "ADMIN", "phone": None},
]


def seed_accounts(db) -> None:
    s = get_settings()
    users = {}
    for a in DEMO_ACCOUNTS:
        u = db.scalar(select(User).where(User.email == a["email"]))
        if u is None:
            u = User(email=a["email"], password_hash=hash_password(s.demo_password), is_demo=True)
            db.add(u)
        u.full_name, u.role, u.phone = a["full_name"], a["role"], a["phone"]
        users[a["role"]] = u
    db.flush()
    link = db.scalar(
        select(Caregiver).where(Caregiver.caregiver_id == users["CAREGIVER"].id, Caregiver.user_id == users["USER"].id)
    )
    if link is None:
        # Demo accounts only: the link is pre-confirmed so the demo works out of the box. Real users
        # always go through the invite + confirmation flow (/trusted/invites).
        db.add(
            Caregiver(
                caregiver_id=users["CAREGIVER"].id,
                user_id=users["USER"].id,
                relation="брат (демо)",
                confirmed_at=datetime.now(UTC),
            )
        )


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    p = argparse.ArgumentParser()
    p.add_argument("--region", help="region slug (folder in data/regions); default: all")
    p.add_argument("--no-demo", action="store_true", help="skip the demo layer (obstacles/beacons flagged demo)")
    p.add_argument("--no-accounts", action="store_true")
    p.add_argument("--dataset", help="dataset version to load (e.g. v1 from versions/v1); default: current")
    args = p.parse_args()
    if args.dataset and not args.region:
        p.error("--dataset needs --region")

    s = get_settings()
    root = s.data_dir / "regions"
    dirs = [root / args.region] if args.region else sorted(d for d in root.iterdir() if (d / "region.json").exists())
    with SessionLocal() as db:
        for d in dirs:
            counts = load_region(db, d, with_demo=not args.no_demo, dataset=args.dataset)
            log.info("Region %s loaded (dataset %s): %s", d.name, args.dataset or "current", counts)
        if s.seed_demo_accounts and not args.no_accounts:
            seed_accounts(db)
            log.info(
                "Demo accounts ready (password from DEMO_PASSWORD): %s", ", ".join(a["email"] for a in DEMO_ACCOUNTS)
            )
        db.commit()


if __name__ == "__main__":
    main()
