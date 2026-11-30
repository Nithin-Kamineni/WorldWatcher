"""map editor Phase 9: snapshot retention, map templates, saved themes, deletable campaigns

Revision ID: b4f9e2a7c3d1
Revises: d8e3f1a6b2c9
Create Date: 2026-11-29 20:00:00.000000

- `map_project_snapshots.auto`: automatic snapshots (taken before a restore, a canvas resize or
  a terrain re-pull) are kept 10 per project; manual ones until deleted (decided 2026-11-29).
- `map_project_templates`: GLOBAL templates (no world), the document plus its tiles copied to
  `assets/_editor_tiles/_templates/<id>/`. Built-in templates are client-side recipes, not rows.
- `editor_themes`: saved themes (global), `data` = the `.wwtheme.json` body.
- Campaign / world deletes: the FKs that were NO ACTION (creatures_campaign_id_fkey and 15
  others, plus campaigns_world_id_fkey) now CASCADE, so deleting a scratch world with
  homebrew creatures no longer 409s (ED7a 16). Campaign-less rows (the shared compendium,
  the map library) are untouched - they have no campaign to cascade from.

001_schema.sql is updated alongside.
"""
from typing import Sequence, Union

from alembic import op

revision: str = "b4f9e2a7c3d1"
down_revision: Union[str, Sequence[str], None] = "d8e3f1a6b2c9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# (table, column, referenced table)
CASCADE_FKS = [
    ("bastions", "campaign_id", "campaigns"),
    ("characters", "campaign_id", "campaigns"),
    ("combats", "campaign_id", "campaigns"),
    ("creatures", "campaign_id", "campaigns"),
    ("effects", "campaign_id", "campaigns"),
    ("encounters", "campaign_id", "campaigns"),
    ("faction_relations", "campaign_id", "campaigns"),
    ("factions", "campaign_id", "campaigns"),
    ("generators", "campaign_id", "campaigns"),
    ("items", "campaign_id", "campaigns"),
    ("locations", "campaign_id", "campaigns"),
    ("maps", "campaign_id", "campaigns"),
    ("quests", "campaign_id", "campaigns"),
    ("random_tables", "campaign_id", "campaigns"),
    ("spells", "campaign_id", "campaigns"),
    ("token_library", "campaign_id", "campaigns"),
    ("campaigns", "world_id", "worlds"),
]


def _set_fk(table: str, column: str, ref: str, on_delete: str) -> None:
    name = f"{table}_{column}_fkey"
    op.execute(f"ALTER TABLE {table} DROP CONSTRAINT IF EXISTS {name}")
    op.execute(
        f"ALTER TABLE {table} ADD CONSTRAINT {name} FOREIGN KEY ({column}) "
        f"REFERENCES {ref}(id) ON DELETE {on_delete}"
    )


def upgrade() -> None:
    op.execute(
        "ALTER TABLE map_project_snapshots ADD COLUMN IF NOT EXISTS auto BOOLEAN NOT NULL DEFAULT FALSE"
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS map_project_templates (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            name TEXT NOT NULL,
            mode TEXT NOT NULL,
            width INTEGER NOT NULL,
            height INTEGER NOT NULL,
            document JSONB NOT NULL,
            description TEXT NULL,
            thumbnail_asset_id UUID NULL REFERENCES assets(id) ON DELETE SET NULL,
            source_project_id UUID NULL REFERENCES map_projects(id) ON DELETE SET NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS editor_themes (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            name TEXT NOT NULL,
            data JSONB NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    for table, column, ref in CASCADE_FKS:
        _set_fk(table, column, ref, "CASCADE")


def downgrade() -> None:
    for table, column, ref in CASCADE_FKS:
        _set_fk(table, column, ref, "NO ACTION")
    op.execute("DROP TABLE IF EXISTS editor_themes")
    op.execute("DROP TABLE IF EXISTS map_project_templates")
    op.execute("ALTER TABLE map_project_snapshots DROP COLUMN IF EXISTS auto")
