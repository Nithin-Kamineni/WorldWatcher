"""Wonderdraft `.wonderdraft_map` import (map editor Phase 8, Q6).

* ``GET /wonderdraft/maps`` - the maps in Wonderdraft's own folder (``%APPDATA%\\Wonderdraft\\maps``
  and its ``backup`` subfolder; ``WW_WONDERDRAFT_MAPS`` overrides the root), newest first.
* ``POST /jobs/wonderdraft-import`` - multipart: ``world_id``, optional ``campaign_id``, ``name``,
  ``on_missing`` ('placeholder' | 'substitute' | 'skip'), and EITHER ``file`` OR ``path`` (which
  must be one of the listed files). 201 ``{job_id}``.
* ``GET /jobs/wonderdraft-import/{job_id}`` - progress, then ``project_id`` + the import report.

The conversion is services/wd_import (pure, tested without a DB); the job registry is in
memory (services/wd_import/jobs.py). This router is registered BEFORE jobs.router so its two
``/jobs/wonderdraft-import`` paths are matched before jobs.py's ``/jobs/{job_id}`` ones.

Files in Wonderdraft's folder are only ever READ (opened, copied into memory), never modified.
"""
import os
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.api.utils import get_or_404
from app.core.database import get_db
from app.models import Campaign, World
from app.schemas.wonderdraft import WonderdraftImportCreated, WonderdraftImportJob, WonderdraftMapFile
from app.services.wd_import import jobs as wd_jobs
from app.services.wd_import.convert import peek_size
from app.services.wd_import.policy import DEFAULT_ON_MISSING, ON_MISSING_POLICIES

router = APIRouter(tags=["wonderdraft"])

EXT = ".wonderdraft_map"
#: A 4096x2048 map is ~5 MB on disk (100 MB decompressed); 16K maps are far bigger.
MAX_UPLOAD_BYTES = 512 * 1024 * 1024


def wonderdraft_maps_root() -> str:
    env = os.environ.get("WW_WONDERDRAFT_MAPS")
    if env:
        return os.path.abspath(env)
    appdata = os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Roaming")
    return os.path.abspath(os.path.join(appdata, "Wonderdraft", "maps"))


def _folders() -> list[tuple[str, str]]:
    root = wonderdraft_maps_root()
    return [("maps", root), ("backup", os.path.join(root, "backup"))]


def _list_maps() -> list[dict]:
    out = []
    for folder, d in _folders():
        if not os.path.isdir(d):
            continue
        for entry in os.scandir(d):
            if not entry.is_file() or not entry.name.lower().endswith(EXT):
                continue
            st = entry.stat()
            row = {"path": os.path.abspath(entry.path), "name": entry.name[: -len(EXT)], "folder": folder,
                   "size_bytes": st.st_size, "modified": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
                   "_mtime": st.st_mtime}
            size = peek_size(entry.path)
            if size:
                row["width"], row["height"] = size
            out.append(row)
    out.sort(key=lambda r: r["_mtime"], reverse=True)
    for r in out:
        r.pop("_mtime")
    return out


def resolve_listed_path(path: str) -> str:
    """The real path of `path` when it is a .wonderdraft_map directly inside one of the listed
    folders; 400 otherwise (no traversal, no other folders, no other file types)."""
    if not path or "\0" in path:
        raise HTTPException(status_code=400, detail="path is empty")
    full = os.path.realpath(os.path.abspath(path))
    allowed = {os.path.normcase(os.path.realpath(d)) for _, d in _folders()}
    if os.path.normcase(os.path.dirname(full)) not in allowed or not full.lower().endswith(EXT):
        raise HTTPException(status_code=400, detail="path must be a .wonderdraft_map in Wonderdraft's maps or backup folder")
    if not os.path.isfile(full):
        raise HTTPException(status_code=400, detail="no such file in Wonderdraft's maps folder")
    return full


@router.get("/wonderdraft/maps", response_model=list[WonderdraftMapFile])
async def list_wonderdraft_maps():
    return await run_in_threadpool(_list_maps)


def _read_file(path: str) -> bytes:
    with open(path, "rb") as fh:  # read-only: Wonderdraft's own files are never modified
        return fh.read()


@router.post("/jobs/wonderdraft-import", response_model=WonderdraftImportCreated, status_code=201)
async def create_wonderdraft_import(
    world_id: uuid.UUID = Form(...),
    campaign_id: Optional[uuid.UUID] = Form(None),
    name: Optional[str] = Form(None),
    on_missing: Optional[str] = Form(None),
    path: Optional[str] = Form(None),
    file: Optional[UploadFile] = File(None),
    db: AsyncSession = Depends(get_db),
):
    policy = on_missing or DEFAULT_ON_MISSING
    if policy not in ON_MISSING_POLICIES:
        raise HTTPException(status_code=400, detail=f"on_missing must be one of {', '.join(ON_MISSING_POLICIES)}")
    has_file = file is not None and bool(file.filename)
    if has_file == bool(path):
        raise HTTPException(status_code=400, detail="send exactly one of `file` or `path`")
    await get_or_404(db, World, world_id)
    if campaign_id is not None:
        campaign = await get_or_404(db, Campaign, campaign_id)
        if campaign.world_id != world_id:
            raise HTTPException(status_code=422, detail="campaign_id belongs to a different world")

    if has_file:
        if file.size is not None and file.size > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="file is too large")
        data = await file.read(MAX_UPLOAD_BYTES + 1)
        if len(data) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="file is too large")
        file_name = os.path.basename(file.filename or "map.wonderdraft_map")
    else:
        full = resolve_listed_path(path or "")
        data = await run_in_threadpool(_read_file, full)
        file_name = os.path.basename(full)
    if not data:
        raise HTTPException(status_code=400, detail="the file is empty")
    if data[:4] != b"GCPF":
        raise HTTPException(status_code=400, detail="not a Wonderdraft map (it does not start with 'GCPF')")

    stem = file_name[: -len(EXT)] if file_name.lower().endswith(EXT) else os.path.splitext(file_name)[0]
    project_name = (name or "").strip() or stem or "Imported map"
    job = wd_jobs.start_job(data, file_name, world_id, campaign_id, project_name, policy)
    return WonderdraftImportCreated(job_id=job.id)


@router.get("/jobs/wonderdraft-import/{job_id}", response_model=WonderdraftImportJob)
async def get_wonderdraft_import(job_id: str):
    job = wd_jobs.get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail=f"Import job '{job_id}' not found")
    return job.to_dict()
