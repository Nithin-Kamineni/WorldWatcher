"""Long-running local-backend jobs. Phase 1 has one kind: `export` (services/export_jobs.py).

The registry is in memory - see that module for why that is enough for a single-process
backend, and what a restart costs.
"""

import functools
import time
import zlib
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.api.utils import get_or_404
from app.core.database import get_db
from app.models import Asset, World
from app.models.map_projects import MapProject
from app.schemas.map_projects import (
    MAX_SIDE,
    AtlasBookCreate,
    AtlasBookRead,
    ExportEstimate,
    ExportJobCreate,
    JobCreated,
    JobRead,
    PrintJobCreate,
    PrintJobRead,
)
from app.services import atlas_book, export_jobs, map_publish, print_tiles
from app.services.export_jobs import JobError

router = APIRouter(prefix="/jobs", tags=["jobs"])


def _job_or_404(job_id: str) -> export_jobs.ExportJob:
    job = export_jobs.get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail=f"Job '{job_id}' not found")
    return job


def _error(exc: JobError) -> JSONResponse:
    return JSONResponse(status_code=exc.status, content={"detail": exc.detail, **exc.extra})


@router.post("/export", response_model=JobCreated, status_code=201)
async def create_export_job(payload: ExportJobCreate, db: AsyncSession = Depends(get_db)):
    project = await get_or_404(db, MapProject, payload.project_id)
    if payload.variant == "both" and map_publish.requires_split(project.document):
        # Plan/10 GLB2: a `both` render is the GM picture - never the player column on a map with
        # unexplored areas.
        raise HTTPException(status_code=409, detail=map_publish.SPLIT_REQUIRED)
    try:
        job = await run_in_threadpool(
            functools.partial(
                export_jobs.create_job,
                payload.project_id,
                payload.width,
                payload.height,
                payload.chunk_size,
                payload.variant,
                payload.revision,
                payload.render_key,
                payload.player_render_key,
                fmt=payload.format,
                quality=payload.quality,
                pyramid=payload.pyramid,
                attribution=payload.attribution,
                experimental=payload.experimental,
            )
        )
    except JobError as exc:
        return _error(exc)
    return JobCreated(job_id=job.id)


@router.get("/export/estimate", response_model=ExportEstimate)
async def export_estimate(
    width: int = Query(ge=1, le=MAX_SIDE),
    height: int = Query(ge=1, le=MAX_SIDE),
    format: Literal["png", "jpeg", "webp"] = "png",  # noqa: A002 - the API's word
    pyramid: bool = False,
):
    """Phase 9 (the 16K switch): disk + time an export of this size needs, and whether the
    assets drive has room (refused below 3 GB free). Shown before the user starts one."""
    return ExportEstimate(**await run_in_threadpool(export_jobs.estimate, width, height, format, pyramid))


@router.post("/print", response_model=PrintJobRead, status_code=201)
async def create_print_job(payload: PrintJobCreate, db: AsyncSession = Depends(get_db)):
    """Phase 9 print tiles (services/print_tiles.py): an exported image -> ONE multi-page PDF
    (overview sheet + one page per tile, crop marks, "B3" labels), filed as an asset."""
    asset = await get_or_404(db, Asset, payload.asset_id)
    try:
        return PrintJobRead(**await print_tiles.create_print(db, asset, payload))
    except print_tiles.PrintError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/atlas-book", response_model=AtlasBookRead, status_code=201)
async def create_atlas_book(payload: AtlasBookCreate, db: AsyncSession = Depends(get_db)):
    """F21 atlas book (services/atlas_book.py): the world's atlas maps, their legends, optional
    map-view pages and an index of places as ONE PDF, filed as an asset. Player books use only
    player renders and player data."""
    from app.api.routers import atlas as atlas_router

    world = await get_or_404(db, World, payload.world_id)
    try:
        maps = await atlas_router.gather_book(db, world, payload)
        return AtlasBookRead(**await atlas_book.file_book(
            db, world_id=world.id, title=payload.title.strip() or "Atlas", subtitle=(payload.subtitle or "").strip(),
            world_name=world.name, paper=payload.paper, player=payload.player, index=payload.index, maps=maps,
        ))
    except atlas_book.BookError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _inflate_exact(data: bytes, expected: int) -> bytes:
    """zlib-inflate, refusing anything that expands past the chunk size (a zip bomb would
    otherwise be inflated in full before the length check)."""
    d = zlib.decompressobj()
    try:
        out = d.decompress(data, expected + 1)
    except zlib.error as exc:
        raise ValueError(f"not valid zlib data ({exc})") from exc
    if len(out) > expected or d.unconsumed_tail:
        raise ValueError(f"inflates past {expected} bytes")
    return out


@router.put("/{job_id}/chunks/{cx}/{cy}", status_code=204)
async def put_chunk(job_id: str, cx: int, cy: int, request: Request):
    job = _job_or_404(job_id)
    dims = export_jobs.chunk_dims(job, cx, cy)
    if dims is None:
        raise HTTPException(status_code=400, detail=f"Chunk ({cx}, {cy}) is outside a {job.cols}x{job.rows} chunk grid")
    expected = dims[0] * dims[1] * 4
    wrong_size = HTTPException(
        status_code=400, detail=f"Chunk ({cx}, {cy}) must be {dims[0]}x{dims[1]} RGBA8 = {expected} bytes"
    )
    # The editor zlib-compresses chunks (`Content-Encoding: deflate`): a rendered map is mostly
    # smooth colour, and raw 16 MB chunks through one uvicorn process ran at ~23 MB/s, which
    # alone blew the 20 s 8K export budget. Uncompressed bodies are still accepted.
    compressed = request.headers.get("content-encoding", "").strip().lower() == "deflate"
    declared = request.headers.get("content-length")
    if not compressed and declared and declared.isdigit() and int(declared) != expected:
        raise wrong_size
    t0 = time.perf_counter()
    body = await request.body()
    job.timings["receive"] = job.timings.get("receive", 0.0) + time.perf_counter() - t0
    if compressed:
        try:
            body = await run_in_threadpool(_inflate_exact, body, expected)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f"Chunk ({cx}, {cy}): {exc}") from exc
    if len(body) != expected:
        raise wrong_size
    try:
        await run_in_threadpool(export_jobs.write_chunk, job, cx, cy, body)
    except JobError as exc:
        return _error(exc)
    return Response(status_code=204)


@router.post("/{job_id}/finish", response_model=JobRead, status_code=202)
async def finish_job(job_id: str):
    job = _job_or_404(job_id)
    try:
        export_jobs.finish(job)
    except JobError as exc:
        return _error(exc)
    return JobRead(**job.as_dict())


@router.get("/{job_id}", response_model=JobRead)
async def get_job(job_id: str):
    return JobRead(**_job_or_404(job_id).as_dict())


@router.delete("/{job_id}", status_code=204)
async def cancel_job(job_id: str):
    job = _job_or_404(job_id)
    await run_in_threadpool(export_jobs.cancel, job)
    return Response(status_code=204)
