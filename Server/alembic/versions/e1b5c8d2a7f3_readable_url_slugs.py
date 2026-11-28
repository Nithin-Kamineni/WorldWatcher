"""worlds/campaigns/maps/notes/articles/session_chats: readable URL slugs

Revision ID: e1b5c8d2a7f3
Revises: c7e2a9f4b1d6
Create Date: 2026-11-28 18:00:00.000000

Checklist R8: `/w/eboron/c/the-last-war/maps/abandoned-church` instead of three UUIDs.
Adds a NULLable `slug` to each table a client route names, backfills it from `name`
(oldest row keeps the bare slug, later duplicates get `-2`, `-3`), and adds unique indexes
on the scope the URL needs - see app/services/slugs.py for the scopes and the generator,
which this migration reuses so the backfill and live writes agree.

Purely additive: no existing column changes, and downgrade drops only what this adds.
NULL stays legal so a raw-SQL seed still inserts; the client falls back to the id there.

001_schema.sql is updated alongside.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

from app.services.slugs import SLUG_TABLES, assign_slugs

revision: str = "e1b5c8d2a7f3"
down_revision: Union[str, Sequence[str], None] = "c7e2a9f4b1d6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

#: (index name, table, columns, partial WHERE or None)
_INDEXES = [
    ("worlds_slug_uidx", "worlds", "(slug)", None),
    ("campaigns_world_slug_uidx", "campaigns", "(world_id, slug)", None),
    ("maps_campaign_slug_uidx", "maps", "(campaign_id, slug)", "campaign_id IS NOT NULL"),
    ("maps_library_slug_uidx", "maps", "(slug)", "campaign_id IS NULL"),
    ("notes_campaign_slug_uidx", "notes", "(campaign_id, slug)", None),
    ("articles_world_slug_uidx", "articles", "(world_id, slug)", None),
    ("session_chats_campaign_slug_uidx", "session_chats", "(campaign_id, slug)", None),
]


#: The tables this revision slugged, frozen: SLUG_TABLES grows as later migrations add
#: sluggable tables (map_projects, b5e2c7a9d4f1), which do not exist yet at this revision.
_TABLES = {t: SLUG_TABLES[t] for t in ("worlds", "campaigns", "maps", "notes", "session_chats", "articles")}


def upgrade() -> None:
    bind = op.get_bind()
    for table, (scope_col, fallback) in _TABLES.items():
        op.execute(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS slug TEXT NULL")
        scope_sql = scope_col or "NULL"
        rows = bind.execute(
            sa.text(f"SELECT id, {scope_sql} AS scope, name FROM {table} ORDER BY created_at, id")
        ).all()
        slugs = assign_slugs(((r.id, r.scope, r.name) for r in rows), fallback)
        if slugs:
            bind.execute(
                sa.text(f"UPDATE {table} SET slug = :slug WHERE id = :id"),
                [{"id": row_id, "slug": slug} for row_id, slug in slugs.items()],
            )
    for name, table, cols, where in _INDEXES:
        op.execute(
            f"CREATE UNIQUE INDEX IF NOT EXISTS {name} ON {table} {cols}" + (f" WHERE {where}" if where else "")
        )


def downgrade() -> None:
    for name, _table, _cols, _where in _INDEXES:
        op.execute(f"DROP INDEX IF EXISTS {name}")
    for table in _TABLES:
        op.execute(f"ALTER TABLE {table} DROP COLUMN IF EXISTS slug")
