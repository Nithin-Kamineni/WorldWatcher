"""Copying a map project's tiles: duplicate, save as template, start from template (Phase 9).

Tiles are content-addressed files per owner folder (`services/tile_store.py`). A copy
hard-links each file the document references into the destination folder (falling back to a
real copy across volumes), so duplicating an 8K painted project costs folder entries, not
gigabytes. Only tiles the document names are copied: snapshots and GC leftovers stay behind.

Templates live in `_editor_tiles/_templates/<template_id>/` with no index table - the template
document IS the index. Instantiating inserts `MapProjectTile` rows for the new project.
"""
from __future__ import annotations

import logging
import os
import shutil
import uuid
from typing import Any, Iterable

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.services import tile_store

log = logging.getLogger(__name__)

TEMPLATES_DIRNAME = "_templates"


def template_dir(template_id: uuid.UUID) -> str:
    return os.path.join(os.path.abspath(settings.assets_dir), tile_store.TILES_DIRNAME, TEMPLATES_DIRNAME, str(template_id))


def template_tile_path(template_id: uuid.UUID, tile_hash: str) -> str:
    return f"{tile_store.TILES_DIRNAME}/{TEMPLATES_DIRNAME}/{template_id}/{tile_hash}"


def remove_template_dir(template_id: uuid.UUID) -> None:
    shutil.rmtree(template_dir(template_id), ignore_errors=True)


def _link_or_copy(src_rel: str, dst_rel: str) -> int:
    src = tile_store.absolute_path(src_rel)
    dst = tile_store.absolute_path(dst_rel)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if not os.path.exists(dst):
        try:
            os.link(src, dst)
        except OSError:
            tmp = f"{dst}.{uuid.uuid4().hex}.tmp"
            shutil.copyfile(src, tmp)
            os.replace(tmp, dst)
    return os.path.getsize(dst)


def copy_files(pairs: Iterable[tuple[str, str]]) -> dict[str, int]:
    """(src_rel, dst_rel) pairs -> {dst_rel: size}. Missing sources are skipped and logged:
    a lost tile file must not make the whole copy fail (the editor treats a missing tile as
    empty, like the load path does)."""
    out: dict[str, int] = {}
    for src_rel, dst_rel in pairs:
        try:
            out[dst_rel] = _link_or_copy(src_rel, dst_rel)
        except FileNotFoundError:
            log.warning("tile copy: missing source %s", src_rel)
    return out


async def project_tile_sources(db: AsyncSession, project_id: uuid.UUID, document: Any) -> dict[str, str]:
    """{hash: stored relative path} for every tile the document references that the project
    actually stores."""
    from app.models.map_projects import MapProjectTile

    wanted = tile_store.document_tile_hashes(document)
    if not wanted:
        return {}
    rows = (
        await db.execute(
            select(MapProjectTile.hash, MapProjectTile.path).where(
                MapProjectTile.project_id == project_id, MapProjectTile.hash.in_(list(wanted))
            )
        )
    ).all()
    return {h: p for h, p in rows}


async def add_tile_rows(db: AsyncSession, project_id: uuid.UUID, sizes: dict[str, int]) -> None:
    """Index copied files (keys = hashes, values = sizes) under `project_id`. Caller commits."""
    from app.models.map_projects import MapProjectTile

    for tile_hash, size in sizes.items():
        db.add(
            MapProjectTile(
                project_id=project_id,
                hash=tile_hash,
                path=tile_store.relative_tile_path(project_id, tile_hash),
                size_bytes=size,
            )
        )


def sweep_orphan_project_dirs(live_project_ids: set[uuid.UUID]) -> list[str]:
    """Remove `_editor_tiles/<uuid>/` folders whose project row is gone (a world delete
    cascades its projects in the DB but used to leave the files - ED2a). Never touches
    `_templates` or anything that isn't a UUID folder. Returns the removed folder names."""
    root = os.path.join(os.path.abspath(settings.assets_dir), tile_store.TILES_DIRNAME)
    removed: list[str] = []
    try:
        names = os.listdir(root)
    except OSError:
        return removed
    for name in names:
        try:
            pid = uuid.UUID(name)
        except ValueError:
            continue
        if pid in live_project_ids or str(pid) != name:
            continue
        full = os.path.join(root, name)
        if os.path.isdir(full):
            shutil.rmtree(full, ignore_errors=True)
            removed.append(name)
    return removed
