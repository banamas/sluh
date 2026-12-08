"""trusted contacts, notifications, push tokens, beacon registry, coverage boundary, verification

Revision ID: 0002
Revises: 0001
Create Date: 2026-10-17 18:10:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from geoalchemy2 import Geometry
from sqlalchemy.dialects import postgresql

revision: str = '0002'
down_revision: str | None = '0001'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

INFRA_TABLES = ('buildings', 'entrances', 'pois', 'path_segments', 'street_features', 'obstacles',
                'danger_zones', 'safe_zones', 'beacons')


def upgrade() -> None:
    # --- coverage boundary & dataset metadata -------------------------------------------------
    op.add_column('regions', sa.Column('boundary', Geometry(geometry_type='GEOMETRY', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry'), nullable=True))
    op.add_column('regions', sa.Column('dataset_version', sa.String(length=64), nullable=True))
    op.add_column('regions', sa.Column('data_updated_at', sa.DateTime(timezone=True), nullable=True))
    op.create_geospatial_index('idx_regions_boundary', 'regions', ['boundary'], unique=False, postgresql_using='gist', postgresql_ops={})

    # --- "verified on site" for every infrastructure layer ------------------------------------
    for t in INFRA_TABLES:
        op.add_column(t, sa.Column('last_verified_at', sa.DateTime(timezone=True), nullable=True))
        op.add_column(t, sa.Column('verified_by', sa.Integer(), nullable=True))

    # --- beacon registry ------------------------------------------------------------------------
    op.add_column('beacons', sa.Column('beacon_type', sa.String(length=16), server_default='ibeacon', nullable=False))
    op.add_column('beacons', sa.Column('installation_status', sa.String(length=16), server_default='installed', nullable=False))
    op.add_column('beacons', sa.Column('confidence', sa.Float(), nullable=True))
    op.alter_column('beacons', 'uuid', existing_type=sa.String(length=36), nullable=True)
    op.alter_column('beacons', 'major', existing_type=sa.Integer(), nullable=True)
    op.alter_column('beacons', 'minor', existing_type=sa.Integer(), nullable=True)
    # Existing demo beacons were always virtual.
    op.execute("UPDATE beacons SET installation_status = 'virtual_demo', beacon_type = 'virtual' WHERE is_demo")
    op.create_index(op.f('ix_beacons_installation_status'), 'beacons', ['installation_status'], unique=False)
    op.create_check_constraint('ck_beacons_status', 'beacons', "installation_status IN ('planned', 'virtual_demo', 'installed', 'verified', 'inactive')")
    # A physical beacon must be identifiable over the air.
    op.create_check_constraint('ck_beacons_physical_ids', 'beacons', "installation_status NOT IN ('installed', 'verified') OR (uuid IS NOT NULL AND major IS NOT NULL AND minor IS NOT NULL)")

    # --- users / caregiver links -----------------------------------------------------------------
    op.add_column('users', sa.Column('client_state', sa.String(length=16), nullable=True))
    op.add_column('users', sa.Column('location_sharing', sa.Boolean(), server_default='true', nullable=False))
    op.add_column('users', sa.Column('route_notifications', sa.Boolean(), server_default='true', nullable=False))
    op.add_column('caregivers', sa.Column('can_view_routes', sa.Boolean(), server_default='true', nullable=False))
    op.add_column('caregivers', sa.Column('notify_routes', sa.Boolean(), server_default='true', nullable=False))
    op.add_column('caregivers', sa.Column('notify_sos', sa.Boolean(), server_default='true', nullable=False))
    op.add_column('caregivers', sa.Column('confirmed_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('caregivers', sa.Column('invite_id', sa.Integer(), nullable=True))

    op.add_column('sos_events', sa.Column('fix_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('sos_events', sa.Column('queued_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('sos_events', sa.Column('client_ref', sa.String(length=64), nullable=True))
    op.create_index(op.f('ix_sos_events_client_ref'), 'sos_events', ['client_ref'], unique=False)

    op.create_table('trusted_invites',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('code', sa.String(length=16), nullable=False),
    sa.Column('inviter_id', sa.Integer(), nullable=False),
    sa.Column('caregiver_id', sa.Integer(), nullable=True),
    sa.Column('status', sa.String(length=24), nullable=False),
    sa.Column('relation', sa.String(length=64), nullable=True),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('accepted_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('confirmed_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['caregiver_id'], ['users.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['inviter_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_trusted_invites_caregiver_id'), 'trusted_invites', ['caregiver_id'], unique=False)
    op.create_index(op.f('ix_trusted_invites_code'), 'trusted_invites', ['code'], unique=True)
    op.create_index(op.f('ix_trusted_invites_inviter_id'), 'trusted_invites', ['inviter_id'], unique=False)
    op.create_index(op.f('ix_trusted_invites_status'), 'trusted_invites', ['status'], unique=False)

    op.create_table('notifications',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('recipient_id', sa.Integer(), nullable=False),
    sa.Column('subject_user_id', sa.Integer(), nullable=True),
    sa.Column('event_type', sa.String(length=32), nullable=False),
    sa.Column('title', sa.String(length=255), nullable=False),
    sa.Column('body', sa.Text(), nullable=False),
    sa.Column('payload', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('delivery', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('is_demo', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('read_at', sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['recipient_id'], ['users.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['subject_user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_notifications_created_at'), 'notifications', ['created_at'], unique=False)
    op.create_index(op.f('ix_notifications_event_type'), 'notifications', ['event_type'], unique=False)
    op.create_index(op.f('ix_notifications_recipient_id'), 'notifications', ['recipient_id'], unique=False)
    op.create_index(op.f('ix_notifications_subject_user_id'), 'notifications', ['subject_user_id'], unique=False)

    op.create_table('push_tokens',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('user_id', sa.Integer(), nullable=False),
    sa.Column('token', sa.String(length=255), nullable=False),
    sa.Column('platform', sa.String(length=16), nullable=False),
    sa.Column('device_name', sa.String(length=128), nullable=True),
    sa.Column('active', sa.Boolean(), server_default='true', nullable=False),
    sa.Column('last_error', sa.Text(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_push_tokens_token'), 'push_tokens', ['token'], unique=True)
    op.create_index(op.f('ix_push_tokens_user_id'), 'push_tokens', ['user_id'], unique=False)

    op.create_geospatial_table('location_points',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('user_id', sa.Integer(), nullable=False),
    sa.Column('geom', Geometry(geometry_type='POINT', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('accuracy_m', sa.Float(), nullable=True),
    sa.Column('source', sa.String(length=16), nullable=True),
    sa.Column('nav_status', sa.String(length=24), nullable=True),
    sa.Column('route_id', sa.Integer(), nullable=True),
    sa.Column('recorded_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('note', sa.Text(), nullable=True),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_location_points_geom', 'location_points', ['geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_location_points_recorded_at'), 'location_points', ['recorded_at'], unique=False)
    op.create_index(op.f('ix_location_points_user_id'), 'location_points', ['user_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_location_points_user_id'), table_name='location_points')
    op.drop_index(op.f('ix_location_points_recorded_at'), table_name='location_points')
    op.drop_geospatial_index('idx_location_points_geom', table_name='location_points', postgresql_using='gist', column_name='geom')
    op.drop_geospatial_table('location_points')
    op.drop_index(op.f('ix_push_tokens_user_id'), table_name='push_tokens')
    op.drop_index(op.f('ix_push_tokens_token'), table_name='push_tokens')
    op.drop_table('push_tokens')
    op.drop_index(op.f('ix_notifications_subject_user_id'), table_name='notifications')
    op.drop_index(op.f('ix_notifications_recipient_id'), table_name='notifications')
    op.drop_index(op.f('ix_notifications_event_type'), table_name='notifications')
    op.drop_index(op.f('ix_notifications_created_at'), table_name='notifications')
    op.drop_table('notifications')
    op.drop_index(op.f('ix_trusted_invites_status'), table_name='trusted_invites')
    op.drop_index(op.f('ix_trusted_invites_inviter_id'), table_name='trusted_invites')
    op.drop_index(op.f('ix_trusted_invites_code'), table_name='trusted_invites')
    op.drop_index(op.f('ix_trusted_invites_caregiver_id'), table_name='trusted_invites')
    op.drop_table('trusted_invites')
    op.drop_index(op.f('ix_sos_events_client_ref'), table_name='sos_events')
    for c in ('client_ref', 'queued_at', 'fix_at'):
        op.drop_column('sos_events', c)
    for c in ('invite_id', 'confirmed_at', 'notify_sos', 'notify_routes', 'can_view_routes'):
        op.drop_column('caregivers', c)
    for c in ('route_notifications', 'location_sharing', 'client_state'):
        op.drop_column('users', c)
    op.drop_constraint('ck_beacons_physical_ids', 'beacons', type_='check')
    op.drop_constraint('ck_beacons_status', 'beacons', type_='check')
    op.drop_index(op.f('ix_beacons_installation_status'), table_name='beacons')
    # Beacons without radio identifiers cannot survive the downgrade (columns become NOT NULL again).
    op.execute("DELETE FROM beacons WHERE uuid IS NULL OR major IS NULL OR minor IS NULL")
    op.alter_column('beacons', 'minor', existing_type=sa.Integer(), nullable=False)
    op.alter_column('beacons', 'major', existing_type=sa.Integer(), nullable=False)
    op.alter_column('beacons', 'uuid', existing_type=sa.String(length=36), nullable=False)
    for c in ('confidence', 'installation_status', 'beacon_type'):
        op.drop_column('beacons', c)
    for t in INFRA_TABLES:
        op.drop_column(t, 'verified_by')
        op.drop_column(t, 'last_verified_at')
    op.drop_geospatial_index('idx_regions_boundary', table_name='regions', postgresql_using='gist', column_name='boundary')
    for c in ('data_updated_at', 'dataset_version', 'boundary'):
        op.drop_column('regions', c)
