"""maps: a shared battle-map library (campaign-less maps) and map tags

Revision ID: a1c4e7b9d2f5
Revises: f3b8c2e6a1d4
Create Date: 2026-11-28 00:00:00.000000

A map with no campaign is a LIBRARY map - the same rule as campaign-less
creatures being the shared compendium. The importer seeds them
(Database/Maintainance/scripts/seed_map_library.py); "Add to campaign" copies
the map row and its floors into a campaign, pointing at the SAME background
assets, so an image is never stored twice.

map_tag joins maps to the shared namespaced `tag` vocabulary, exactly like
random_table_tag / encounter_tag. A campaign copy carries its library map's tags.
001_schema.sql is updated alongside.

Downgrade deletes library maps (their floors cascade) before restoring NOT NULL.
"""
from typing import Sequence, Union

from alembic import op

revision: str = "a1c4e7b9d2f5"
down_revision: Union[str, Sequence[str], None] = "f3b8c2e6a1d4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("ALTER TABLE maps ALTER COLUMN campaign_id DROP NOT NULL")
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS map_tag (
          map_id UUID NOT NULL REFERENCES maps (id) ON DELETE CASCADE,
          tag_id UUID NOT NULL REFERENCES tag (id) ON DELETE CASCADE,
          PRIMARY KEY (map_id, tag_id)
        )
        """
    )
    op.execute("CREATE INDEX IF NOT EXISTS map_tag_tag_id_idx ON map_tag (tag_id)")
    op.execute("CREATE INDEX IF NOT EXISTS maps_library_idx ON maps (name) WHERE campaign_id IS NULL")


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS maps_library_idx")
    op.execute("DROP TABLE IF EXISTS map_tag")
    op.execute("UPDATE maps SET primary_floor_id = NULL WHERE campaign_id IS NULL")
    op.execute("DELETE FROM maps WHERE campaign_id IS NULL")
    op.execute("ALTER TABLE maps ALTER COLUMN campaign_id SET NOT NULL")
