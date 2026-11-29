"""Universal VTT (`.dd2vtt`) export and import for the map editor's battlemaps (Phase 7).

The format and the browser half are in `Client/src/editor/core/battle/dd2vtt.ts`; the server
half (image resize, base64, the file on disk) is `services/vtt.py`.

* `POST /vtt/export` - the client exported the floor (`/jobs/export`, variant `file`) and sends
  that asset id, the target image size and the dd2vtt JSON minus `image`. We resize, splice the
  image in, write `<assets>/_vtt/<id>.dd2vtt` and answer its URL; `GET /vtt/files/{id}` serves
  it as a download (the desktop shell / save picker stream it straight to disk).
* `POST /vtt/import` (multipart) and `POST /vtt/import-path` (a local file, automation) - parse a
  `.dd2vtt`, file its picture as an `editor_assets` row (source `custom`, kind `map-image`) and
  answer everything else. The client builds the new battlemap project from it.
"""
from __future__ import annotations

import hashlib
import os
import uuid
from typing import Any, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import and_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.core.config import settings
from app.core.database import get_db
from app.models import Asset
from app.models.map_projects import EditorAsset
from app.services import vtt as vtt_service
from app.services.vtt import VttError

router = APIRouter(prefix="/vtt", tags=["editor"])

#: Universal VTT extensions (Dungeondraft writes .dd2vtt; others use .uvtt / .df2vtt).
VTT_EXTENSIONS = (".dd2vtt", ".uvtt", ".df2vtt")
MAX_SIDE = 16384


class VttExportRequest(BaseModel):
    asset_id: uuid.UUID
    width: int = Field(ge=1, le=MAX_SIDE)
    height: int = Field(ge=1, le=MAX_SIDE)
    #: The dd2vtt object without `image`.
    document: dict[str, Any]
    #: Delete the source render afterwards when it is a VTT-only intermediate (export variant
    #: `file`) that nothing references.
    discard_source: bool = True


class VttExportResult(BaseModel):
    file_id: str
    url: str
    bytes: int
    width: int
    height: int


class VttImportPath(BaseModel):
    path: str = Field(min_length=1, max_length=1024)
    name: Optional[str] = Field(default=None, max_length=200)


class VttImportResult(BaseModel):
    editor_asset_id: uuid.UUID
    asset_id: uuid.UUID
    #: The stored picture (shrunk to fit 8192 when the source is bigger).
    image_width: int
    image_height: int
    #: The source picture's own size (what the new map is sized from).
    source_width: int
    source_height: int
    #: The dd2vtt object without `image`.
    document: dict[str, Any]


def _safe(rel: str) -> str:
    root = os.path.abspath(settings.assets_dir)
    full = os.path.abspath(os.path.join(root, rel))
    if os.path.commonpath([root, full]) != root:
        raise HTTPException(status_code=400, detail="Invalid storage path")
    return full


# ------------------------------------------------------------------------------ export

@router.post("/export", response_model=VttExportResult, status_code=201)
async def export_dd2vtt(payload: VttExportRequest, db: AsyncSession = Depends(get_db)):
    asset = await db.get(Asset, payload.asset_id)
    if asset is None:
        raise HTTPException(status_code=404, detail="Rendered map not found")
    src = _safe(asset.storage_path)
    if not os.path.isfile(src):
        raise HTTPException(status_code=404, detail="Rendered map missing on disk")
    try:
        png = await run_in_threadpool(vtt_service.resized_png, src, payload.width, payload.height)
        file_id, size = await run_in_threadpool(vtt_service.write_dd2vtt, payload.document, png)
    except VttError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    del png
    raw = asset.raw_data if isinstance(asset.raw_data, dict) else {}
    if payload.discard_source and raw.get("purpose") == "file":
        storage_path = asset.storage_path
        try:
            await db.delete(asset)
            await db.commit()
        except IntegrityError:  # something started using that render meanwhile: keep it
            await db.rollback()
        else:
            try:
                os.remove(_safe(storage_path))
            except OSError:
                pass
    return VttExportResult(file_id=file_id, url=f"/vtt/files/{file_id}", bytes=size, width=payload.width, height=payload.height)


