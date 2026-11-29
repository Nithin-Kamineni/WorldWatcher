"""Battlemap -> play map (map editor Phase 7, Plan/05 §5.1; decisions 2, 3, 8, 10, 11).

 - POST /map-projects/{id}/send     "Send to campaign map": create or UPDATE the project's linked
   campaign map. Editor floor N -> the map_floors row whose raw_data.editorFloorId matches; the
   field rule (what is replaced, kept or asked about) is services/battlemap_send.merge_floor.
   Tokens are never touched. 409 {conflicts} writes nothing; the dialog asks and resends.
 - POST /map-projects/{id}/library  "Save to library": create or UPDATE the project's library map
   (campaign_id NULL). "Add to campaign" from the library stays a copy (map_library.py).
 - GET  /map-projects/{id}/send-target  what the send dialog shows before it renders.
 - GET  /map-sources?map_ids=...     which maps came from an editor project ("Edit in editor").
 - GET  /maps/{map_id}/floors/{floor_id}/player  the player-safe floor (services/floor_visibility).

The images are ordinary export-job renders (variant `floor`, which fills no project column); the
client renders each floor, then posts the asset ids with the geometry it computed
(editor/core/battle/sendMath.ts + toMapFloor.ts). Reference, never duplicate: the map row is
LINKED to the project, never a copy of it.
"""
import uuid
from datetime import datetime, timezone
from typing import Annotated, Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routers.map_library import _library_items
from app.api.utils import get_or_404
from app.core.database import get_db
from app.models import Asset, Campaign, Map, MapFloor
from app.models.map_projects import MapProject
from app.schemas.battlemap_send import (
    KeptFloor,
    LibrarySaveRequest,
    LibrarySaveResult,
    MapSource,
    PlayerFloor,
    SendConflict,
    SendFloor,
    SendRequest,
    SendResult,
    SendTarget,
)
from app.schemas.maps import MapFloorRead, MapRead
from app.services.battlemap_send import FLOOR_KEY, SEND_KEY, merge_floor
from app.services.floor_visibility import player_floor
from app.services.map_tags import set_map_tags, split_tag, tags_by_map
from app.ws.manager import manager

router = APIRouter(tags=["map-projects"])


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


async def _battlemap(db: AsyncSession, project_id: uuid.UUID) -> MapProject:
    project = await get_or_404(db, MapProject, project_id)
    if project.mode != "battlemap":
        raise HTTPException(status_code=422, detail="Only battlemaps are sent to a play map")
    return project


async def _check_floors(db: AsyncSession, floors: list[SendFloor]) -> None:
    ids = [f.editor_floor_id for f in floors]
    if len(set(ids)) != len(ids):
        raise HTTPException(status_code=422, detail="Duplicate editor_floor_id")
    asset_ids = {f.asset_id for f in floors}
    found = set((await db.execute(select(Asset.id).where(Asset.id.in_(asset_ids)))).scalars().all())
    missing = asset_ids - found
    if missing:
        raise HTTPException(status_code=422, detail=f"Unknown asset(s): {', '.join(sorted(map(str, missing)))}")


def _floor_dict(f: MapFloor) -> dict[str, Any]:
    return {"walls": f.walls, "doors": f.doors, "lighting": f.lighting, "raw_data": f.raw_data}


def _incoming(f: SendFloor) -> dict[str, Any]:
    return {"walls": f.walls, "doors": f.doors, "lighting": f.lighting}


async def _map_floors(db: AsyncSession, map_id: uuid.UUID) -> list[MapFloor]:
    return list((await db.execute(select(MapFloor).where(MapFloor.map_id == map_id).order_by(MapFloor.sort_order, MapFloor.created_at))).scalars().all())


def _by_editor_id(floors: list[MapFloor]) -> dict[str, MapFloor]:
    out: dict[str, MapFloor] = {}
    for f in floors:
        key = (f.raw_data or {}).get(FLOOR_KEY) if isinstance(f.raw_data, dict) else None
        if isinstance(key, str) and key not in out:
            out[key] = f
    return out


def _write_floor(row: MapFloor, f: SendFloor, project_id: uuid.UUID, walls: Any, doors: Any, lighting: Any, record: Optional[dict]) -> None:
    """Image, size, name, order and the pinned stage are always the editor's; every raw_data key
    the editor doesn't own (fog, initiative, encounterSnapshot, ...) is kept."""
    row.name = f.name
    row.sort_order = f.sort_order
    row.background_asset_id = f.asset_id
    row.width = f.width
    row.height = f.height
    row.walls = walls
    row.doors = doors
    row.lighting = lighting
    raw = dict(row.raw_data) if isinstance(row.raw_data, dict) else {}
    raw["authoredStage"] = f.authored_stage.model_dump(exclude_none=True)
    raw[FLOOR_KEY] = f.editor_floor_id
    if record is not None:
        raw[SEND_KEY] = {**record, "projectId": str(project_id), "assetId": str(f.asset_id), "sentAt": _now()}
    row.raw_data = raw


