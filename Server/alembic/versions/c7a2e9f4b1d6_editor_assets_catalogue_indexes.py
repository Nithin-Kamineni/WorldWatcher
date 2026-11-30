"""editor_assets: indexes for the paged catalogue (Plan/09 s5.6)

Revision ID: c7a2e9f4b1d6
Revises: b4f9e2a7c3d1
Create Date: 2026-11-29 22:00:00.000000

The client stops loading the whole stamp catalogue and pages it from the server, which now
filters by style tag (``tags && ARRAY['style:...']``), tag containment and source. At ~45k rows
(Forgotten Adventures + the ink symbol banks) that wants:

- a GIN index on ``tags`` (array overlap / containment), and
- a btree on ``source`` (kind filters are equality / prefix LIKE on it).

``kind`` is already the leading column of ``editor_assets_kind_pack_idx``.
001_schema.sql is updated alongside.
"""
from typing import Sequence, Union

from alembic import op

revision: str = "c7a2e9f4b1d6"
down_revision: Union[str, Sequence[str], None] = "b4f9e2a7c3d1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("CREATE INDEX IF NOT EXISTS editor_assets_tags_gin_idx ON editor_assets USING gin (tags)")
    op.execute("CREATE INDEX IF NOT EXISTS editor_assets_source_idx ON editor_assets (source text_pattern_ops)")


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS editor_assets_source_idx")
    op.execute("DROP INDEX IF EXISTS editor_assets_tags_gin_idx")
