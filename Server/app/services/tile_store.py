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

import hashlib
import logging
import os
import re
import shutil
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
