"""Wonderdraft import jobs (Phase 8, Q6): an in-memory registry like services/export_jobs.py.

The backend is one process (scripts/dev-backend.ps1 runs one uvicorn, never `--workers`), so a
dict is the whole job system. A restart loses jobs in flight; the client sees 404 on its next
poll. Finished jobs are forgotten after FINISHED_TTL_S.

One job:
1. load the `editor_assets` catalogue (event loop, DB) into an AssetIndex;
2. file the original `.wonderdraft_map` as an `assets` row (content-addressed,
   `uploads/wonderdraft_map/<sha256>.wonderdraft_map`) - asset_type 'other' with
   `source='wonderdraft'`, `raw_data.kind='wonderdraft_map'`, because the assets CHECK constraint
   has no 'wonderdraft_map' value and adding one needs an alembic revision;
3. decode + convert in a worker thread (services/wd_import/convert.py, pure);
4. write the tiles (thread) and the `map_projects` + `map_project_tiles` rows (event loop).
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Optional

from app.core.config import settings

log = logging.getLogger(__name__)

FINISHED_TTL_S = 3600
ASSET_DIR = "uploads/wonderdraft_map"

#: Share of `progress` per phase (start, end).
_PHASES = {
    "queued": (0.0, 0.0),
    "assets": (0.0, 0.05),
    "decompress": (0.05, 0.3),
    "land": (0.3, 0.6),
    "ground": (0.6, 0.7),
    "water_tint": (0.7, 0.75),
    "vectors": (0.75, 0.8),
    "storing": (0.8, 0.85),
    "saving": (0.85, 1.0),
    "done": (1.0, 1.0),
}
_MESSAGES = {
    "queued": "Queued", "assets": "Loading the stamp catalogue", "storing": "Storing the original file",
    "decompress": "Decompressing", "land": "Converting land and freshwater", "ground": "Converting ground colour",
    "water_tint": "Converting water colour", "vectors": "Converting symbols, territories and labels",
    "saving": "Saving the project", "done": "Done",
}


@dataclass
class ImportJob:
    id: str
    world_id: uuid.UUID
    campaign_id: Optional[uuid.UUID]
    name: str
    on_missing: str
    file_name: str
    state: str = "running"
    phase: str = "queued"
    progress: float = 0.0
    message: str = "Queued"
    project_id: Optional[str] = None
    report: Optional[dict] = None
    error: Optional[str] = None
    finished_at: Optional[float] = None
    task: Optional[asyncio.Task] = None
    created: float = field(default_factory=time.monotonic)

    def set_phase(self, phase: str, frac: float = 0.0) -> None:
        lo, hi = _PHASES.get(phase, (self.progress, self.progress))
        self.phase = phase
        self.message = _MESSAGES.get(phase, phase)
        self.progress = round(max(self.progress, lo + (hi - lo) * max(0.0, min(1.0, frac))), 4)

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"id": self.id, "state": self.state, "phase": self.phase, "progress": self.progress,
                               "message": self.message}
        if self.state == "done":
            out["project_id"] = self.project_id
            out["report"] = self.report
        if self.state == "error":
            out["error"] = self.error
        return out


_jobs: dict[str, ImportJob] = {}


def _sweep() -> None:
    now = time.monotonic()
    for jid in [j.id for j in _jobs.values() if j.finished_at and now - j.finished_at > FINISHED_TTL_S]:
        _jobs.pop(jid, None)


def get_job(job_id: str) -> Optional[ImportJob]:
    _sweep()
    return _jobs.get(job_id)


def start_job(data: bytes, file_name: str, world_id: uuid.UUID, campaign_id: Optional[uuid.UUID], name: str,
              on_missing: str) -> ImportJob:
    _sweep()
    job = ImportJob(id=uuid.uuid4().hex, world_id=world_id, campaign_id=campaign_id, name=name,
                    on_missing=on_missing, file_name=file_name)
    _jobs[job.id] = job
    job.task = asyncio.get_running_loop().create_task(_run(job, data))
    return job


# ------------------------------------------------------------------------------ steps

def _assets_root() -> str:
    return os.path.abspath(settings.assets_dir)


def _store_source(data: bytes) -> "tuple[str, str]":
    sha = hashlib.sha256(data).hexdigest()
    rel = f"{ASSET_DIR}/{sha}.wonderdraft_map"
    full = os.path.join(_assets_root(), *rel.split("/"))
    if not os.path.isfile(full):
        os.makedirs(os.path.dirname(full), exist_ok=True)
        tmp = f"{full}.{uuid.uuid4().hex}.tmp"
        with open(tmp, "wb") as fh:
            fh.write(data)
        os.replace(tmp, full)
    return sha, rel


def _write_tiles(project_id: uuid.UUID, tiles: dict[str, bytes]) -> list[tuple[str, str, int]]:
    from app.services import tile_store

    out = []
    for h, data in tiles.items():
        rel = tile_store.relative_tile_path(project_id, h)
        tile_store.write_tile_file(rel, data)
        out.append((h, rel, len(data)))
    return out


async def _load_assets() -> list[dict]:
    from sqlalchemy import select

    from app.core.database import AsyncSessionLocal
    from app.models.map_projects import EditorAsset

    cols = (EditorAsset.id, EditorAsset.name, EditorAsset.kind, EditorAsset.category, EditorAsset.source,
            EditorAsset.set_name, EditorAsset.tags,
            EditorAsset.width, EditorAsset.height, EditorAsset.anchor_x, EditorAsset.anchor_y,
            EditorAsset.default_scale, EditorAsset.custom_colours, EditorAsset.raw_data)
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(*cols).where(EditorAsset.kind == "stamp"))).all()
    return [dict(r._mapping) for r in rows]


def _load_fonts() -> list[dict]:
    """The label font registry exactly as GET /api/editor-fonts builds it (WD 15 + the asset bank's
    fonts, whatever is built on this machine), read at import time."""
    from app.api.routers import editor_fonts

    index = editor_fonts._index()
    return [editor_fonts._detail(fid, index.get(fid)) for fid in editor_fonts._ids()]


async def _run(job: ImportJob, data: bytes) -> None:
    from sqlalchemy import select

    from app.core.database import AsyncSessionLocal
    from app.models import Asset
    from app.models.map_projects import MapProject, MapProjectTile

    from .convert import AssetIndex, convert_map

    project_id = uuid.uuid4()
    try:
        job.set_phase("assets")
        rows = await _load_assets()
        index = await asyncio.to_thread(AssetIndex, rows)
        fonts = await asyncio.to_thread(_load_fonts)

        def progress(phase: str, frac: float) -> None:
            job.set_phase(phase, frac)

        # Convert first: a file that can't be read is never filed as an asset.
        doc, tiles, report = await asyncio.to_thread(convert_map, data, index, job.on_missing,
                                                     file_name=job.file_name, progress=progress, fonts=fonts)

        job.set_phase("storing")
        sha, rel = await asyncio.to_thread(_store_source, data)
        async with AsyncSessionLocal() as db:
            asset = (await db.execute(select(Asset).where(Asset.sha256 == sha))).scalar_one_or_none()
            if asset is None:
                asset = Asset(filename=job.file_name, storage_path=rel, asset_type="other",
                              mime_type="application/octet-stream", file_size=len(data), sha256=sha,
                              source="wonderdraft", raw_data={"kind": "wonderdraft_map"})
                db.add(asset)
                await db.commit()
            asset_id = asset.id
        file_size = len(data)
        del data
        report["source"]["assetId"] = str(asset_id)
        report["source"]["sizeBytes"] = file_size

        job.set_phase("saving")
        written = await asyncio.to_thread(_write_tiles, project_id, tiles)
        del tiles
        job.set_phase("saving", 0.6)
        async with AsyncSessionLocal() as db:
            project = MapProject(id=project_id, world_id=job.world_id, campaign_id=job.campaign_id, mode="atlas",
                                 name=job.name, width=doc["canvas"]["width"], height=doc["canvas"]["height"],
                                 document=doc, revision=1)
            db.add(project)
            await db.flush()
            for h, rel_path, size in written:
                db.add(MapProjectTile(project_id=project_id, hash=h, path=rel_path, size_bytes=size))
            await db.commit()
        job.project_id = str(project_id)
        job.report = report
        job.state = "done"
        job.set_phase("done", 1.0)
        job.progress = 1.0
    except Exception as exc:  # noqa: BLE001 - reported through the job, never raised into the loop
        log.exception("wonderdraft import job %s failed", job.id)
        job.state = "error"
        job.error = str(exc) or exc.__class__.__name__
        job.message = "Import failed"
        try:
            from app.services import tile_store

            tile_store.remove_project_dir(project_id)
        except Exception:  # noqa: BLE001
            pass
    finally:
        job.finished_at = time.monotonic()
