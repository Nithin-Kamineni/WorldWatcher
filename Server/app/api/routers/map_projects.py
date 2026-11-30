"""Map editor projects, their content-addressed tiles and snapshots (Plan/phase1-api-contract.md).

The document is saved whole on every PATCH, guarded by `If-Match: <revision>` so two tabs
on one project cannot silently overwrite each other (428 without it, 409 on a stale one).
Raster tiles upload separately, before the PATCH that names them (services/tile_store.py);
a PATCH whose document names a tile the server does not have is refused with 422 and the
missing hashes, so a document can never point at bytes nobody stored.
"""
import os
import struct
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.api.utils import PaginationDep, get_or_404, paginate
from app.core.config import settings
from app.core.database import get_db
from app.models import Campaign, World
from app.models.map_projects import MapProject, MapProjectSnapshot, MapProjectTemplate, MapProjectTile
from app.schemas.common import Page, PageMeta
from app.schemas.map_projects import (
    MapProjectCreate,
    MapProjectMode,
    MapProjectRead,
    MapProjectSummary,
    MapProjectUpdate,
    MissingTiles,
    DuplicateRequest,
    SnapshotCreate,
    SnapshotRead,
    SnapshotUpdate,
    TemplateFromProject,
    TemplateRead,
    TileBatchRequest,
    TileHashList,
)
from app.services import map_publish, project_copy, tile_store

router = APIRouter(prefix="/map-projects", tags=["map-projects"])

BATCH_MAGIC = b"WWT1"


async def _read(db: AsyncSession, project: MapProject) -> MapProjectRead:
    data = MapProjectRead.model_validate(project)
    data.tile_hashes = sorted(await tile_store.stored_hashes(db, project.id))
    return data


def _etag(project: MapProject) -> dict[str, str]:
    return {"ETag": f'"{project.revision}"'}


async def _read_response(db: AsyncSession, project: MapProject, status: int = 200) -> JSONResponse:
    body = await _read(db, project)
    return JSONResponse(body.model_dump(mode="json"), status_code=status, headers=_etag(project))


async def _missing_tiles(db: AsyncSession, project_id: uuid.UUID, document: dict) -> list[str]:
    wanted = tile_store.document_tile_hashes(document)
    if not wanted:
        return []
    have = await tile_store.stored_hashes(db, project_id, wanted)
    return sorted(wanted - have)


async def _check_scope(
    db: AsyncSession, world_id: uuid.UUID, campaign_id: Optional[uuid.UUID], parent_id: Optional[uuid.UUID]
) -> None:
    if campaign_id is not None:
        campaign = await get_or_404(db, Campaign, campaign_id)
        if campaign.world_id != world_id:
            raise HTTPException(status_code=422, detail="campaign_id belongs to a different world")
    if parent_id is not None:
        parent = await get_or_404(db, MapProject, parent_id)
        if parent.world_id != world_id:
            raise HTTPException(status_code=422, detail="parent_project_id belongs to a different world")


# ---------------------------------------------------------------- projects


@router.get("", response_model=Page[MapProjectSummary])
async def list_map_projects(
    page: PaginationDep,
    world_id: Optional[uuid.UUID] = None,
    campaign_id: Optional[uuid.UUID] = None,
    mode: Optional[MapProjectMode] = None,
    db: AsyncSession = Depends(get_db),
):
    base = select(MapProject)
    if world_id:
        base = base.where(MapProject.world_id == world_id)
    if campaign_id:
        base = base.where(MapProject.campaign_id == campaign_id)
    if mode:
        base = base.where(MapProject.mode == mode)
    sorted_stmt = base.order_by(MapProject.updated_at.desc(), MapProject.id)
    items, meta = await paginate(db, base, sorted_stmt, page)
    return Page(items=[MapProjectSummary.model_validate(p) for p in items], meta=PageMeta(**meta))


@router.post("", response_model=MapProjectRead, status_code=201)
async def create_map_project(payload: MapProjectCreate, db: AsyncSession = Depends(get_db)):
    await get_or_404(db, World, payload.world_id)
    await _check_scope(db, payload.world_id, payload.campaign_id, payload.parent_project_id)
    # Not checked against stored tiles: a brand-new project has none, so the client creates
    # it, uploads tiles, then PATCHes the document that names them (which IS checked).
    project = MapProject(**payload.model_dump(), revision=1)
    db.add(project)
    await db.commit()
    await db.refresh(project)
    return await _read_response(db, project, 201)


@router.get("/{project_id}", response_model=MapProjectRead)
async def get_map_project(project_id: uuid.UUID, background: BackgroundTasks, db: AsyncSession = Depends(get_db)):
    project = await get_or_404(db, MapProject, project_id)
    # ED1a: opening a project also sweeps its tiles (after the response, own session, at most
    # once per grace) - tiles a crashed session uploaded but never saved are otherwise kept forever.
    if tile_store.sweep_due(project_id):
        background.add_task(tile_store.sweep_project_in_background, project_id)
    return await _read_response(db, project)