async def _broadcast(map_obj: Map, floors: list[MapFloor], updated: set[uuid.UUID]) -> None:
    for f in floors:
        if f.id in updated:
            await manager.broadcast(f"floor-{f.id}", {"type": "floor:updated", "data": MapFloorRead.model_validate(f).model_dump(mode="json")})
    message = {"type": "map:updated", "data": MapRead.model_validate(map_obj).model_dump(mode="json")}
    for f in floors:
        await manager.broadcast(f"floor-{f.id}", message)


# ---------------------------------------------------------------- send to campaign map


@router.get("/map-projects/{project_id}/send-target", response_model=SendTarget)
async def send_target(project_id: uuid.UUID, campaign_id: Optional[uuid.UUID] = None, db: AsyncSession = Depends(get_db)):
    """The linked map (only when it is in `campaign_id`, if given) and its floors."""
    project = await _battlemap(db, project_id)
    out = SendTarget(library_map_id=project.library_map_id)
    if project.linked_map_id:
        linked = await db.get(Map, project.linked_map_id)
        if linked is not None and linked.campaign_id is not None and (campaign_id is None or linked.campaign_id == campaign_id):
            out.linked_map = MapRead.model_validate(linked)
            out.floors = [MapFloorRead.model_validate(f) for f in await _map_floors(db, linked.id)]
    return out


@router.post("/map-projects/{project_id}/send", response_model=SendResult)
async def send_to_campaign_map(project_id: uuid.UUID, payload: SendRequest, db: AsyncSession = Depends(get_db)):
    project = await _battlemap(db, project_id)
    campaign = await get_or_404(db, Campaign, payload.campaign_id)
    if campaign.world_id != project.world_id:
        raise HTTPException(status_code=422, detail="That campaign belongs to a different world")
    await _check_floors(db, payload.floors)

    target: Optional[Map] = None
    if payload.map_id is not None:
        target = await get_or_404(db, Map, payload.map_id)
        if target.campaign_id != campaign.id:
            raise HTTPException(status_code=422, detail="map_id is not a map of that campaign")

    existing = await _map_floors(db, target.id) if target else []
    by_key = _by_editor_id(existing)

    merges = []
    conflicts: list[SendConflict] = []
    for f in payload.floors:
        row = by_key.get(f.editor_floor_id)
        merged = merge_floor(_floor_dict(row) if row else None, _incoming(f), f.choice)
        if merged.conflict:
            conflicts.append(SendConflict(editor_floor_id=f.editor_floor_id, map_floor_id=row.id, name=row.name, fields=merged.conflict))
        merges.append((f, row, merged))
    if conflicts:
        return JSONResponse(status_code=409, content={"detail": "The map page changed these floors since the last send", "conflicts": [c.model_dump(mode="json") for c in conflicts]})

    created_map = target is None
    if target is None:
        target = Map(
            campaign_id=campaign.id,
            name=(payload.map_name or project.name).strip() or project.name,
            map_kinds=["battle"],
            grid_enabled=True,
            grid_size=payload.grid_size,
            grid_type="square",
            raw_data={"editorProjectId": str(project.id)},
        )
        db.add(target)
        await db.flush()
    else:
        target.grid_enabled = True
        target.grid_size = payload.grid_size
        target.grid_type = "square"
        raw = dict(target.raw_data) if isinstance(target.raw_data, dict) else {}
        raw["editorProjectId"] = str(project.id)
        target.raw_data = raw

    created_floors: list[str] = []
    updated: set[uuid.UUID] = set()
    touched: set[uuid.UUID] = set()
    for f, row, merged in merges:
        if row is None:
            row = MapFloor(map_id=target.id, name=f.name, sort_order=f.sort_order, background_asset_id=f.asset_id)
            db.add(row)
            created_floors.append(f.editor_floor_id)
        else:
            updated.add(row.id)
        _write_floor(row, f, project.id, merged.walls, merged.doors, merged.lighting, merged.send_record)
        await db.flush()
        touched.add(row.id)

    # Floors only on the map (deleted in the editor, or added on the map page) are kept, after
    # the editor's in their existing order.
    kept = [f for f in existing if f.id not in touched]
    for i, f in enumerate(kept):
        f.sort_order = len(payload.floors) + i
    if target.primary_floor_id is None:
        await db.flush()
        rows = await _map_floors(db, target.id)
        target.primary_floor_id = rows[0].id if rows else None
    target.updated_at = datetime.now(timezone.utc)
    project.linked_map_id = target.id
    await db.commit()
    await db.refresh(target)

    floors = await _map_floors(db, target.id)
    await _broadcast(target, floors, updated)
    result_map = MapRead.model_validate(target)
    result_map.tags = (await tags_by_map(db, [target.id])).get(target.id, [])
    return SendResult(
        map=result_map,
        floors=[MapFloorRead.model_validate(f) for f in floors],
        created_map=created_map,
        created_floors=created_floors,
        kept_floors=[KeptFloor(id=f.id, name=f.name) for f in kept],
    )


