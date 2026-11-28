"""articles: shop stock as references into the item compendium

Revision ID: c7e2a9f4b1d6
Revises: a1c4e7b9d2f5
Create Date: 2026-11-28 12:00:00.000000

A shop is an ordinary Places article (category 'building'). What it sells is a
join from that article to `items` - one row per stocked item, carrying only the
shop-specific facts (how many, this shop's asking price, shelf order). The
item's name, rarity and rules text are never copied: "reference, never
duplicate". Both FKs cascade, so deleting the shop or the item drops the row.

001_schema.sql is updated alongside.
"""
from typing import Sequence, Union

from alembic import op

revision: str = "c7e2a9f4b1d6"
down_revision: Union[str, Sequence[str], None] = "a1c4e7b9d2f5"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS article_stock_items (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          article_id UUID NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
          item_id UUID NOT NULL REFERENCES items (id) ON DELETE CASCADE,
          quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 0),
          price_gp NUMERIC,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          UNIQUE (article_id, item_id)
        )
        """
    )
    op.execute("CREATE INDEX IF NOT EXISTS article_stock_items_item_id_idx ON article_stock_items (item_id)")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS article_stock_items")
