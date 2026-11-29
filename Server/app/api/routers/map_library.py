"""The shared battle-map library: maps with no campaign (alembic a1c4e7b9d2f5).

Seeded by Database/Maintainance/scripts/seed_map_library.py. "Add to campaign"
copies the map and its floors into a campaign, pointing at the SAME background
assets (reference, never duplicate - an image is stored once however many
campaigns use it). The copy starts clean: no tokens, fog or initiative (walls, doors
and lights saved from the editor DO come along - Phase 7),
and carries the library map's tags and grid calibration (ML2).

`/suggest` ranks the library against an encounter (ML3, services/map_tags.py).
PATCH / DELETE edit the library itself (ML4). An edit stamps
raw_data.library.editedAt so a re-seed keeps it; nothing is written back to
manifest.json.
"""
import uuid
from datetime import datetime, timezone
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.utils import PaginationDep, get_or_404, paginate
from app.core.database import get_db
from app.models import (
    Asset,
    Campaign,
    Encounter,
    EncounterCombatBlock,
    EncounterTag,
    Location,
    Map,
    MapFloor,
    MapTag,
    Tag,
)
from app.schemas.common import Page, PageMeta
from app.schemas.maps import (
    MapAddToCampaign,
    MapLibraryFloor,
    MapLibraryItem,
    MapLibrarySuggestion,
    MapLibrarySuggestions,
    MapLibraryUpdate,
    MapRead,
    MapTagFacet,
)
from app.services.map_tags import (
    encounter_signals,
    filter_by_tags,
    flatten_signals,
    rank_maps,
    set_map_tags,
    split_tag,
    tags_by_map,
)

router = APIRouter(prefix="/map-library", tags=["maps"])

# Keys of a library map's raw_data worth keeping on a campaign copy (where it came from).
_COPIED_RAW_KEYS = ("library",)
# Keys of a library FLOOR's raw_data a copy keeps: the pinned canvas is what makes a
# calibrated grid line up with the squares on the image (services/map_grid.py).
_COPIED_FLOOR_RAW_KEYS = ("authoredStage",)


def _library_query(q: Optional[str], tags: list[str]):
    stmt = select(Map).where(Map.campaign_id.is_(None))
    if q:
        pattern = f"%{q.strip()}%"
        tagged = select(MapTag.map_id).join(Tag, Tag.id == MapTag.tag_id).where(
            or_(Tag.value.ilike(pattern), Tag.label.ilike(pattern))
        )
        stmt = stmt.where(or_(Map.name.ilike(pattern), Map.description.ilike(pattern), Map.id.in_(tagged)))
    return filter_by_tags(stmt, tags)


async def _library_items(db: AsyncSession, maps: list, cls=MapLibraryItem) -> list:
    """Browse cards: each map with its tags and floors, in two queries."""
    ids = [m.id for m in maps]
    tag_map = await tags_by_map(db, ids)
    floors_by_map: dict = {i: [] for i in ids}
    if ids:
        floors = (
            await db.execute(select(MapFloor).where(MapFloor.map_id.in_(ids)).order_by(MapFloor.sort_order))
        ).scalars().all()
        for floor in floors:
            floors_by_map[floor.map_id].append(MapLibraryFloor.model_validate(floor))
    out = []
    for m in maps:
        item = cls.model_validate(m)
        item.tags = tag_map.get(m.id, [])
        item.floors = floors_by_map.get(m.id, [])
        out.append(item)
    return out


async def _get_library_map(db: AsyncSession, map_id: uuid.UUID) -> Map:
    obj = await get_or_404(db, Map, map_id)
    if obj.campaign_id is not None:
        raise HTTPException(status_code=400, detail="Not a library map")
    return obj


@router.get("", response_model=Page[MapLibraryItem])
async def list_library_maps(
    page: PaginationDep,
    q: Optional[str] = None,
    tags: Annotated[list[str], Query()] = [],
    db: AsyncSession = Depends(get_db),
):
    base = _library_query(q, tags)
    items, meta = await paginate(db, base, base.order_by(Map.name, Map.id), page)
    return Page(items=await _library_items(db, list(items)), meta=PageMeta(**meta))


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


