"""assets: allow world_image and article_body_image (Change cover was always failing)

Revision ID: f3b8c2e6a1d4
Revises: d2a7f4c9e1b3
Create Date: 2026-11-27 00:00:00.000000

The upload router (api/routers/assets.py) accepts `world_image` - what the World
Home "Change cover" button and the world dialog send - and `article_body_image`,
what an image pasted into an article body sends. The assets.asset_type CHECK
constraint never learned either, so every such upload wrote its file, then failed
the INSERT with a 409: the cover could not be changed from the UI at all. Found
while replacing the bundled covers (HM9). Same pattern as 9f1d6c3a7e42 and
e8a2f5c1d9b3; 001_schema.sql is updated alongside.

Downgrade re-files any rows of the two new types as 'other' before restoring the
old constraint, since the old one would reject them.
"""
from typing import Sequence, Union

from alembic import op

revision: str = "f3b8c2e6a1d4"
down_revision: Union[str, Sequence[str], None] = "d2a7f4c9e1b3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_TYPES = (
    "'creature_portrait','creature_token','item_image','map','npc_portrait',"
    "'faction_image','location_image','spell_image','character_portrait',"
    "'character_token','bastion_facility_image','article_cover_image','other'"
)
NEW_TYPES = (
    "'creature_portrait','creature_token','item_image','map','npc_portrait',"
    "'faction_image','location_image','spell_image','character_portrait',"
    "'character_token','bastion_facility_image','article_cover_image',"
    "'world_image','article_body_image','other'"
)


def upgrade() -> None:
    op.execute("ALTER TABLE assets DROP CONSTRAINT IF EXISTS assets_asset_type_check")
    op.execute(f"ALTER TABLE assets ADD CONSTRAINT assets_asset_type_check CHECK (asset_type IN ({NEW_TYPES}))")


def downgrade() -> None:
    op.execute("UPDATE assets SET asset_type = 'other' WHERE asset_type IN ('world_image', 'article_body_image')")
    op.execute("ALTER TABLE assets DROP CONSTRAINT IF EXISTS assets_asset_type_check")
    op.execute(f"ALTER TABLE assets ADD CONSTRAINT assets_asset_type_check CHECK (asset_type IN ({OLD_TYPES}))")
