"""map editor Phase 7 (battlemap mode): the project's map-library row

Revision ID: d8e3f1a6b2c9
Revises: c7d1e4a8f2b6
Create Date: 2026-11-29 16:30:00.000000

- `map_projects.library_map_id`: the map-library row (`maps` with campaign_id NULL) a battlemap
  was saved to. "Save to library" again UPDATES that row (decided 2026-11-29: linked, not a fresh
  copy each time); "Add to campaign" from the library stays a copy, as before.

Everything else Phase 7 stores needs no column: a sent floor is matched by
`map_floors.raw_data.editorFloorId`, the last-sent content hashes ride in
`map_floors.raw_data.editorSend`, lights go to the existing `map_floors.lighting` JSONB, and the
campaign map is the existing `map_projects.linked_map_id`.

001_schema.sql is updated alongside.
"""
from typing import Sequence, Union

from alembic import op

revision: str = "d8e3f1a6b2c9"
down_revision: Union[str, Sequence[str], None] = "c7d1e4a8f2b6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE map_projects ADD COLUMN IF NOT EXISTS library_map_id UUID NULL "
        "REFERENCES maps (id) ON DELETE SET NULL"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE map_projects DROP COLUMN IF EXISTS library_map_id")
