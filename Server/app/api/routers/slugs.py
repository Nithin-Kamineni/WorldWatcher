"""Turns the segments of a client URL back into ids (R8).

`GET /slugs/resolve?world=eboron&campaign=the-last-war&map=abandoned-church` answers
`{"world": {"id": ..., "slug": "eboron"}, "campaign": {...}, "map": {...}, ...}`. Each value
may be a slug or a legacy UUID - a UUID answers with the row's slug, which is how the client
redirects an old bookmark to its readable form. Each level is looked up inside the scope
the level above resolved to (see app/services/slugs.py); anything not found is null.

The client only calls this when its stores have not loaded the row yet (a cold deep link,
the shell-less player view) - normally the slug is already in memory.
"""
import uuid
from typing import Any, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.models.article import Article
from app.models.campaign import Campaign
from app.models.map_projects import MapProject
from app.models.maps import Map
from app.models.note import Note
from app.models.session_chat import SessionChat
from app.models.world import World
from app.services.slugs import looks_like_uuid

router = APIRouter(prefix="/slugs", tags=["slugs"])


class SlugRef(BaseModel):
    id: uuid.UUID
    slug: Optional[str] = None


class SlugResolution(BaseModel):
    world: Optional[SlugRef] = None
    campaign: Optional[SlugRef] = None
    map: Optional[SlugRef] = None
    note: Optional[SlugRef] = None
    chat: Optional[SlugRef] = None
    article: Optional[SlugRef] = None
    project: Optional[SlugRef] = None


async def _find(db: AsyncSession, model: Any, value: Optional[str], scope_col: Optional[str], scope_id: Any) -> Optional[SlugRef]:
    if not value:
        return None
    stmt = select(model.id, model.slug)
    if looks_like_uuid(value):
        stmt = stmt.where(model.id == uuid.UUID(value))
    else:
        stmt = stmt.where(model.slug == value.lower())
        if scope_col is not None:
            if scope_id is None:
                return None
            stmt = stmt.where(getattr(model, scope_col) == scope_id)
    row = (await db.execute(stmt.limit(1))).first()
    return SlugRef(id=row[0], slug=row[1]) if row else None


@router.get("/resolve", response_model=SlugResolution)
async def resolve_slugs(
    world: Optional[str] = None,
    campaign: Optional[str] = None,
    map: Optional[str] = None,
    note: Optional[str] = None,
    chat: Optional[str] = None,
    article: Optional[str] = None,
    project: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
):
    w = await _find(db, World, world, None, None)
    world_id = w.id if w else None
    c = await _find(db, Campaign, campaign, "world_id", world_id)
    campaign_id = c.id if c else None
    return SlugResolution(
        world=w,
        campaign=c,
        map=await _find(db, Map, map, "campaign_id", campaign_id),
        note=await _find(db, Note, note, "campaign_id", campaign_id),
        chat=await _find(db, SessionChat, chat, "campaign_id", campaign_id),
        article=await _find(db, Article, article, "world_id", world_id),
        project=await _find(db, MapProject, project, "world_id", world_id),
    )