@router.get("/suggest", response_model=MapLibrarySuggestions)
async def suggest_library_maps(
    encounter_id: Optional[uuid.UUID] = None,
    tags: Annotated[list[str], Query()] = [],
    limit: int = Query(24, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
):
    """Library maps ranked for an encounter: its env/site/"good for"/light/theme signals
    (encounter_signals) scored against each map's tags (score_map). Extra `tags`, in the
    library's own namespaces, add to what the encounter asks for - or stand alone without one."""
    library_tag_ids = select(MapTag.tag_id).join(Map, Map.id == MapTag.map_id).where(Map.campaign_id.is_(None))
    vocab: dict = {}
    for ns, value in (await db.execute(select(Tag.namespace, Tag.value).where(Tag.id.in_(library_tag_ids)))).all():
        vocab.setdefault(ns, set()).add(value)

    signal_tags: list = list(tags)
    texts: list = []
    primary_type = lighting = None
    encounter: Optional[Encounter] = None
    if encounter_id is not None:
        encounter = await get_or_404(db, Encounter, encounter_id)
        enc_tags = (
            await db.execute(
                select(Tag.namespace, Tag.value)
                .join(EncounterTag, EncounterTag.tag_id == Tag.id)
                .where(EncounterTag.encounter_id == encounter.id)
            )
        ).all()
        signal_tags += [f"{ns}:{v}" for ns, v in enc_tags] + list(encounter.tags or [])
        texts += [encounter.name, encounter.theme, encounter.environment, encounter.description, encounter.objective]
        texts += list(encounter.possible_locations or [])
        primary_type = encounter.primary_type
        if encounter.location_id:
            location = await db.get(Location, encounter.location_id)
            if location:
                texts += [location.name, location.location_type]
        block = await db.get(EncounterCombatBlock, encounter.id)
        if block:
            lighting = block.lighting
            texts.append(block.terrain_type)
            features = block.terrain_features if isinstance(block.terrain_features, list) else []
            texts += [f if isinstance(f, str) else (f.get("name") if isinstance(f, dict) else None) for f in features]

    wanted = encounter_signals(signal_tags, texts, primary_type, lighting, vocab)
    result = MapLibrarySuggestions(
        encounter_id=encounter.id if encounter else None,
        encounter_name=encounter.name if encounter else None,
        wanted=flatten_signals(wanted),
    )
    if not wanted:
        return result

    rows = (
        await db.execute(
            select(Map.id, Map.name, Tag.namespace, Tag.value)
            .join(MapTag, MapTag.map_id == Map.id)
            .join(Tag, Tag.id == MapTag.tag_id)
            .where(Map.campaign_id.is_(None))
        )
    ).all()
    candidates: dict = {}
    for map_id, name, ns, value in rows:
        candidates.setdefault(map_id, (name, []))[1].append(f"{ns}:{value}")
    ranked = rank_maps(wanted, candidates, limit)
    if not ranked:
        return result
    by_id = {m.id: m for m in (await db.execute(select(Map).where(Map.id.in_([r[0] for r in ranked])))).scalars().all()}
    items = await _library_items(db, [by_id[r[0]] for r in ranked if r[0] in by_id], MapLibrarySuggestion)
    scores = {map_id: (score, matched) for map_id, score, matched in ranked}
    for item in items:
        item.score, item.matched = scores[item.id]
    result.items = items
    return result


@router.patch("/{map_id}", response_model=MapLibraryItem)
async def update_library_map(map_id: uuid.UUID, payload: MapLibraryUpdate, db: AsyncSession = Depends(get_db)):
    obj = await _get_library_map(db, map_id)
    data = payload.model_dump(exclude_unset=True)
    if "name" in data:
        name = (data["name"] or "").strip()
        if not name:
            raise HTTPException(status_code=422, detail="A library map needs a name")
        obj.name = name
    if "description" in data:
        obj.description = (data["description"] or "").strip() or None
    if data.get("tags") is not None:
        bad = [t for t in data["tags"] if not split_tag(t)]
        if bad:
            raise HTTPException(status_code=422, detail=f"Tags must be namespace:value - got {', '.join(bad)}")
        await set_map_tags(db, obj.id, data["tags"])
    # Marks the map as hand-edited so a re-seed from manifest.json keeps these edits.
    raw = dict(obj.raw_data or {})
    library = dict(raw.get("library") or {})
    library["editedAt"] = datetime.now(timezone.utc).isoformat()
    raw["library"] = library
    obj.raw_data = raw
    obj.updated_at = func.now()
    await db.commit()
    await db.refresh(obj)
    return (await _library_items(db, [obj]))[0]


@router.delete("/{map_id}", status_code=204)
async def delete_library_map(map_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    """Deletes the library entry, its floors and tags. Campaign copies are separate map rows
    that point at the same asset rows, so they keep working: an asset row is removed only
    when no floor anywhere still uses it, and the image file on disk is never touched (it is
    the seed's source - see seed_map_library.py)."""
    obj = await _get_library_map(db, map_id)
    asset_ids = set(
        (await db.execute(select(MapFloor.background_asset_id).where(MapFloor.map_id == obj.id))).scalars().all()
    )
    await db.execute(update(Map).where(Map.id == obj.id).values(primary_floor_id=None))
    await db.delete(obj)
    await db.flush()
    for asset_id in asset_ids:
        still_used = (
            await db.execute(select(func.count()).select_from(MapFloor).where(MapFloor.background_asset_id == asset_id))
        ).scalar_one()
        if still_used:
            continue
        asset = await db.get(Asset, asset_id)
        if asset is None:
            continue
        try:
            async with db.begin_nested():
                await db.delete(asset)
        except IntegrityError:  # still referenced elsewhere (a token image, a portrait) - keep it
            pass
    await db.commit()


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
    new_ids: dict = {}
    for floor in floors:
        floor_raw = {k: v for k, v in (floor.raw_data or {}).items() if k in _COPIED_FLOOR_RAW_KEYS}
        new_floor = MapFloor(
            map_id=copy.id,
            name=floor.name,
            sort_order=floor.sort_order,
            background_asset_id=floor.background_asset_id,
            width=floor.width,
            height=floor.height,
            # Phase 7: a library map saved from the editor carries its walls, doors and lights -
            # they are part of the map, not play state (seeded maps have none).
            walls=floor.walls,
            doors=floor.doors,
            lighting=floor.lighting,
            raw_data=floor_raw or None,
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