def _parse_if_match(value: Optional[str]) -> int:
    if value is None or not value.strip():
        raise HTTPException(status_code=428, detail="If-Match: <revision> is required to save a map project")
    raw = value.strip()
    if raw.startswith("W/"):
        raw = raw[2:]
    raw = raw.strip('"')
    try:
        return int(raw)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"If-Match must be an integer revision, got '{value}'")


@router.patch(
    "/{project_id}",
    response_model=MapProjectRead,
    responses={409: {"description": "Stale revision"}, 422: {"description": "Unknown tile hashes"}, 428: {}},
)
async def update_map_project(
    project_id: uuid.UUID,
    payload: MapProjectUpdate,
    if_match: Optional[str] = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    expected = _parse_if_match(if_match)
    # Row lock: two saves racing on the same revision must not both pass the check.
    project = (
        await db.execute(select(MapProject).where(MapProject.id == project_id).with_for_update())
    ).scalar_one_or_none()
    if project is None:
        raise HTTPException(status_code=404, detail=f"MapProject '{project_id}' not found")
    if project.revision != expected:
        current = project.revision
        await db.rollback()
        return JSONResponse(
            status_code=409,
            content={
                "detail": f"Revision conflict: you sent {expected}, the server has {current}",
                "current_revision": current,
            },
        )
    changes = payload.model_dump(exclude_unset=True)
    if "document" in changes:
        if changes["document"] is None:
            raise HTTPException(status_code=422, detail="document cannot be null")
        missing = await _missing_tiles(db, project_id, changes["document"])
        if missing:
            await db.rollback()
            return JSONResponse(
                status_code=422,
                content={"detail": f"{len(missing)} tile(s) referenced by the document are not stored", "missing": missing},
            )
    for key in ("name", "width", "height"):
        if key in changes and changes[key] is None:
            raise HTTPException(status_code=422, detail=f"{key} cannot be null")
    if changes.get("campaign_id") is not None:
        await _check_scope(db, project.world_id, changes["campaign_id"], None)
    for key, value in changes.items():
        setattr(project, key, value)
    project.revision = project.revision + 1
    project.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(project)
    response = await _read_response(db, project)
    revision = project.revision  # before the GC: its commit expires the row
    if "document" in changes:
        await tile_store.gc_project_tiles(db, project_id)
    # Phase 8 live updates: ids + revision only (player-safe); an open Atlas viewer refetches.
    await map_publish.broadcast_saved(project_id, revision)
    return response


@router.delete("/{project_id}", status_code=204)
async def delete_map_project(project_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    project = await get_or_404(db, MapProject, project_id)
    await db.delete(project)
    await db.commit()
    await run_in_threadpool(tile_store.remove_project_dir, project_id)


# ---------------------------------------------------------------- tiles


@router.put("/{project_id}/tiles/{tile_hash}", status_code=201)
async def put_tile(project_id: uuid.UUID, tile_hash: str, request: Request, db: AsyncSession = Depends(get_db)):
    if not tile_store.is_valid_hash(tile_hash):
        raise HTTPException(status_code=400, detail="Tile hash must be a lowercase hex sha256")
    await get_or_404(db, MapProject, project_id)
    max_bytes = settings.ww_editor_tile_max_mb * 1024 * 1024
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > max_bytes:
        raise HTTPException(status_code=413, detail=f"Tile exceeds {settings.ww_editor_tile_max_mb} MB")
    body = bytearray()
    async for part in request.stream():
        body.extend(part)
        if len(body) > max_bytes:
            raise HTTPException(status_code=413, detail=f"Tile exceeds {settings.ww_editor_tile_max_mb} MB")
    data = bytes(body)
    if not data:
        raise HTTPException(status_code=400, detail="Tile body is empty")
    if tile_store.sha256_hex(data) != tile_hash:
        raise HTTPException(status_code=400, detail="Tile hash does not match the sha256 of the body")

    rel = tile_store.relative_tile_path(project_id, tile_hash)
    existing = await db.get(MapProjectTile, (project_id, tile_hash))
    if existing is not None:
        if not os.path.isfile(tile_store.absolute_path(existing.path)):
            await run_in_threadpool(tile_store.write_tile_file, existing.path, data)  # self-heal a lost file
        return JSONResponse({"hash": tile_hash, "size_bytes": len(data)}, status_code=200)

    await run_in_threadpool(tile_store.write_tile_file, rel, data)
    db.add(MapProjectTile(project_id=project_id, hash=tile_hash, path=rel, size_bytes=len(data)))
    try:
        await db.commit()
    except IntegrityError:
        # The same tile raced in from another request: same bytes, same file - already stored.
        await db.rollback()
        return JSONResponse({"hash": tile_hash, "size_bytes": len(data)}, status_code=200)
    return JSONResponse({"hash": tile_hash, "size_bytes": len(data)}, status_code=201)


@router.post("/{project_id}/tiles/missing", response_model=MissingTiles)
async def missing_tiles(project_id: uuid.UUID, payload: TileHashList, db: AsyncSession = Depends(get_db)):
    await get_or_404(db, MapProject, project_id)
    have = await tile_store.stored_hashes(db, project_id, payload.hashes)
    seen: set[str] = set()
    missing = []
    for h in payload.hashes:
        if h not in have and h not in seen:
            seen.add(h)
            missing.append(h)
    return MissingTiles(missing=missing)


@router.post(
    "/{project_id}/tiles/batch",
    response_class=Response,
    responses={200: {"content": {"application/octet-stream": {}}}, 404: {"description": "Unknown hashes"}},
)
async def batch_tiles(project_id: uuid.UUID, payload: TileBatchRequest, db: AsyncSession = Depends(get_db)):
    """`WWT1`, u32-LE count, then per tile: u16-LE hash length, hash ASCII, u32-LE byte
    length, bytes. Streamed, so a 2048-tile batch never sits in memory whole."""
    await get_or_404(db, MapProject, project_id)
    hashes = list(dict.fromkeys(payload.hashes))
    rows = {}
    if hashes:
        rows = dict(
            (
                await db.execute(
                    select(MapProjectTile.hash, MapProjectTile.path).where(
                        MapProjectTile.project_id == project_id, MapProjectTile.hash.in_(hashes)
                    )
                )
            ).all()
        )
    missing = [h for h in hashes if h not in rows]
    if missing:
        return JSONResponse(status_code=404, content={"detail": "Unknown tile hash(es)", "missing": missing})

    def stream():
        yield BATCH_MAGIC + struct.pack("<I", len(hashes))
        for h in hashes:
            data = tile_store.read_tile_file(rows[h])
            encoded = h.encode("ascii")
            yield struct.pack("<H", len(encoded)) + encoded + struct.pack("<I", len(data)) + data

    return StreamingResponse(stream(), media_type="application/octet-stream")


# ---------------------------------------------------------------- snapshots


@router.get("/{project_id}/snapshots", response_model=list[SnapshotRead])
async def list_snapshots(project_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    await get_or_404(db, MapProject, project_id)
    rows = (
        await db.execute(
            select(MapProjectSnapshot)
            .where(MapProjectSnapshot.project_id == project_id)
            .order_by(MapProjectSnapshot.created_at.desc(), MapProjectSnapshot.id)
        )
    ).scalars().all()
    return rows


@router.post("/{project_id}/snapshots", response_model=SnapshotRead, status_code=201)
async def create_snapshot(project_id: uuid.UUID, payload: SnapshotCreate, db: AsyncSession = Depends(get_db)):
    project = await get_or_404(db, MapProject, project_id)
    snap = MapProjectSnapshot(project_id=project_id, name=payload.name, document=project.document, auto=payload.auto)
    db.add(snap)
    await db.commit()
    await db.refresh(snap)
    result = SnapshotRead.model_validate(snap)  # before the prune's commit expires it
    if payload.auto:
        await _prune_auto_snapshots(db, project_id)
    return result


#: Automatic snapshots kept per project (decided 2026-11-29); manual ones are never pruned.
AUTO_SNAPSHOTS_KEPT = 10


async def _prune_auto_snapshots(db: AsyncSession, project_id: uuid.UUID) -> None:
    """Drop the oldest automatic snapshots past AUTO_SNAPSHOTS_KEPT, then sweep the tiles only
    they referenced. Runs after the create committed; never fails it."""
    try:
        rows = (
            await db.execute(
                select(MapProjectSnapshot)
                .where(MapProjectSnapshot.project_id == project_id, MapProjectSnapshot.auto.is_(True))
                .order_by(MapProjectSnapshot.created_at.desc(), MapProjectSnapshot.id)
            )
        ).scalars().all()
        doomed = rows[AUTO_SNAPSHOTS_KEPT:]
        if not doomed:
            return
        for snap in doomed:
            await db.delete(snap)
        await db.commit()
        await tile_store.gc_project_tiles(db, project_id)
    except Exception:  # noqa: BLE001
        await db.rollback()


@router.patch("/{project_id}/snapshots/{snapshot_id}", response_model=SnapshotRead)
async def rename_snapshot(
    project_id: uuid.UUID, snapshot_id: uuid.UUID, payload: SnapshotUpdate, db: AsyncSession = Depends(get_db)
):
    snap = await _snapshot_of(db, project_id, snapshot_id)
    snap.name = payload.name
    await db.commit()
    await db.refresh(snap)
    return snap


async def _snapshot_of(db: AsyncSession, project_id: uuid.UUID, snapshot_id: uuid.UUID) -> MapProjectSnapshot:
    snap = await db.get(MapProjectSnapshot, snapshot_id)
    if snap is None or snap.project_id != project_id:
        raise HTTPException(status_code=404, detail=f"Snapshot '{snapshot_id}' not found")
    return snap


@router.delete("/{project_id}/snapshots/{snapshot_id}", status_code=204)
async def delete_snapshot(project_id: uuid.UUID, snapshot_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    snap = await _snapshot_of(db, project_id, snapshot_id)
    await db.delete(snap)
    await db.commit()
    await tile_store.gc_project_tiles(db, project_id)


@router.post("/{project_id}/snapshots/{snapshot_id}/restore", response_model=MapProjectRead)
async def restore_snapshot(project_id: uuid.UUID, snapshot_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    project = (
        await db.execute(select(MapProject).where(MapProject.id == project_id).with_for_update())
    ).scalar_one_or_none()
    if project is None:
        raise HTTPException(status_code=404, detail=f"MapProject '{project_id}' not found")
    snap = await _snapshot_of(db, project_id, snapshot_id)
    # A restore is not an undo step, so the state it replaces becomes an automatic snapshot -
    # that is what makes a restore reversible (Phase 9).
    db.add(
        MapProjectSnapshot(
            project_id=project_id, name=f"Before restoring “{snap.name}”", document=project.document, auto=True
        )
    )
    project.document = snap.document
    # Keep the columns in step with a snapshot taken before a canvas resize.
    canvas = snap.document.get("canvas") if isinstance(snap.document, dict) else None
    if isinstance(canvas, dict):
        for key in ("width", "height"):
            if isinstance(canvas.get(key), int) and 1 <= canvas[key] <= 16384:
                setattr(project, key, canvas[key])
    project.revision = project.revision + 1
    project.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(project)
    response = await _read_response(db, project)
    await map_publish.broadcast_saved(project_id, project.revision)
    return response


# ---------------------------------------------------------------- Phase 9: duplicate, template


@router.post("/{project_id}/duplicate", response_model=MapProjectRead, status_code=201)
async def duplicate_project(project_id: uuid.UUID, payload: DuplicateRequest, db: AsyncSession = Depends(get_db)):
    """A full copy (document + tiles, hard-linked) - not its snapshots, publish state, linked
    map or library row. Default: the same world and campaign."""
    source = await get_or_404(db, MapProject, project_id)
    world_id = payload.world_id or source.world_id
    campaign_id = payload.campaign_id if payload.world_id or payload.campaign_id else source.campaign_id
    await get_or_404(db, World, world_id)
    parent_id = source.parent_project_id if world_id == source.world_id else None
    await _check_scope(db, world_id, campaign_id, parent_id)
    sources = await project_copy.project_tile_sources(db, source.id, source.document)
    copy = MapProject(
        world_id=world_id,
        campaign_id=campaign_id,
        parent_project_id=parent_id,
        mode=source.mode,
        name=payload.name or f"{source.name} (copy)",
        width=source.width,
        height=source.height,
        document=source.document,
        revision=1,
    )
    db.add(copy)
    await db.flush()
    sizes = await run_in_threadpool(
        project_copy.copy_files, [(rel, tile_store.relative_tile_path(copy.id, h)) for h, rel in sources.items()]
    )
    await project_copy.add_tile_rows(
        db, copy.id, {rel.rsplit("/", 1)[1]: size for rel, size in sizes.items()}
    )
    await db.commit()
    await db.refresh(copy)
    return await _read_response(db, copy, 201)


def _template_document(document: dict) -> dict:
    """A template forgets where it came from: no parent link, no import/publish leftovers."""
    doc = dict(document)
    doc.pop("parent", None)
    return doc


@router.post("/{project_id}/template", response_model=TemplateRead, status_code=201)
async def save_as_template(project_id: uuid.UUID, payload: TemplateFromProject, db: AsyncSession = Depends(get_db)):
    source = await get_or_404(db, MapProject, project_id)
    sources = await project_copy.project_tile_sources(db, source.id, source.document)
    template = MapProjectTemplate(
        name=payload.name,
        description=payload.description,
        mode=source.mode,
        width=source.width,
        height=source.height,
        document=_template_document(source.document),
        thumbnail_asset_id=source.thumbnail_asset_id,
        source_project_id=source.id,
    )
    db.add(template)
    await db.flush()
    await run_in_threadpool(
        project_copy.copy_files,
        [(rel, project_copy.template_tile_path(template.id, h)) for h, rel in sources.items()],
    )
    await db.commit()
    await db.refresh(template)
    return template