@router.get("/files/{file_id}")
async def get_dd2vtt_file(file_id: str, name: Optional[str] = Query(default=None, max_length=200)):
    full = vtt_service.file_path(file_id)
    if full is None:
        raise HTTPException(status_code=404, detail="VTT file not found (they are kept for an hour)")
    stem = "".join(c if c.isalnum() or c in " -_." else " " for c in (name or "map")).strip() or "map"
    if not stem.lower().endswith(".dd2vtt"):
        stem += ".dd2vtt"
    return FileResponse(full, media_type="application/json", filename=stem)


# ------------------------------------------------------------------------------ import

async def _import(db: AsyncSession, content: bytes, filename: str) -> VttImportResult:
    try:
        doc, image, fmt = await run_in_threadpool(vtt_service.split_dd2vtt, content)
        stored, sfmt, w, h, sw, sh = await run_in_threadpool(vtt_service.prepare_import_image, image, fmt)
    except VttError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    del content, image
    sha = hashlib.sha256(stored).hexdigest()
    asset = (await db.execute(select(Asset).where(Asset.sha256 == sha))).scalar_one_or_none()
    if asset is None:
        ext = "jpg" if sfmt == "jpeg" else sfmt
        storage_path = f"uploads/editor_asset/{sha}.{ext}"
        full = _safe(storage_path)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        if not os.path.isfile(full):
            with open(full, "wb") as fh:
                fh.write(stored)
        asset = Asset(filename=f"{os.path.splitext(filename)[0] or 'map'}.{ext}", storage_path=storage_path,
                      asset_type="editor_asset", mime_type=f"image/{sfmt}", width=w, height=h, file_size=len(stored),
                      sha256=sha, source="custom")
        db.add(asset)
        await db.flush()
    row = (await db.execute(select(EditorAsset).where(and_(
        EditorAsset.asset_id == asset.id, EditorAsset.source == "custom", EditorAsset.kind == "map-image",
    )))).scalars().first()
    if row is None:
        stem = os.path.splitext(os.path.basename(filename))[0] or "Imported map"
        row = EditorAsset(
            source="custom", kind="map-image", pack="imported", set_name="imported-map", category="imported-map",
            name=stem[:200], tags=["imported-map", "dd2vtt"], asset_id=asset.id, width=w, height=h,
            anchor_x=0.0, anchor_y=0.0, default_scale=1.0, paintable=False, custom_colours=0, campaign_id=None,
            is_favorite=False, raw_data={"filename": filename, "sha256": sha, "format": sfmt, "source_size": [sw, sh]},
        )
        db.add(row)
    await db.commit()
    await db.refresh(row)
    return VttImportResult(editor_asset_id=row.id, asset_id=asset.id, image_width=w, image_height=h,
                           source_width=sw, source_height=sh, document=doc)


@router.post("/import", response_model=VttImportResult, status_code=201)
async def import_dd2vtt(file: UploadFile = File(...), db: AsyncSession = Depends(get_db)):
    max_bytes = vtt_service.IMPORT_MAX_MB * 1024 * 1024
    if file.size is not None and file.size > max_bytes:
        raise HTTPException(status_code=413, detail=f"File exceeds {vtt_service.IMPORT_MAX_MB} MB")
    content = await file.read(max_bytes + 1)
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")
    if len(content) > max_bytes:
        raise HTTPException(status_code=413, detail=f"File exceeds {vtt_service.IMPORT_MAX_MB} MB")
    return await _import(db, content, file.filename or "map.dd2vtt")


def _read_file(path: str) -> bytes:
    with open(path, "rb") as fh:
        return fh.read()


@router.post("/import-path", response_model=VttImportResult, status_code=201)
async def import_dd2vtt_path(payload: VttImportPath, db: AsyncSession = Depends(get_db)):
    """A Universal VTT file on this PC (automation's `vtt.import {path}`). Only the VTT
    extensions are read - the local backend is not a general file reader."""
    path = os.path.abspath(payload.path)
    if os.path.splitext(path)[1].lower() not in VTT_EXTENSIONS:
        raise HTTPException(status_code=415, detail=f"Only {', '.join(VTT_EXTENSIONS)} files can be imported")
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="No such file")
    if os.path.getsize(path) > vtt_service.IMPORT_MAX_MB * 1024 * 1024:
        raise HTTPException(status_code=413, detail=f"File exceeds {vtt_service.IMPORT_MAX_MB} MB")
    content = await run_in_threadpool(_read_file, path)
    return await _import(db, content, payload.name or os.path.basename(path))