# ---------------------------------------------------------------- save to library


@router.post("/map-projects/{project_id}/library", response_model=LibrarySaveResult)
async def save_to_library(project_id: uuid.UUID, payload: LibrarySaveRequest, db: AsyncSession = Depends(get_db)):
    project = await _battlemap(db, project_id)
    await _check_floors(db, payload.floors)
    bad = [t for t in payload.tags if not split_tag(t)]
    if bad:
        raise HTTPException(status_code=422, detail=f"Tags must be namespace:value - got {', '.join(bad)}")

    target: Optional[Map] = None
    if project.library_map_id:
        target = await db.get(Map, project.library_map_id)
        if target is not None and target.campaign_id is not None:
            target = None  # no longer a library map: save a new one
    created = target is None
    source = {"source": "editor", "projectId": str(project.id), "worldId": str(project.world_id), "savedAt": _now()}
    if target is None:
        target = Map(campaign_id=None, name=payload.name.strip(), map_kinds=["battle"], raw_data={"library": source})
        db.add(target)
    else:
        target.name = payload.name.strip()
        raw = dict(target.raw_data) if isinstance(target.raw_data, dict) else {}
        raw["library"] = {**(raw.get("library") if isinstance(raw.get("library"), dict) else {}), **source}
        target.raw_data = raw
    target.description = (payload.description or "").strip() or None
    target.grid_enabled = True
    target.grid_size = payload.grid_size
    target.grid_type = "square"
    target.updated_at = datetime.now(timezone.utc)
    await db.flush()

    existing = await _map_floors(db, target.id) if not created else []
    by_key = _by_editor_id(existing)
    touched: set[uuid.UUID] = set()
    for f in payload.floors:
        row = by_key.get(f.editor_floor_id)
        if row is None:
            row = MapFloor(map_id=target.id, name=f.name, sort_order=f.sort_order, background_asset_id=f.asset_id)
            db.add(row)
        # A library map has no play state: the editor's walls / doors / lighting always win.
        merged = merge_floor(None, _incoming(f), "replace")
        _write_floor(row, f, project.id, merged.walls, merged.doors, merged.lighting, None)
        await db.flush()
        touched.add(row.id)
    # A floor deleted in the editor leaves the library too (nobody plays on a library map).
    for f in existing:
        if f.id not in touched:
            if target.primary_floor_id == f.id:
                target.primary_floor_id = None
                await db.flush()
            await db.delete(f)
    await db.flush()
    rows = await _map_floors(db, target.id)
    if target.primary_floor_id is None or target.primary_floor_id not in {r.id for r in rows}:
        target.primary_floor_id = rows[0].id if rows else None
    await set_map_tags(db, target.id, payload.tags)
    project.library_map_id = target.id
    await db.commit()
    await db.refresh(target)
    return LibrarySaveResult(map=(await _library_items(db, [target]))[0], created=created)


# ---------------------------------------------------------------- lookups


@router.get("/map-sources", response_model=list[MapSource])
async def map_sources(map_ids: Annotated[list[uuid.UUID], Query()] = [], db: AsyncSession = Depends(get_db)):
    """For each map id that some project links to (linked_map_id or library_map_id), that project
    (the most recently edited one when several do)."""
    if not map_ids:
        return []
    ids = set(map_ids[:500])
    rows = (
        await db.execute(
            select(MapProject)
            .where(or_(MapProject.linked_map_id.in_(ids), MapProject.library_map_id.in_(ids)))
            .order_by(MapProject.updated_at.desc())
        )
    ).scalars().all()
    out: dict[uuid.UUID, MapSource] = {}
    for p in rows:
        for map_id, link in ((p.linked_map_id, "campaign"), (p.library_map_id, "library")):
            if map_id in ids and map_id not in out:
                out[map_id] = MapSource(map_id=map_id, project_id=p.id, world_id=p.world_id, campaign_id=p.campaign_id, name=p.name, slug=p.slug, link=link)
    return list(out.values())


@router.get("/maps/{map_id}/floors/{floor_id}/player", response_model=PlayerFloor)
async def player_floor_read(map_id: uuid.UUID, floor_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    floor = await get_or_404(db, MapFloor, floor_id)
    if floor.map_id != map_id:
        raise HTTPException(status_code=404, detail="Floor not on that map")
    safe = player_floor(floor.walls, floor.doors, floor.lighting)
    raw = floor.raw_data if isinstance(floor.raw_data, dict) else {}
    stage = raw.get("authoredStage") if isinstance(raw.get("authoredStage"), dict) else None
    return PlayerFloor(
        id=floor.id,
        map_id=floor.map_id,
        name=floor.name,
        sort_order=floor.sort_order,
        background_asset_id=floor.background_asset_id,
        width=floor.width,
        height=floor.height,
        flipped_horizontal=floor.flipped_horizontal,
        flipped_vertical=floor.flipped_vertical,
        rotation=floor.rotation,
        authored_stage=stage,
        walls=safe["walls"],
        doors=safe["doors"],
        lighting=safe["lighting"],
    )
