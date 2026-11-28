"""Map tags: read them in bulk and filter maps by them.

Tags live in the shared namespaced `tag` vocabulary (env:forest, site:tavern, ...)
joined through `map_tag`. Filtering is faceted the way the random-table browser
reads: tags in the SAME namespace are alternatives (OR), different namespaces
narrow (AND) - "env:forest OR env:swamp, AND light:night".
"""
import uuid
from collections import defaultdict
from typing import Iterable, Optional

from sqlalchemy import Select, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Map, MapTag, Tag


def split_tag(raw: str) -> Optional[tuple[str, str]]:
    namespace, sep, value = raw.strip().partition(":")
    if not sep or not namespace or not value:
        return None
    return namespace.strip().lower(), value.strip().lower()


async def tags_by_map(db: AsyncSession, map_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, list[str]]:
    ids = list(map_ids)
    out: dict[uuid.UUID, list[str]] = defaultdict(list)
    if not ids:
        return out
    rows = (
        await db.execute(
            select(MapTag.map_id, Tag.namespace, Tag.value)
            .join(Tag, Tag.id == MapTag.tag_id)
            .where(MapTag.map_id.in_(ids))
            .order_by(Tag.namespace, Tag.value)
        )
    ).all()
    for map_id, namespace, value in rows:
        out[map_id].append(f"{namespace}:{value}")
    return out


def filter_by_tags(stmt: Select, tags: Iterable[str]) -> Select:
    by_namespace: dict[str, list[str]] = defaultdict(list)
    for raw in tags:
        parsed = split_tag(raw)
        if parsed:
            by_namespace[parsed[0]].append(parsed[1])
    for namespace, values in by_namespace.items():
        matching = (
            select(MapTag.map_id)
            .join(Tag, Tag.id == MapTag.tag_id)
            .where(Tag.namespace == namespace, Tag.value.in_(values))
        )
        stmt = stmt.where(Map.id.in_(matching))
    return stmt
