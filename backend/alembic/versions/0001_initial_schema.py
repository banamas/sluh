"""initial schema

Revision ID: 0001
Revises:
Create Date: 2026-10-01 17:50:56.076959
"""
from collections.abc import Sequence

import geoalchemy2
import sqlalchemy as sa
from alembic import op
from geoalchemy2 import Geometry
from sqlalchemy.dialects import postgresql

revision: str = '0001'
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS postgis")
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    op.create_geospatial_table('regions',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('slug', sa.String(length=64), nullable=False),
    sa.Column('name', sa.String(length=255), nullable=False),
    sa.Column('name_kk', sa.String(length=255), nullable=True),
    sa.Column('name_en', sa.String(length=255), nullable=True),
    sa.Column('city', sa.String(length=128), nullable=False),
    sa.Column('country', sa.String(length=2), nullable=False),
    sa.Column('timezone', sa.String(length=64), nullable=False),
    sa.Column('default_language', sa.String(length=5), nullable=False),
    sa.Column('is_pilot', sa.Boolean(), nullable=False),
    sa.Column('bbox', Geometry(geometry_type='POLYGON', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('center', Geometry(geometry_type='POINT', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('config', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('attribution', sa.String(length=512), nullable=True),
    sa.Column('data_version', sa.Integer(), server_default='1', nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_regions_bbox', 'regions', ['bbox'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_geospatial_index('idx_regions_center', 'regions', ['center'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_regions_slug'), 'regions', ['slug'], unique=True)
    op.create_geospatial_table('users',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('email', sa.String(length=255), nullable=False),
    sa.Column('password_hash', sa.String(length=255), nullable=False),
    sa.Column('full_name', sa.String(length=255), nullable=False),
    sa.Column('role', sa.String(length=16), nullable=False),
    sa.Column('phone', sa.String(length=32), nullable=True),
    sa.Column('language', sa.String(length=5), nullable=False),
    sa.Column('telegram_chat_id', sa.String(length=64), nullable=True),
    sa.Column('is_active', sa.Boolean(), nullable=False),
    sa.Column('is_demo', sa.Boolean(), nullable=False),
    sa.Column('settings', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('last_location', Geometry(geometry_type='POINT', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry'), nullable=True),
    sa.Column('last_location_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_accuracy_m', sa.Float(), nullable=True),
    sa.Column('last_heading', sa.Float(), nullable=True),
    sa.Column('last_speed_mps', sa.Float(), nullable=True),
    sa.Column('battery_level', sa.Float(), nullable=True),
    sa.Column('nav_status', sa.String(length=24), nullable=False),
    sa.Column('active_route_id', sa.Integer(), nullable=True),
    sa.Column('location_source', sa.String(length=16), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_users_last_location', 'users', ['last_location'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_users_email'), 'users', ['email'], unique=True)
    op.create_index(op.f('ix_users_role'), 'users', ['role'], unique=False)
    op.create_geospatial_table('buildings',
    sa.Column('geom', Geometry(geometry_type='MULTIPOLYGON', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('address', sa.String(length=255), nullable=True),
    sa.Column('levels', sa.Integer(), nullable=True),
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('type', sa.String(length=48), nullable=False),
    sa.Column('name', sa.String(length=255), nullable=True),
    sa.Column('description', sa.Text(), nullable=True),
    sa.Column('risk_level', sa.String(length=16), server_default='none', nullable=False),
    sa.Column('source', sa.String(length=32), server_default='admin', nullable=False),
    sa.Column('source_ref', sa.String(length=64), nullable=True),
    sa.Column('is_demo', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('active', sa.Boolean(), server_default='true', nullable=False),
    sa.Column('accessibility', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('region_id', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("risk_level IN ('none', 'low', 'medium', 'high', 'critical')", name='ck_buildings_risk'),
    sa.ForeignKeyConstraint(['region_id'], ['regions.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_buildings_geom', 'buildings', ['geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_buildings_active'), 'buildings', ['active'], unique=False)
    op.create_index(op.f('ix_buildings_region_id'), 'buildings', ['region_id'], unique=False)
    op.create_index(op.f('ix_buildings_type'), 'buildings', ['type'], unique=False)
    op.create_table('caregivers',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('caregiver_id', sa.Integer(), nullable=False),
    sa.Column('user_id', sa.Integer(), nullable=False),
    sa.Column('relation', sa.String(length=64), nullable=True),
    sa.Column('can_view_location', sa.Boolean(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['caregiver_id'], ['users.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('caregiver_id', 'user_id', name='uq_caregiver_user')
    )
    op.create_index(op.f('ix_caregivers_caregiver_id'), 'caregivers', ['caregiver_id'], unique=False)
    op.create_index(op.f('ix_caregivers_user_id'), 'caregivers', ['user_id'], unique=False)
    op.create_geospatial_table('danger_zones',
    sa.Column('geom', Geometry(geometry_type='POLYGON', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('warning_radius_m', sa.Float(), server_default='15', nullable=False),
    sa.Column('voice_warning', sa.Text(), nullable=True),
    sa.Column('valid_until', sa.DateTime(timezone=True), nullable=True),
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('type', sa.String(length=48), nullable=False),
    sa.Column('name', sa.String(length=255), nullable=True),
    sa.Column('description', sa.Text(), nullable=True),
    sa.Column('risk_level', sa.String(length=16), server_default='none', nullable=False),
    sa.Column('source', sa.String(length=32), server_default='admin', nullable=False),
    sa.Column('source_ref', sa.String(length=64), nullable=True),
    sa.Column('is_demo', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('active', sa.Boolean(), server_default='true', nullable=False),
    sa.Column('accessibility', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('region_id', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("risk_level IN ('none', 'low', 'medium', 'high', 'critical')", name='ck_danger_zones_risk'),
    sa.ForeignKeyConstraint(['region_id'], ['regions.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_danger_zones_geom', 'danger_zones', ['geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_danger_zones_active'), 'danger_zones', ['active'], unique=False)
    op.create_index(op.f('ix_danger_zones_region_id'), 'danger_zones', ['region_id'], unique=False)
    op.create_index(op.f('ix_danger_zones_type'), 'danger_zones', ['type'], unique=False)
    op.create_geospatial_table('path_segments',
    sa.Column('geom', Geometry(geometry_type='LINESTRING', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('street_name', sa.String(length=255), nullable=True),
    sa.Column('surface', sa.String(length=32), nullable=True),
    sa.Column('width_m', sa.Float(), nullable=True),
    sa.Column('lit', sa.Boolean(), nullable=True),
    sa.Column('tactile_paving', sa.Boolean(), nullable=True),
    sa.Column('crossing_type', sa.String(length=32), nullable=True),
    sa.Column('has_traffic_signals', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('incline', sa.String(length=16), nullable=True),
    sa.Column('osm_way_id', sa.BigInteger(), nullable=True),
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('type', sa.String(length=48), nullable=False),
    sa.Column('name', sa.String(length=255), nullable=True),
    sa.Column('description', sa.Text(), nullable=True),
    sa.Column('risk_level', sa.String(length=16), server_default='none', nullable=False),
    sa.Column('source', sa.String(length=32), server_default='admin', nullable=False),
    sa.Column('source_ref', sa.String(length=64), nullable=True),
    sa.Column('is_demo', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('active', sa.Boolean(), server_default='true', nullable=False),
    sa.Column('accessibility', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('region_id', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("risk_level IN ('none', 'low', 'medium', 'high', 'critical')", name='ck_path_segments_risk'),
    sa.ForeignKeyConstraint(['region_id'], ['regions.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_path_segments_geom', 'path_segments', ['geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_path_segments_active'), 'path_segments', ['active'], unique=False)
    op.create_index(op.f('ix_path_segments_osm_way_id'), 'path_segments', ['osm_way_id'], unique=False)
    op.create_index(op.f('ix_path_segments_region_id'), 'path_segments', ['region_id'], unique=False)
    op.create_index(op.f('ix_path_segments_type'), 'path_segments', ['type'], unique=False)
    op.create_geospatial_table('reports',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('user_id', sa.Integer(), nullable=True),
    sa.Column('region_id', sa.Integer(), nullable=True),
    sa.Column('geom', Geometry(geometry_type='POINT', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('accuracy_m', sa.Float(), nullable=True),
    sa.Column('report_type', sa.String(length=48), nullable=False),
    sa.Column('comment', sa.Text(), nullable=True),
    sa.Column('status', sa.String(length=16), nullable=False),
    sa.Column('reviewed_by', sa.Integer(), nullable=True),
    sa.Column('reviewed_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('review_note', sa.Text(), nullable=True),
    sa.Column('obstacle_id', sa.Integer(), nullable=True),
    sa.Column('client_ref', sa.String(length=64), nullable=True),
    sa.Column('reported_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['region_id'], ['regions.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['reviewed_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_reports_geom', 'reports', ['geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_reports_client_ref'), 'reports', ['client_ref'], unique=False)
    op.create_index(op.f('ix_reports_region_id'), 'reports', ['region_id'], unique=False)
    op.create_index(op.f('ix_reports_status'), 'reports', ['status'], unique=False)
    op.create_index(op.f('ix_reports_user_id'), 'reports', ['user_id'], unique=False)
    op.create_geospatial_table('routes',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('user_id', sa.Integer(), nullable=True),
    sa.Column('region_id', sa.Integer(), nullable=True),
    sa.Column('start_geom', Geometry(geometry_type='POINT', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('dest_geom', Geometry(geometry_type='POINT', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('geometry', Geometry(geometry_type='LINESTRING', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry'), nullable=True),
    sa.Column('start_label', sa.String(length=255), nullable=True),
    sa.Column('destination_name', sa.String(length=255), nullable=True),
    sa.Column('destination_poi_id', sa.Integer(), nullable=True),
    sa.Column('entrance_id', sa.Integer(), nullable=True),
    sa.Column('distance_m', sa.Float(), nullable=False),
    sa.Column('shortest_distance_m', sa.Float(), nullable=True),
    sa.Column('estimated_duration_s', sa.Float(), nullable=False),
    sa.Column('risk_score', sa.Float(), nullable=False),
    sa.Column('safer_alternative_chosen', sa.Boolean(), nullable=False),
    sa.Column('status', sa.String(length=16), nullable=False),
    sa.Column('started_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('finished_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('deviations_count', sa.Integer(), nullable=False),
    sa.Column('warnings_count', sa.Integer(), nullable=False),
    sa.Column('reroutes_count', sa.Integer(), nullable=False),
    sa.Column('parent_route_id', sa.Integer(), nullable=True),
    sa.Column('is_demo', sa.Boolean(), nullable=False),
    sa.Column('summary', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['region_id'], ['regions.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_routes_dest_geom', 'routes', ['dest_geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_geospatial_index('idx_routes_geometry', 'routes', ['geometry'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_geospatial_index('idx_routes_start_geom', 'routes', ['start_geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_routes_status'), 'routes', ['status'], unique=False)
    op.create_index(op.f('ix_routes_user_id'), 'routes', ['user_id'], unique=False)
    op.create_geospatial_table('safe_zones',
    sa.Column('geom', Geometry(geometry_type='POLYGON', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('type', sa.String(length=48), nullable=False),
    sa.Column('name', sa.String(length=255), nullable=True),
    sa.Column('description', sa.Text(), nullable=True),
    sa.Column('risk_level', sa.String(length=16), server_default='none', nullable=False),
    sa.Column('source', sa.String(length=32), server_default='admin', nullable=False),
    sa.Column('source_ref', sa.String(length=64), nullable=True),
    sa.Column('is_demo', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('active', sa.Boolean(), server_default='true', nullable=False),
    sa.Column('accessibility', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('region_id', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("risk_level IN ('none', 'low', 'medium', 'high', 'critical')", name='ck_safe_zones_risk'),
    sa.ForeignKeyConstraint(['region_id'], ['regions.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_safe_zones_geom', 'safe_zones', ['geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_safe_zones_active'), 'safe_zones', ['active'], unique=False)
    op.create_index(op.f('ix_safe_zones_region_id'), 'safe_zones', ['region_id'], unique=False)
    op.create_index(op.f('ix_safe_zones_type'), 'safe_zones', ['type'], unique=False)
    op.create_geospatial_table('sos_events',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('user_id', sa.Integer(), nullable=False),
    sa.Column('geom', Geometry(geometry_type='POINT', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry'), nullable=True),
    sa.Column('accuracy_m', sa.Float(), nullable=True),
    sa.Column('heading', sa.Float(), nullable=True),
    sa.Column('speed_mps', sa.Float(), nullable=True),
    sa.Column('battery_level', sa.Float(), nullable=True),
    sa.Column('route_id', sa.Integer(), nullable=True),
    sa.Column('message', sa.Text(), nullable=True),
    sa.Column('status', sa.String(length=16), nullable=False),
    sa.Column('is_demo', sa.Boolean(), nullable=False),
    sa.Column('notified', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('acknowledged_by', sa.Integer(), nullable=True),
    sa.Column('acknowledged_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('resolved_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['acknowledged_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_sos_events_geom', 'sos_events', ['geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_sos_events_status'), 'sos_events', ['status'], unique=False)
    op.create_index(op.f('ix_sos_events_user_id'), 'sos_events', ['user_id'], unique=False)
    op.create_geospatial_table('street_features',
    sa.Column('geom', Geometry(geometry_type='POINT', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('osm_node_id', sa.BigInteger(), nullable=True),
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('type', sa.String(length=48), nullable=False),
    sa.Column('name', sa.String(length=255), nullable=True),
    sa.Column('description', sa.Text(), nullable=True),
    sa.Column('risk_level', sa.String(length=16), server_default='none', nullable=False),
    sa.Column('source', sa.String(length=32), server_default='admin', nullable=False),
    sa.Column('source_ref', sa.String(length=64), nullable=True),
    sa.Column('is_demo', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('active', sa.Boolean(), server_default='true', nullable=False),
    sa.Column('accessibility', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('region_id', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("risk_level IN ('none', 'low', 'medium', 'high', 'critical')", name='ck_street_features_risk'),
    sa.ForeignKeyConstraint(['region_id'], ['regions.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_street_features_geom', 'street_features', ['geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_street_features_active'), 'street_features', ['active'], unique=False)
    op.create_index(op.f('ix_street_features_osm_node_id'), 'street_features', ['osm_node_id'], unique=False)
    op.create_index(op.f('ix_street_features_region_id'), 'street_features', ['region_id'], unique=False)
    op.create_index(op.f('ix_street_features_type'), 'street_features', ['type'], unique=False)
    op.create_geospatial_table('navigation_events',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('route_id', sa.Integer(), nullable=True),
    sa.Column('user_id', sa.Integer(), nullable=True),
    sa.Column('event_type', sa.String(length=32), nullable=False),
    sa.Column('geom', Geometry(geometry_type='POINT', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry'), nullable=True),
    sa.Column('payload', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('is_demo', sa.Boolean(), nullable=False),
    sa.Column('occurred_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['route_id'], ['routes.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_navigation_events_geom', 'navigation_events', ['geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_navigation_events_event_type'), 'navigation_events', ['event_type'], unique=False)
    op.create_index(op.f('ix_navigation_events_occurred_at'), 'navigation_events', ['occurred_at'], unique=False)
    op.create_index(op.f('ix_navigation_events_route_id'), 'navigation_events', ['route_id'], unique=False)
    op.create_index(op.f('ix_navigation_events_user_id'), 'navigation_events', ['user_id'], unique=False)
    op.create_geospatial_table('obstacles',
    sa.Column('geom', Geometry(srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('warning_radius_m', sa.Float(), server_default='20', nullable=False),
    sa.Column('blocks_passage', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('voice_warning', sa.Text(), nullable=True),
    sa.Column('voice_warning_kk', sa.Text(), nullable=True),
    sa.Column('voice_warning_en', sa.Text(), nullable=True),
    sa.Column('valid_from', sa.DateTime(timezone=True), nullable=True),
    sa.Column('valid_until', sa.DateTime(timezone=True), nullable=True),
    sa.Column('report_id', sa.Integer(), nullable=True),
    sa.Column('demo_role', sa.String(length=16), nullable=True),
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('type', sa.String(length=48), nullable=False),
    sa.Column('name', sa.String(length=255), nullable=True),
    sa.Column('description', sa.Text(), nullable=True),
    sa.Column('risk_level', sa.String(length=16), server_default='none', nullable=False),
    sa.Column('source', sa.String(length=32), server_default='admin', nullable=False),
    sa.Column('source_ref', sa.String(length=64), nullable=True),
    sa.Column('is_demo', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('active', sa.Boolean(), server_default='true', nullable=False),
    sa.Column('accessibility', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('region_id', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("risk_level IN ('none', 'low', 'medium', 'high', 'critical')", name='ck_obstacles_risk'),
    sa.ForeignKeyConstraint(['region_id'], ['regions.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['report_id'], ['reports.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_obstacles_geom', 'obstacles', ['geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_obstacles_active'), 'obstacles', ['active'], unique=False)
    op.create_index(op.f('ix_obstacles_region_id'), 'obstacles', ['region_id'], unique=False)
    op.create_index(op.f('ix_obstacles_type'), 'obstacles', ['type'], unique=False)
    op.create_geospatial_table('pois',
    sa.Column('geom', Geometry(geometry_type='POINT', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('category', sa.String(length=48), nullable=False),
    sa.Column('name_kk', sa.String(length=255), nullable=True),
    sa.Column('name_en', sa.String(length=255), nullable=True),
    sa.Column('aliases', sa.ARRAY(sa.String()), server_default='{}', nullable=False),
    sa.Column('address', sa.String(length=255), nullable=True),
    sa.Column('building_id', sa.Integer(), nullable=True),
    sa.Column('opening_hours', sa.String(length=255), nullable=True),
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('type', sa.String(length=48), nullable=False),
    sa.Column('name', sa.String(length=255), nullable=True),
    sa.Column('description', sa.Text(), nullable=True),
    sa.Column('risk_level', sa.String(length=16), server_default='none', nullable=False),
    sa.Column('source', sa.String(length=32), server_default='admin', nullable=False),
    sa.Column('source_ref', sa.String(length=64), nullable=True),
    sa.Column('is_demo', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('active', sa.Boolean(), server_default='true', nullable=False),
    sa.Column('accessibility', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('region_id', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("risk_level IN ('none', 'low', 'medium', 'high', 'critical')", name='ck_pois_risk'),
    sa.ForeignKeyConstraint(['building_id'], ['buildings.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['region_id'], ['regions.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_pois_geom', 'pois', ['geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.execute("CREATE INDEX ix_pois_name_trgm ON pois USING gin (lower(coalesce(name, '')) gin_trgm_ops)")
    op.create_index(op.f('ix_pois_active'), 'pois', ['active'], unique=False)
    op.create_index(op.f('ix_pois_category'), 'pois', ['category'], unique=False)
    op.create_index(op.f('ix_pois_region_id'), 'pois', ['region_id'], unique=False)
    op.create_index(op.f('ix_pois_type'), 'pois', ['type'], unique=False)
    op.create_geospatial_table('route_points',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('route_id', sa.Integer(), nullable=False),
    sa.Column('seq', sa.Integer(), nullable=False),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('geom', Geometry(geometry_type='POINT', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('accuracy_m', sa.Float(), nullable=True),
    sa.Column('recorded_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['route_id'], ['routes.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_route_points_geom', 'route_points', ['geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_route_points_route_id'), 'route_points', ['route_id'], unique=False)
    op.create_geospatial_table('entrances',
    sa.Column('geom', Geometry(geometry_type='POINT', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('building_id', sa.Integer(), nullable=True),
    sa.Column('poi_id', sa.Integer(), nullable=True),
    sa.Column('entrance_type', sa.String(length=24), server_default='main', nullable=False),
    sa.Column('is_primary', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('facing_bearing', sa.Float(), nullable=True),
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('type', sa.String(length=48), nullable=False),
    sa.Column('name', sa.String(length=255), nullable=True),
    sa.Column('description', sa.Text(), nullable=True),
    sa.Column('risk_level', sa.String(length=16), server_default='none', nullable=False),
    sa.Column('source', sa.String(length=32), server_default='admin', nullable=False),
    sa.Column('source_ref', sa.String(length=64), nullable=True),
    sa.Column('is_demo', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('active', sa.Boolean(), server_default='true', nullable=False),
    sa.Column('accessibility', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('region_id', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("risk_level IN ('none', 'low', 'medium', 'high', 'critical')", name='ck_entrances_risk'),
    sa.ForeignKeyConstraint(['building_id'], ['buildings.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['poi_id'], ['pois.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['region_id'], ['regions.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_entrances_geom', 'entrances', ['geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_entrances_active'), 'entrances', ['active'], unique=False)
    op.create_index(op.f('ix_entrances_building_id'), 'entrances', ['building_id'], unique=False)
    op.create_index(op.f('ix_entrances_poi_id'), 'entrances', ['poi_id'], unique=False)
    op.create_index(op.f('ix_entrances_region_id'), 'entrances', ['region_id'], unique=False)
    op.create_index(op.f('ix_entrances_type'), 'entrances', ['type'], unique=False)
    op.create_geospatial_table('beacons',
    sa.Column('geom', Geometry(geometry_type='POINT', srid=4326, dimension=2, spatial_index=False, from_text='ST_GeomFromEWKT', name='geometry', nullable=False), nullable=False),
    sa.Column('uuid', sa.String(length=36), nullable=False),
    sa.Column('major', sa.Integer(), nullable=False),
    sa.Column('minor', sa.Integer(), nullable=False),
    sa.Column('tx_power', sa.Integer(), server_default='-59', nullable=False),
    sa.Column('zone', sa.String(length=64), nullable=True),
    sa.Column('purpose', sa.String(length=32), server_default='landmark', nullable=False),
    sa.Column('entrance_id', sa.Integer(), nullable=True),
    sa.Column('poi_id', sa.Integer(), nullable=True),
    sa.Column('announcement', sa.Text(), nullable=True),
    sa.Column('announcement_kk', sa.Text(), nullable=True),
    sa.Column('announcement_en', sa.Text(), nullable=True),
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('type', sa.String(length=48), nullable=False),
    sa.Column('name', sa.String(length=255), nullable=True),
    sa.Column('description', sa.Text(), nullable=True),
    sa.Column('risk_level', sa.String(length=16), server_default='none', nullable=False),
    sa.Column('source', sa.String(length=32), server_default='admin', nullable=False),
    sa.Column('source_ref', sa.String(length=64), nullable=True),
    sa.Column('is_demo', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('active', sa.Boolean(), server_default='true', nullable=False),
    sa.Column('accessibility', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('region_id', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("risk_level IN ('none', 'low', 'medium', 'high', 'critical')", name='ck_beacons_risk'),
    sa.ForeignKeyConstraint(['entrance_id'], ['entrances.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['poi_id'], ['pois.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['region_id'], ['regions.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_geospatial_index('idx_beacons_geom', 'beacons', ['geom'], unique=False, postgresql_using='gist', postgresql_ops={})
    op.create_index(op.f('ix_beacons_active'), 'beacons', ['active'], unique=False)
    op.create_index(op.f('ix_beacons_region_id'), 'beacons', ['region_id'], unique=False)
    op.create_index(op.f('ix_beacons_type'), 'beacons', ['type'], unique=False)
    op.create_index(op.f('ix_beacons_uuid'), 'beacons', ['uuid'], unique=False)


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_pois_name_trgm")
    op.drop_index(op.f('ix_beacons_uuid'), table_name='beacons')
    op.drop_index(op.f('ix_beacons_type'), table_name='beacons')
    op.drop_index(op.f('ix_beacons_region_id'), table_name='beacons')
    op.drop_index(op.f('ix_beacons_active'), table_name='beacons')
    op.drop_geospatial_index('idx_beacons_geom', table_name='beacons', postgresql_using='gist', column_name='geom')
    op.drop_geospatial_table('beacons')
    op.drop_index(op.f('ix_entrances_type'), table_name='entrances')
    op.drop_index(op.f('ix_entrances_region_id'), table_name='entrances')
    op.drop_index(op.f('ix_entrances_poi_id'), table_name='entrances')
    op.drop_index(op.f('ix_entrances_building_id'), table_name='entrances')
    op.drop_index(op.f('ix_entrances_active'), table_name='entrances')
    op.drop_geospatial_index('idx_entrances_geom', table_name='entrances', postgresql_using='gist', column_name='geom')
    op.drop_geospatial_table('entrances')
    op.drop_index(op.f('ix_route_points_route_id'), table_name='route_points')
    op.drop_geospatial_index('idx_route_points_geom', table_name='route_points', postgresql_using='gist', column_name='geom')
    op.drop_geospatial_table('route_points')
    op.drop_index(op.f('ix_pois_type'), table_name='pois')
    op.drop_index(op.f('ix_pois_region_id'), table_name='pois')
    op.drop_index(op.f('ix_pois_category'), table_name='pois')
    op.drop_index(op.f('ix_pois_active'), table_name='pois')
    op.drop_geospatial_index('idx_pois_geom', table_name='pois', postgresql_using='gist', column_name='geom')
    op.drop_geospatial_table('pois')
    op.drop_index(op.f('ix_obstacles_type'), table_name='obstacles')
    op.drop_index(op.f('ix_obstacles_region_id'), table_name='obstacles')
    op.drop_index(op.f('ix_obstacles_active'), table_name='obstacles')
    op.drop_geospatial_index('idx_obstacles_geom', table_name='obstacles', postgresql_using='gist', column_name='geom')
    op.drop_geospatial_table('obstacles')
    op.drop_index(op.f('ix_navigation_events_user_id'), table_name='navigation_events')
    op.drop_index(op.f('ix_navigation_events_route_id'), table_name='navigation_events')
    op.drop_index(op.f('ix_navigation_events_occurred_at'), table_name='navigation_events')
    op.drop_index(op.f('ix_navigation_events_event_type'), table_name='navigation_events')
    op.drop_geospatial_index('idx_navigation_events_geom', table_name='navigation_events', postgresql_using='gist', column_name='geom')
    op.drop_geospatial_table('navigation_events')
    op.drop_index(op.f('ix_street_features_type'), table_name='street_features')
    op.drop_index(op.f('ix_street_features_region_id'), table_name='street_features')
    op.drop_index(op.f('ix_street_features_osm_node_id'), table_name='street_features')
    op.drop_index(op.f('ix_street_features_active'), table_name='street_features')
    op.drop_geospatial_index('idx_street_features_geom', table_name='street_features', postgresql_using='gist', column_name='geom')
    op.drop_geospatial_table('street_features')
    op.drop_index(op.f('ix_sos_events_user_id'), table_name='sos_events')
    op.drop_index(op.f('ix_sos_events_status'), table_name='sos_events')
    op.drop_geospatial_index('idx_sos_events_geom', table_name='sos_events', postgresql_using='gist', column_name='geom')
    op.drop_geospatial_table('sos_events')
    op.drop_index(op.f('ix_safe_zones_type'), table_name='safe_zones')
    op.drop_index(op.f('ix_safe_zones_region_id'), table_name='safe_zones')
    op.drop_index(op.f('ix_safe_zones_active'), table_name='safe_zones')
    op.drop_geospatial_index('idx_safe_zones_geom', table_name='safe_zones', postgresql_using='gist', column_name='geom')
    op.drop_geospatial_table('safe_zones')
    op.drop_index(op.f('ix_routes_user_id'), table_name='routes')
    op.drop_index(op.f('ix_routes_status'), table_name='routes')
    op.drop_geospatial_index('idx_routes_start_geom', table_name='routes', postgresql_using='gist', column_name='start_geom')
    op.drop_geospatial_index('idx_routes_geometry', table_name='routes', postgresql_using='gist', column_name='geometry')
    op.drop_geospatial_index('idx_routes_dest_geom', table_name='routes', postgresql_using='gist', column_name='dest_geom')
    op.drop_geospatial_table('routes')
    op.drop_index(op.f('ix_reports_user_id'), table_name='reports')
    op.drop_index(op.f('ix_reports_status'), table_name='reports')
    op.drop_index(op.f('ix_reports_region_id'), table_name='reports')
    op.drop_index(op.f('ix_reports_client_ref'), table_name='reports')
    op.drop_geospatial_index('idx_reports_geom', table_name='reports', postgresql_using='gist', column_name='geom')
    op.drop_geospatial_table('reports')
    op.drop_index(op.f('ix_path_segments_type'), table_name='path_segments')
    op.drop_index(op.f('ix_path_segments_region_id'), table_name='path_segments')
    op.drop_index(op.f('ix_path_segments_osm_way_id'), table_name='path_segments')
    op.drop_index(op.f('ix_path_segments_active'), table_name='path_segments')
    op.drop_geospatial_index('idx_path_segments_geom', table_name='path_segments', postgresql_using='gist', column_name='geom')
    op.drop_geospatial_table('path_segments')
    op.drop_index(op.f('ix_danger_zones_type'), table_name='danger_zones')
    op.drop_index(op.f('ix_danger_zones_region_id'), table_name='danger_zones')
    op.drop_index(op.f('ix_danger_zones_active'), table_name='danger_zones')
    op.drop_geospatial_index('idx_danger_zones_geom', table_name='danger_zones', postgresql_using='gist', column_name='geom')
    op.drop_geospatial_table('danger_zones')
    op.drop_index(op.f('ix_caregivers_user_id'), table_name='caregivers')
    op.drop_index(op.f('ix_caregivers_caregiver_id'), table_name='caregivers')
    op.drop_table('caregivers')
    op.drop_index(op.f('ix_buildings_type'), table_name='buildings')
    op.drop_index(op.f('ix_buildings_region_id'), table_name='buildings')
    op.drop_index(op.f('ix_buildings_active'), table_name='buildings')
    op.drop_geospatial_index('idx_buildings_geom', table_name='buildings', postgresql_using='gist', column_name='geom')
    op.drop_geospatial_table('buildings')
    op.drop_index(op.f('ix_users_role'), table_name='users')
    op.drop_index(op.f('ix_users_email'), table_name='users')
    op.drop_geospatial_index('idx_users_last_location', table_name='users', postgresql_using='gist', column_name='last_location')
    op.drop_geospatial_table('users')
    op.drop_index(op.f('ix_regions_slug'), table_name='regions')
    op.drop_geospatial_index('idx_regions_center', table_name='regions', postgresql_using='gist', column_name='center')
    op.drop_geospatial_index('idx_regions_bbox', table_name='regions', postgresql_using='gist', column_name='bbox')
    op.drop_geospatial_table('regions')
