"""beacon status "map_checked" (installation site reviewed on the map, nothing mounted yet)

Revision ID: 0003
Revises: 0002
Create Date: 2026-10-18 10:30:00
"""
from collections.abc import Sequence

from alembic import op

revision: str = '0003'
down_revision: str | None = '0002'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint('ck_beacons_status', 'beacons', type_='check')
    op.create_check_constraint(
        'ck_beacons_status', 'beacons',
        "installation_status IN ('planned', 'map_checked', 'virtual_demo', 'installed', 'verified', 'inactive')",
    )


def downgrade() -> None:
    # A reviewed site is still only a site: it goes back to "planned", never to a physical status.
    op.execute("UPDATE beacons SET installation_status = 'planned' WHERE installation_status = 'map_checked'")
    op.drop_constraint('ck_beacons_status', 'beacons', type_='check')
    op.create_check_constraint(
        'ck_beacons_status', 'beacons',
        "installation_status IN ('planned', 'virtual_demo', 'installed', 'verified', 'inactive')",
    )
