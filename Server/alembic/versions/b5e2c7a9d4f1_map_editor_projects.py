"""map editor Phase 1: map_projects, their tiles and snapshots, editor_assets, tile pyramids

Revision ID: b5e2c7a9d4f1
Revises: e1b5c8d2a7f3
Create Date: 2026-11-28 22:00:00.000000

The map editor (Plan/05 §1-3, Plan/phase1-api-contract.md) needs somewhere to keep an
editable map: a JSON document plus sparse, content-addressed raster tiles that live as
files on disk (`assets/_editor_tiles/<project>/<hash>`), with cheap named snapshots that
share those tiles. Exports are stitched server-side and stored as ordinary `assets` rows
(new asset_type `map_export`) with a 512² WebP mip pyramid for the play map to stream
(`asset_tile_pyramids`). `editor_assets` is the stamp/texture catalogue; Phase 1 only
creates the table - its endpoints arrive in Phase 4. `editor_asset` joins the asset_type
CHECK now so the seeding script can file its images under it.

Map projects carry a readable slug (services/slugs.py), unique per world.

Purely additive: five new tables, one new unique index, two more allowed asset types.
Downgrade drops the tables and re-files any rows of the two new asset types as 'other'
before restoring the old CHECK, which would reject them (same pattern as f3b8c2e6a1d4).

001_schema.sql is updated alongside.
"""
from typing import Sequence, Union

from alembic import op

revision: str = "b5e2c7a9d4f1"
down_revision: Union[str, Sequence[str], None] = "e1b5c8d2a7f3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_TYPES = (
    "'creature_portrait','creature_token','item_image','map','npc_portrait',"
    "'faction_image','location_image','spell_image','character_portrait',"
    "'character_token','bastion_facility_image','article_cover_image',"
    "'world_image','article_body_image','other'"
)
NEW_TYPES = (
    "'creature_portrait','creature_token','item_image','map','npc_portrait',"
    "'faction_image','location_image','spell_image','character_portrait',"
    "'character_token','bastion_facility_image','article_cover_image',"
    "'world_image','article_body_image','map_export','editor_asset','other'"
)


def upgrade() -> None:
    op.execute("ALTER TABLE assets DROP CONSTRAINT IF EXISTS assets_asset_type_check")
    op.execute(f"ALTER TABLE assets ADD CONSTRAINT assets_asset_type_check CHECK (asset_type IN ({NEW_TYPES}))")

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS map_projects (
          id                 UUID        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
          world_id           UUID        NOT NULL REFERENCES worlds (id) ON DELETE CASCADE,
          campaign_id        UUID        NULL REFERENCES campaigns (id) ON DELETE SET NULL,
          parent_project_id  UUID        NULL REFERENCES map_projects (id) ON DELETE SET NULL,
          mode               TEXT        NOT NULL CHECK (mode IN ('atlas','battlemap')),
          name               TEXT        NOT NULL,
          slug               TEXT        NULL,
          width              INTEGER     NOT NULL,
          height             INTEGER     NOT NULL,
          document           JSONB       NOT NULL,
          thumbnail_asset_id UUID        NULL REFERENCES assets (id),
          rendered_asset_id  UUID        NULL REFERENCES assets (id),
          linked_map_id      UUID        NULL REFERENCES maps (id) ON DELETE SET NULL,
          revision           INTEGER     NOT NULL DEFAULT 1,
          created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    op.execute("CREATE INDEX IF NOT EXISTS map_projects_world_id_idx ON map_projects (world_id, updated_at DESC)")
    op.execute("CREATE INDEX IF NOT EXISTS map_projects_campaign_id_idx ON map_projects (campaign_id)")
    op.execute("CREATE UNIQUE INDEX IF NOT EXISTS map_projects_world_slug_uidx ON map_projects (world_id, slug)")

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS map_project_tiles (
          project_id UUID        NOT NULL REFERENCES map_projects (id) ON DELETE CASCADE,
          hash       TEXT        NOT NULL,
          path       TEXT        NOT NULL,
          size_bytes INTEGER     NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (project_id, hash)
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS map_project_snapshots (
          id         UUID        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
          project_id UUID        NOT NULL REFERENCES map_projects (id) ON DELETE CASCADE,
          name       TEXT        NOT NULL,
          document   JSONB       NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS map_project_snapshots_project_idx ON map_project_snapshots (project_id, created_at DESC)"
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS editor_assets (
          id                   UUID    NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
          source               TEXT    NOT NULL,
          kind                 TEXT    NOT NULL,
          pack                 TEXT    NULL,
          set_name             TEXT    NULL,
          category             TEXT    NULL,
          name                 TEXT    NOT NULL,
          tags                 TEXT[]  NOT NULL DEFAULT '{}',
          asset_id             UUID    NOT NULL REFERENCES assets (id),
          colour_mask_asset_id UUID    NULL REFERENCES assets (id),
          width                INTEGER NULL,
          height               INTEGER NULL,
          anchor_x             REAL    NULL DEFAULT 0.5,
          anchor_y             REAL    NULL DEFAULT 1.0,
          default_scale        REAL    NULL DEFAULT 1,
          paintable            BOOLEAN NULL DEFAULT false,
          custom_colours       INTEGER NULL DEFAULT 0,
          campaign_id          UUID    NULL,
          is_favorite          BOOLEAN NULL DEFAULT false,
          raw_data             JSONB   NULL
        )
        """
    )
    op.execute("CREATE INDEX IF NOT EXISTS editor_assets_kind_pack_idx ON editor_assets (kind, pack, set_name)")
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS asset_tile_pyramids (
          asset_id  UUID    NOT NULL PRIMARY KEY REFERENCES assets (id) ON DELETE CASCADE,
          levels    INTEGER NOT NULL,
          tile_size INTEGER NOT NULL DEFAULT 512,
          width     INTEGER NOT NULL,
          height    INTEGER NOT NULL,
          dir       TEXT    NOT NULL
        )
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS asset_tile_pyramids")
    op.execute("DROP TABLE IF EXISTS editor_assets")
    op.execute("DROP TABLE IF EXISTS map_project_snapshots")
    op.execute("DROP TABLE IF EXISTS map_project_tiles")
    op.execute("DROP TABLE IF EXISTS map_projects")
    op.execute("UPDATE assets SET asset_type = 'other' WHERE asset_type IN ('map_export', 'editor_asset')")
    op.execute("ALTER TABLE assets DROP CONSTRAINT IF EXISTS assets_asset_type_check")
    op.execute(f"ALTER TABLE assets ADD CONSTRAINT assets_asset_type_check CHECK (asset_type IN ({OLD_TYPES}))")
