"""The shared battle-map library: maps with no campaign (alembic a1c4e7b9d2f5).

Seeded by Database/Maintainance/scripts/seed_map_library.py. Browsing is
read-only; "Add to campaign" copies the map and its floors into a campaign,
pointing at the SAME background assets (reference, never duplicate - an image
is stored once however many campaigns use it). The copy starts clean: no
tokens, walls, fog or initiative, and carries the library map's tags.
"""
import uuid
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.utils import PaginationDep, get_or_404, paginate
from app.core.database import get_db
from app.models import Campaign, Map, MapFloor, MapTag, Tag
from app.schemas.common import Page, PageMeta
from app.schemas.maps import MapAddToCampaign, MapLibraryFloor, MapLibraryItem, MapRead, MapTagFacet
from app.services.map_tags import filter_by_tags, tags_by_map

router = APIRouter(prefix="/map-library", tags=["maps"])

# Keys of a library map's raw_data worth keeping on a campaign copy (where it came from).
_COPIED_RAW_KEYS = ("library",)


def _library_query(q: Optional[str], tags: list[str]):
    stmt = select(Map).where(Map.campaign_id.is_(None))
    if q:
        pattern = f"%{q.strip()}%"
        tagged = select(MapTag.map_id).join(Tag, Tag.id == MapTag.tag_id).where(
            or_(Tag.value.ilike(pattern), Tag.label.ilike(pattern))
        )
        stmt = stmt.where(or_(Map.name.ilike(pattern), Map.description.ilike(pattern), Map.id.in_(tagged)))
    return filter_by_tags(stmt, tags)


@router.get("", response_model=Page[MapLibraryItem])
async def list_library_maps(
    page: PaginationDep,
    q: Optional[str] = None,
    tags: Annotated[list[str], Query()] = [],
    db: AsyncSession = Depends(get_db),
):
    base = _library_query(q, tags)
    items, meta = await paginate(db, base, base.order_by(Map.name, Map.id), page)
    ids = [m.id for m in items]
    tag_map = await tags_by_map(db, ids)
    floors_by_map: dict[uuid.UUID, list[MapLibraryFloor]] = {i: [] for i in ids}
    if ids:
        floors = (
            await db.execute(select(MapFloor).where(MapFloor.map_id.in_(ids)).order_by(MapFloor.sort_order))
        ).scalars().all()
        for floor in floors:
            floors_by_map[floor.map_id].append(MapLibraryFloor.model_validate(floor))
    out = []
    for m in items:
        item = MapLibraryItem.model_validate(m)
        item.tags = tag_map.get(m.id, [])
        item.floors = floors_by_map.get(m.id, [])
        out.append(item)
    return Page(items=out, meta=PageMeta(**meta))


@router.get("/facets", response_model=list[MapTagFacet])
async def library_tag_facets(
    q: Optional[str] = None,
    tags: Annotated[list[str], Query()] = [],
    db: AsyncSession = Depends(get_db),
):
    """Every tag used by the library maps that match the current search/filters, with counts -
    so a filter chip shows how many maps it would leave rather than how many exist overall."""
    matching = _library_query(q, tags).with_only_columns(Map.id).subquery()
    rows = (
        await db.execute(
            select(Tag.namespace, Tag.value, Tag.label, func.count(MapTag.map_id))
            .join(MapTag, MapTag.tag_id == Tag.id)
            .where(MapTag.map_id.in_(select(matching.c.id)))
            .group_by(Tag.namespace, Tag.value, Tag.label)
            .order_by(Tag.namespace, func.count(MapTag.map_id).desc(), Tag.value)
        )
    ).all()
    return [
        MapTagFacet(tag=f"{ns}:{value}", namespace=ns, value=value, label=label, count=count)
        for ns, value, label, count in rows
    ]


@router.post("/{map_id}/add-to-campaign", response_model=MapRead, status_code=201)
async def add_library_map_to_campaign(map_id: uuid.UUID, payload: MapAddToCampaign, db: AsyncSession = Depends(get_db)):
    src = await get_or_404(db, Map, map_id)
    if src.campaign_id is not None:
        raise HTTPException(status_code=400, detail="Only library maps can be added to a campaign")
    await get_or_404(db, Campaign, payload.campaign_id)

    raw = {k: v for k, v in (src.raw_data or {}).items() if k in _COPIED_RAW_KEYS}
    raw["librarySourceMapId"] = str(src.id)
    copy = Map(
        campaign_id=payload.campaign_id,
        name=(payload.name or src.name).strip() or src.name,
        description=src.description,
        map_kinds=list(src.map_kinds or []),
        setting=src.setting,
        grid_enabled=src.grid_enabled,
        grid_size=src.grid_size,
        grid_color=src.grid_color,
        grid_thickness=src.grid_thickness,
        grid_type=src.grid_type,
        settings=src.settings,
        raw_data=raw,
    )
    db.add(copy)
    await db.flush()

    floors = (
        await db.execute(select(MapFloor).where(MapFloor.map_id == src.id).order_by(MapFloor.sort_order))
    ).scalars().all()
    new_ids: dict[uuid.UUID, uuid.UUID] = {}
    for floor in floors:
        new_floor = MapFloor(
            map_id=copy.id,
            name=floor.name,
            sort_order=floor.sort_order,
            background_asset_id=floor.background_asset_id,
            width=floor.width,
            height=floor.height,
        )
        db.add(new_floor)
        await db.flush()
        new_ids[floor.id] = new_floor.id
    copy.primary_floor_id = new_ids.get(src.primary_floor_id) or next(iter(new_ids.values()), None)

    tag_ids = (await db.execute(select(MapTag.tag_id).where(MapTag.map_id == src.id))).scalars().all()
    for tag_id in tag_ids:
        db.add(MapTag(map_id=copy.id, tag_id=tag_id))

    await db.commit()
    await db.refresh(copy)
    result = MapRead.model_validate(copy)
    result.tags = (await tags_by_map(db, [copy.id])).get(copy.id, [])
    return result
