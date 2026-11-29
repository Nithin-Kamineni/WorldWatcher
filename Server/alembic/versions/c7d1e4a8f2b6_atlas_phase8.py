"""map editor Phase 8 (atlas mode): player render, hero map, faction colours, world-level usage

Revision ID: c7d1e4a8f2b6
Revises: b5e2c7a9d4f1
Create Date: 2026-11-29 15:00:00.000000

- `map_projects.player_asset_id`: the export players see - the same render without GM-only
  layers (Plan Q4). The Atlas viewer streams its pyramid in "preview as players".
- `worlds.hero_project_id`: the atlas map the world's Atlas page shows big (1R). NULL = the most
  recently edited top-level atlas map.
- `factions.color`: a territory linked to a faction takes its colour (5R). NULL = a colour hashed
  from the id (services/atlas_links.py `faction_fallback_colour`, mirrored in the client).
- `item_usage.world_id`: atlas maps belong to a world, not a campaign, so name-table rolls from
  them had nowhere to go (checklist ED6a 13). A row is now campaign-scoped OR world-scoped
  (CHECK), with a partial unique index for the world-scoped upsert.

Purely additive except `item_usage.campaign_id` losing NOT NULL. Downgrade deletes world-scoped
usage rows first (they would violate the restored NOT NULL).

001_schema.sql is updated alongside.
"""
from typing import Sequence, Union

from alembic import op

revision: str = "c7d1e4a8f2b6"
down_revision: Union[str, Sequence[str], None] = "b5e2c7a9d4f1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("ALTER TABLE map_projects ADD COLUMN IF NOT EXISTS player_asset_id UUID NULL REFERENCES assets (id)")
    op.execute(
        "ALTER TABLE worlds ADD COLUMN IF NOT EXISTS hero_project_id UUID NULL "
        "REFERENCES map_projects (id) ON DELETE SET NULL"
    )
    op.execute("ALTER TABLE factions ADD COLUMN IF NOT EXISTS color TEXT NULL")
    op.execute(
        "ALTER TABLE item_usage ADD COLUMN IF NOT EXISTS world_id UUID NULL REFERENCES worlds (id) ON DELETE CASCADE"
    )
    op.execute("ALTER TABLE item_usage ALTER COLUMN campaign_id DROP NOT NULL")
    op.execute(
        "ALTER TABLE item_usage ADD CONSTRAINT ck_item_usage_scope "
        "CHECK (campaign_id IS NOT NULL OR world_id IS NOT NULL)"
    )
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_item_usage_world_kind_item "
        "ON item_usage (world_id, kind, item_id) WHERE campaign_id IS NULL"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS uq_item_usage_world_kind_item")
    op.execute("ALTER TABLE item_usage DROP CONSTRAINT IF EXISTS ck_item_usage_scope")
    op.execute("DELETE FROM item_usage WHERE campaign_id IS NULL")
    op.execute("ALTER TABLE item_usage ALTER COLUMN campaign_id SET NOT NULL")
    op.execute("ALTER TABLE item_usage DROP COLUMN IF EXISTS world_id")
    op.execute("ALTER TABLE factions DROP COLUMN IF EXISTS color")
    op.execute("ALTER TABLE worlds DROP COLUMN IF EXISTS hero_project_id")
    op.execute("ALTER TABLE map_projects DROP COLUMN IF EXISTS player_asset_id")
