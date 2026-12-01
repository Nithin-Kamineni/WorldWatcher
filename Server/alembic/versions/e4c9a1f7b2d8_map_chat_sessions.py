"""map_chat_sessions: the map chat's stored conversations (Plan/11 UI9)

Revision ID: e4c9a1f7b2d8
Revises: c7a2e9f4b1d6
Create Date: 2026-12-01 10:00:00.000000

One row per conversation about a map project: the Claude Code session id the next turn resumes,
the model picked in Settings > Map chat, and the messages (JSONB, the wire contract's
StoredChatMessage list). Deleted with the project. 001_schema.sql is updated alongside.
"""
from typing import Sequence, Union

from alembic import op

revision: str = "e4c9a1f7b2d8"
down_revision: Union[str, Sequence[str], None] = "c7a2e9f4b1d6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS map_chat_sessions (
          id                UUID        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
          project_id        UUID        NOT NULL REFERENCES map_projects (id) ON DELETE CASCADE,
          title             TEXT        NOT NULL DEFAULT '',
          claude_session_id TEXT        NULL,
          model             TEXT        NULL,
          messages          JSONB       NOT NULL DEFAULT '[]'::jsonb,
          created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_map_chat_sessions_project_id ON map_chat_sessions (project_id, updated_at DESC)"
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS map_chat_sessions")
