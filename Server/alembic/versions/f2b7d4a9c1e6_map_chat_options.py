"""map_chat_sessions.options: the chat's switches (Plan/11 UI10)

Revision ID: f2b7d4a9c1e6
Revises: e4c9a1f7b2d8
Create Date: 2026-12-01 18:00:00.000000

``{generators: bool, allowPython: bool}`` - whether Claude may write and run its own Python
generators in this chat (every run asked first unless allowPython). Missing keys = false.
001_schema.sql is updated alongside.
"""
from typing import Sequence, Union

from alembic import op

revision: str = "f2b7d4a9c1e6"
down_revision: Union[str, Sequence[str], None] = "e4c9a1f7b2d8"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("ALTER TABLE map_chat_sessions ADD COLUMN IF NOT EXISTS options JSONB NOT NULL DEFAULT '{}'::jsonb")


def downgrade() -> None:
    op.execute("ALTER TABLE map_chat_sessions DROP COLUMN IF EXISTS options")
