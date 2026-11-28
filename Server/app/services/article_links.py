"""Clean-up for the loose article -> entity reference (F2.6).

`articles.linked_entity_type` / `linked_entity_id` point at a creature, spell, item, faction,
quest or bastion depending on the type, so there is no FK and no ON DELETE to lean on. Every
router that deletes one of those entities calls `unlink_articles` in the same transaction,
before its commit, so an article never outlives what it documents as a dangling link.

The article itself is kept - it is the DM's prose, not a projection of the entity - and only
the link is cleared. Each unlink is recorded as an ordinary article revision, so the World
Manager's history shows it and Restore can put the link back after the entity is restored.
"""

import uuid
from typing import Iterable

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Article
from app.services import revisions


async def unlink_articles(db: AsyncSession, entity_types: Iterable[str], entity_id: uuid.UUID) -> set[uuid.UUID]:
    """Clears the link on every article pointing at (any of `entity_types`, `entity_id`).

    Returns the worlds that got a revision row, for the caller to `revisions.prune` after it
    commits - the same contract as `revisions.record`."""
    types = list(entity_types)
    rows = (
        await db.execute(
            select(Article).where(Article.linked_entity_type.in_(types), Article.linked_entity_id == entity_id)
        )
    ).scalars().all()
    worlds: set[uuid.UUID] = set()
    for article in rows:
        before = revisions.snapshot(article)
        article.linked_entity_type = None
        article.linked_entity_id = None
        world_id = await revisions.record(
            db, article, action="update", before=before, summary="Unlinked - the entry it documented was deleted"
        )
        if world_id is not None:
            worlds.add(world_id)
    return worlds


async def prune_all(db: AsyncSession, world_ids: Iterable[uuid.UUID]) -> None:
    for world_id in world_ids:
        await revisions.prune(db, world_id)
