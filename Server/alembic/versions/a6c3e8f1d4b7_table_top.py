"""worlds.calendar + campaigns.table_state (Plan 12 S10 "At the table")

Revision ID: a6c3e8f1d4b7
Revises: f2b7d4a9c1e6
Create Date: 2026-12-02 18:00:00.000000

- ``worlds.calendar``: the world's minimal calendar (client `types/tableTop.ts` WorldCalendar),
  NULL = the client's default calendar.
- ``campaigns.table_state``: the campaign's in-game clock, party position + trail, journey and
  weather seed (client TableState), opaque JSON the client normalises; NULL = none yet.
- ``campaigns.table_state_updated_at``: when table_state was last written (campaigns.updated_at
  also moves on any other edit, so it can't answer that).

001_schema.sql is updated alongside.
"""
from typing import Sequence, Union

from alembic import op

revision: str = "a6c3e8f1d4b7"
down_revision: Union[str, Sequence[str], None] = "f2b7d4a9c1e6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("ALTER TABLE worlds ADD COLUMN IF NOT EXISTS calendar JSONB NULL")
    op.execute("ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS table_state JSONB NULL")
    op.execute("ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS table_state_updated_at TIMESTAMPTZ NULL")


def downgrade() -> None:
    op.execute("ALTER TABLE campaigns DROP COLUMN IF EXISTS table_state_updated_at")
    op.execute("ALTER TABLE campaigns DROP COLUMN IF EXISTS table_state")
    op.execute("ALTER TABLE worlds DROP COLUMN IF EXISTS calendar")
