"""Content-addressed raster tiles for map editor projects (Plan/05 §1.2, phase1-api-contract).

A tile is an opaque blob (the client deflates it) named by the lowercase hex sha256 of its
bytes, stored as a FILE at `<assets_dir>/_editor_tiles/<project_id>/<hash>` - files rather
than bytea for fast streaming, no TOAST bloat and small DB rows. `map_project_tiles` indexes
them per project. Content addressing is what makes autosave cheap (only changed tiles
upload) and snapshots free (a snapshot document names the same hashes).

GARBAGE COLLECTION (`gc_project_tiles`) runs after a successful document PATCH and after a
snapshot delete: a tile row + file goes when NEITHER the current document NOR any snapshot
document references it, AND it is older than the grace (`settings.ww_editor_tile_gc_grace_s`,
10 minutes). The grace is there for uploads in flight - the client PUTs new tiles first and
PATCHes the document that names them after, so a GC triggered by some other save in
between must not sweep them. GC runs in its own transaction after the request's commit and
swallows its own failures: a sweep that fails can never fail a save.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import re
import shutil
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable, Optional

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings

log = logging.getLogger(__name__)

TILES_DIRNAME = "_editor_tiles"
_HASH_RE = re.compile(r"^[0-9a-f]{64}$")


def is_valid_hash(value: str) -> bool:
    return bool(_HASH_RE.match(value or ""))


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def project_dir(project_id: uuid.UUID) -> str:
    return os.path.join(os.path.abspath(settings.assets_dir), TILES_DIRNAME, str(project_id))


def relative_tile_path(project_id: uuid.UUID, tile_hash: str) -> str:
    return f"{TILES_DIRNAME}/{project_id}/{tile_hash}"


def absolute_path(relative: str) -> str:
    root = os.path.abspath(settings.assets_dir)
    full = os.path.abspath(os.path.join(root, relative))
    if os.path.commonpath([root, full]) != root:
        raise ValueError("tile path escapes the assets root")
    return full


def write_tile_file(relative: str, data: bytes) -> None:
    """Atomic write (tmp + replace), so a reader never sees half a tile."""
    full = absolute_path(relative)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    tmp = f"{full}.{uuid.uuid4().hex}.tmp"
    with open(tmp, "wb") as fh:
        fh.write(data)
    os.replace(tmp, full)


def read_tile_file(relative: str) -> bytes:
    with open(absolute_path(relative), "rb") as fh:
        return fh.read()


def remove_project_dir(project_id: uuid.UUID) -> None:
    shutil.rmtree(project_dir(project_id), ignore_errors=True)


def document_tile_hashes(document: Any) -> set[str]:
    """Every `raster.tiles[*].hash` in a project document. Tolerant of malformed shapes: a
    document without a raster section simply references nothing."""
    out: set[str] = set()
    if not isinstance(document, dict):
        return out
    raster = document.get("raster")
    tiles = raster.get("tiles") if isinstance(raster, dict) else None
    if not isinstance(tiles, list):
        return out
    for tile in tiles:
        if isinstance(tile, dict) and isinstance(tile.get("hash"), str):
            out.add(tile["hash"])
    return out


async def stored_hashes(db: AsyncSession, project_id: uuid.UUID, among: Optional[Iterable[str]] = None) -> set[str]:
    from app.models.map_projects import MapProjectTile

    stmt = select(MapProjectTile.hash).where(MapProjectTile.project_id == project_id)
    if among is not None:
        wanted = list(set(among))
        if not wanted:
            return set()
        stmt = stmt.where(MapProjectTile.hash.in_(wanted))
    return set((await db.execute(stmt)).scalars().all())


async def gc_project_tiles(db: AsyncSession, project_id: uuid.UUID, grace_s: Optional[int] = None) -> list[str]:
    """Sweep unreferenced tiles older than the grace. Call AFTER the request's own commit;
    never raises. Returns the hashes it removed (for tests and logs)."""
    from app.models.map_projects import MapProject, MapProjectSnapshot, MapProjectTile

    grace = settings.ww_editor_tile_gc_grace_s if grace_s is None else grace_s
    try:
        project_doc = (
            await db.execute(select(MapProject.document).where(MapProject.id == project_id))
        ).scalar_one_or_none()
        if project_doc is None:
            await db.rollback()
            return []
        referenced = document_tile_hashes(project_doc)
        for snap_doc in (
            await db.execute(select(MapProjectSnapshot.document).where(MapProjectSnapshot.project_id == project_id))
        ).scalars():
            referenced |= document_tile_hashes(snap_doc)

        cutoff = datetime.now(timezone.utc) - timedelta(seconds=grace)
        rows = (
            await db.execute(
                select(MapProjectTile.hash, MapProjectTile.path).where(
                    MapProjectTile.project_id == project_id, MapProjectTile.created_at < cutoff
                )
            )
        ).all()
        doomed = [(h, p) for h, p in rows if h not in referenced]
        if not doomed:
            await db.rollback()
            return []
        await db.execute(
            delete(MapProjectTile).where(
                MapProjectTile.project_id == project_id, MapProjectTile.hash.in_([h for h, _ in doomed])
            )
        )
        await db.commit()
    except Exception:  # noqa: BLE001 - a failed sweep must never fail the save that triggered it
        log.exception("tile GC failed for project %s", project_id)
        try:
            await db.rollback()
        except Exception:  # noqa: BLE001
            pass
        return []

    # Files after the commit: a crash in between leaves an orphan file, never a row
    # pointing at nothing.
    for _hash, rel in doomed:
        try:
            os.remove(absolute_path(rel))
        except OSError:
            pass
    return [h for h, _ in doomed]


# ---------------------------------------------------------------------------------------------
# Sweeps beyond PATCH (ED1a). `gc_project_tiles` only runs after a document save, so tiles a
# crashed session uploaded but never saved stayed forever, and so did files whose row went
# (a crash between the commit and the unlink, or a `.tmp` left by an interrupted write). Two more
# triggers sweep those: opening a project (GET, in the background, at most once per grace per
# project) and a periodic pass over every project from the app's lifespan
# (`ww_editor_tile_sweep_interval_s`, 0 = off). Same rule as the PATCH GC - unreferenced AND older
# than the grace - plus untracked files older than the grace. Never raises.

_last_sweep: dict[uuid.UUID, float] = {}


def sweep_untracked_files(project_id: uuid.UUID, tracked: set[str], grace_s: int) -> list[str]:
    """Remove files in the project's tile folder that no `map_project_tiles` row names (and
    `.tmp` leftovers), when older than the grace (mtime). Returns the removed file names."""
    folder = project_dir(project_id)
    removed: list[str] = []
    try:
        names = os.listdir(folder)
    except OSError:
        return removed
    cutoff = time.time() - grace_s
    for name in names:
        if name in tracked or not (is_valid_hash(name) or name.endswith(".tmp")):
            continue
        full = os.path.join(folder, name)
        try:
            if os.path.isfile(full) and os.path.getmtime(full) < cutoff:
                os.remove(full)
                removed.append(name)
        except OSError:
            pass
    return removed


async def sweep_project(db: AsyncSession, project_id: uuid.UUID, grace_s: Optional[int] = None) -> dict[str, int]:
    """The PATCH GC plus the untracked-file sweep for one project. Never raises."""
    from starlette.concurrency import run_in_threadpool

    grace = settings.ww_editor_tile_gc_grace_s if grace_s is None else grace_s
    _last_sweep[project_id] = time.monotonic()
    rows = await gc_project_tiles(db, project_id, grace)
    try:
        tracked = await stored_hashes(db, project_id)
        await db.rollback()
        files = await run_in_threadpool(sweep_untracked_files, project_id, tracked, grace)
    except Exception:  # noqa: BLE001 - a sweep must never fail its caller
        log.exception("tile file sweep failed for project %s", project_id)
        return {"rows": len(rows), "files": 0}
    if rows or files:
        log.info("tile sweep %s: %d unreferenced tiles, %d untracked files", project_id, len(rows), len(files))
    return {"rows": len(rows), "files": len(files)}


def sweep_due(project_id: uuid.UUID) -> bool:
    """At most one open-triggered sweep per project per grace period (a reload loop must not
    turn every GET into a sweep)."""
    try:
        last = _last_sweep.get(project_id)
        return last is None or time.monotonic() - last >= max(60, int(settings.ww_editor_tile_gc_grace_s))
    except Exception:  # noqa: BLE001 - a bad setting must not fail the GET
        return False


async def sweep_project_in_background(project_id: uuid.UUID) -> None:
    """For BackgroundTasks after GET /map-projects/{id}: its own session (the request's is gone)."""
    from app.core.database import AsyncSessionLocal

    try:
        async with AsyncSessionLocal() as db:
            await sweep_project(db, project_id)
    except Exception:  # noqa: BLE001
        log.exception("background tile sweep failed for project %s", project_id)


def orphan_dir_candidates(grace_s: Optional[int] = None) -> list[uuid.UUID]:
    """UUID folders under `_editor_tiles/` older than the grace. List these BEFORE reading the
    live project ids, so a project created meanwhile is in the live set and never swept."""
    grace = settings.ww_editor_tile_gc_grace_s if grace_s is None else grace_s
    root = os.path.join(os.path.abspath(settings.assets_dir), TILES_DIRNAME)
    out: list[uuid.UUID] = []
    cutoff = time.time() - grace
    try:
        names = os.listdir(root)
    except OSError:
        return out
    for name in names:
        try:
            pid = uuid.UUID(name)
        except ValueError:
            continue  # `_templates` and anything else that is not a project folder
        full = os.path.join(root, name)
        try:
            if str(pid) == name and os.path.isdir(full) and os.path.getmtime(full) < cutoff:
                out.append(pid)
        except OSError:
            pass
    return out


async def sweep_all_projects(session_factory: Any = None, grace_s: Optional[int] = None) -> dict[str, int]:
    """The periodic pass: every project (own session each), then project folders whose project
    row is gone. Never raises."""
    from starlette.concurrency import run_in_threadpool

    from app.models.map_projects import MapProject

    if session_factory is None:
        from app.core.database import AsyncSessionLocal as session_factory  # noqa: N813

    totals = {"projects": 0, "rows": 0, "files": 0, "dirs": 0}
    try:
        candidates = await run_in_threadpool(orphan_dir_candidates, grace_s)
        async with session_factory() as db:
            live = set((await db.execute(select(MapProject.id))).scalars().all())
        for pid in sorted(live, key=str):
            async with session_factory() as db:
                r = await sweep_project(db, pid, grace_s)
            totals["projects"] += 1
            totals["rows"] += r["rows"]
            totals["files"] += r["files"]
        for pid in candidates:
            if pid not in live:
                remove_project_dir(pid)
                totals["dirs"] += 1
    except Exception:  # noqa: BLE001
        log.exception("periodic tile sweep failed")
    if totals["rows"] or totals["files"] or totals["dirs"]:
        log.info("periodic tile sweep: %s", totals)
    return totals


async def periodic_sweep_loop(interval_s: int, first_delay_s: int = 120) -> None:
    """Started from the app lifespan; cancelled on shutdown."""
    await asyncio.sleep(first_delay_s)
    while True:
        await sweep_all_projects()
        await asyncio.sleep(interval_s)
