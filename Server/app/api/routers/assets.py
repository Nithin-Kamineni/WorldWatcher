import asyncio
import hashlib
import logging
import mimetypes
import os
import uuid
from typing import Optional, get_args

from fastapi import APIRouter, Depends, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from starlette.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.utils import PaginationDep, apply_search, apply_sort, get_or_404, paginate
from app.core.config import settings
from app.core.database import get_db
from app.models import Asset
from app.models.map_projects import AssetTilePyramid
from app.schemas.common import Page, PageMeta
from app.schemas.map_projects import PyramidRead
from app.services.pyramid import build_pyramid
from app.schemas.reference import AssetRead, AssetType, AssetUpdate

router = APIRouter(prefix="/assets", tags=["assets"])
logger = logging.getLogger(__name__)


def _with_url(asset: Asset) -> AssetRead:
    data = AssetRead.model_validate(asset)
    data.url = f"/api/assets/{asset.id}/file"
    return data


def _safe_path(storage_path: str) -> str:
    """Resolve storage_path under the assets root, refusing traversal outside it."""
    root = os.path.abspath(settings.assets_dir)
    full = os.path.abspath(os.path.join(root, storage_path))
    if os.path.commonpath([root, full]) != root:
        raise HTTPException(status_code=400, detail="Invalid storage path")
    return full


@router.get("", response_model=Page[AssetRead])
async def list_assets(
    page: PaginationDep,
    q: Optional[str] = None,
    asset_type: Optional[str] = None,
    sort: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
):
    base = select(Asset)
    if asset_type:
        base = base.where(Asset.asset_type == asset_type)
    base = apply_search(base, Asset, ["filename"], q)
    sorted_stmt = apply_sort(base, Asset, sort, "created_at", default_desc=True)
    items, meta = await paginate(db, base, sorted_stmt, page)
    return Page(items=[_with_url(a) for a in items], meta=PageMeta(**meta))


@router.get("/{asset_id}", response_model=AssetRead)
async def get_asset(asset_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    obj = await get_or_404(db, Asset, asset_id)
    return _with_url(obj)


@router.get("/{asset_id}/file")
async def get_asset_file(asset_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    obj = await get_or_404(db, Asset, asset_id)
    full_path = _safe_path(obj.storage_path)
    if not os.path.isfile(full_path):
        raise HTTPException(status_code=404, detail="Asset file missing on disk")
    media_type = obj.mime_type or mimetypes.guess_type(full_path)[0] or "application/octet-stream"
    return FileResponse(full_path, media_type=media_type, filename=obj.filename)


# Thumbnails are cached on disk beside the originals, keyed by asset id and edge length, so a
# library page of 60 battle maps costs a few MB instead of a few hundred.
_THUMB_SIZES = (240, 480, 960)


def _make_thumb(src: str, dst: str, edge: int) -> None:
    import cv2  # declared dependency (wall detection); imported lazily like services/wall_detect.py
    import numpy as np

    data = np.fromfile(src, dtype=np.uint8)  # np.fromfile + imdecode copes with non-ASCII paths on Windows
    img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("unreadable image")
    h, w = img.shape[:2]
    scale = edge / max(h, w)
    if scale < 1:
        img = cv2.resize(img, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 82])
    if not ok:
        raise ValueError("encode failed")
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    tmp = dst + ".tmp"
    with open(tmp, "wb") as fh:
        fh.write(buf.tobytes())
    os.replace(tmp, dst)


@router.get("/{asset_id}/thumb")
async def get_asset_thumb(asset_id: uuid.UUID, size: int = 480, db: AsyncSession = Depends(get_db)):
    edge = min(_THUMB_SIZES, key=lambda s: abs(s - size))
    obj = await get_or_404(db, Asset, asset_id)
    full_path = _safe_path(obj.storage_path)
    if not os.path.isfile(full_path):
        raise HTTPException(status_code=404, detail="Asset file missing on disk")
    thumb = _safe_path(os.path.join("_thumbs", str(edge), f"{asset_id}.jpg"))
    if not os.path.isfile(thumb):
        try:
            await run_in_threadpool(_make_thumb, full_path, thumb, edge)
        except Exception:
            # Not an image OpenCV can read (svg, gif...) - the original still works as a thumbnail.
            return FileResponse(full_path, media_type=obj.mime_type or "application/octet-stream")
    return FileResponse(thumb, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=604800"})


# Every client upload path is an image picker (checklist R14). Raster formats only: an SVG is
# served back inline from this origin by get_asset_file, so it could carry script.
# Maps each allowed format to (extensions, accepted declared content types).
_UPLOAD_FORMATS: dict[str, tuple[tuple[str, ...], tuple[str, ...]]] = {
    "png": ((".png",), ("image/png",)),
    "jpeg": ((".jpg", ".jpeg", ".jfif"), ("image/jpeg", "image/jpg", "image/pjpeg")),
    "gif": ((".gif",), ("image/gif",)),
    "webp": ((".webp",), ("image/webp",)),
    "bmp": ((".bmp",), ("image/bmp", "image/x-ms-bmp")),
    "avif": ((".avif",), ("image/avif",)),
}
# Declared types that say nothing either way (some browsers send these for any file); the
# extension and the file's own bytes still have to agree.
_GENERIC_CONTENT_TYPES = {"", "application/octet-stream"}


def _sniff_image_format(head: bytes) -> Optional[str]:
    """The format the file's leading bytes actually are, or None if it is not an allowed image."""
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if head.startswith((b"GIF87a", b"GIF89a")):
        return "gif"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    if head.startswith(b"BM"):
        return "bmp"
    if head[4:8] == b"ftyp" and head[8:12] in (b"avif", b"avis"):
        return "avif"
    return None


def _validate_upload(filename: str, content_type: str, content: bytes) -> str:
    """Check an upload is an allowed image by extension, declared type AND content. Returns the
    normalised extension to store it under; raises 415 otherwise."""
    allowed = ", ".join(ext for exts, _ in _UPLOAD_FORMATS.values() for ext in exts)
    fmt = _sniff_image_format(content[:16])
    if fmt is None:
        raise HTTPException(status_code=415, detail=f"Unsupported file type. Allowed image formats: {allowed}")
    exts, types = _UPLOAD_FORMATS[fmt]
    ext = os.path.splitext(filename)[1].lower()
    if ext and ext not in exts:
        raise HTTPException(
            status_code=415, detail=f"File extension '{ext}' does not match its {fmt.upper()} content"
        )
    declared = (content_type or "").split(";")[0].strip().lower()
    if declared not in _GENERIC_CONTENT_TYPES and declared not in types:
        raise HTTPException(
            status_code=415, detail=f"Content type '{declared}' does not match its {fmt.upper()} content"
        )
    return ext or exts[0]


@router.post("/upload", response_model=AssetRead, status_code=201)
async def upload_asset(
    file: UploadFile,
    asset_type: str,
    db: AsyncSession = Depends(get_db),
):
    if asset_type not in get_args(AssetType):
        raise HTTPException(status_code=400, detail=f"Invalid asset_type '{asset_type}'")

    max_bytes = settings.ww_asset_upload_max_mb * 1024 * 1024
    too_big = HTTPException(status_code=413, detail=f"File exceeds {settings.ww_asset_upload_max_mb}MB limit")
    # Refuse on the multipart part's size before reading it into memory when it is known.
    if file.size is not None and file.size > max_bytes:
        raise too_big
    content = await file.read(max_bytes + 1)
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")
    if len(content) > max_bytes:
        raise too_big

    ext = _validate_upload(file.filename or "", file.content_type or "", content)

    sha256 = hashlib.sha256(content).hexdigest()

    existing = (await db.execute(select(Asset).where(Asset.sha256 == sha256))).scalar_one_or_none()
    if existing:
        return _with_url(existing)

    relative_dir = os.path.join("uploads", asset_type)
    storage_path = os.path.join(relative_dir, f"{sha256}{ext}")
    full_path = _safe_path(storage_path)
    os.makedirs(os.path.dirname(full_path), exist_ok=True)
    with open(full_path, "wb") as fh:
        fh.write(content)

    obj = Asset(
        filename=file.filename or f"{sha256}{ext}",
        storage_path=storage_path.replace(os.sep, "/"),
        asset_type=asset_type,
        mime_type=file.content_type,
        file_size=len(content),
        sha256=sha256,
        source="upload",
    )
    db.add(obj)
    await db.commit()
    await db.refresh(obj)
    return _with_url(obj)


@router.patch("/{asset_id}", response_model=AssetRead)
async def update_asset(asset_id: uuid.UUID, payload: AssetUpdate, db: AsyncSession = Depends(get_db)):
    obj = await get_or_404(db, Asset, asset_id)
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(obj, key, value)
    await db.commit()
    await db.refresh(obj)
    return _with_url(obj)


def _remove_asset_files(asset_id: uuid.UUID, storage_path: Optional[str]) -> None:
    """Everything on disk that belongs to one asset: its pyramid, its cached thumbs and - when
    `storage_path` is given - the original. Missing files are fine (never built, or already gone)."""
    import shutil

    shutil.rmtree(_safe_path(os.path.join("_pyramids", str(asset_id))), ignore_errors=True)
    for edge in _THUMB_SIZES:
        try:
            os.remove(_safe_path(os.path.join("_thumbs", str(edge), f"{asset_id}.jpg")))
        except FileNotFoundError:
            pass
    if storage_path:
        try:
            os.remove(_safe_path(storage_path))
        except FileNotFoundError:
            pass


@router.delete("/{asset_id}", status_code=204)
async def delete_asset(asset_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    """Delete the row and its files. Uploads are content-addressed (sha256), so the original is
    removed only when no other asset row still points at the same file."""
    obj = await get_or_404(db, Asset, asset_id)
    storage_path = obj.storage_path
    await db.delete(obj)
    await db.commit()
    shared = storage_path and (await db.execute(select(Asset.id).where(Asset.storage_path == storage_path).limit(1))).first()
    await run_in_threadpool(_remove_asset_files, asset_id, None if shared else storage_path)


# ---- Tile pyramids (Plan/04 §5, phase1-api-contract): 512² WebP mips the play map streams
# instead of decoding a whole 8K/16K background. Built by services/pyramid.py - export jobs
# build one for every map_export; build_pyramid(asset_id) does any existing image.


@router.get("/{asset_id}/pyramid", response_model=PyramidRead)
async def get_asset_pyramid(asset_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    row = await db.get(AssetTilePyramid, asset_id)
    if row is None:
        raise HTTPException(status_code=404, detail=f"Asset '{asset_id}' has no tile pyramid")
    return row


#: Pyramid builds in flight, so a page opened twice (or by two tabs) asks once.
_PYRAMID_BUILDS: set = set()


@router.post("/{asset_id}/pyramid")
async def request_asset_pyramid(asset_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    """Build this image's pyramid if it has none (Phase P: the Pixi play map asks the first time
    it opens a floor, and uses the full image meanwhile). 200 + meta when it already exists,
    202 when a build was started or is running. The build runs after the response, in its own
    session, so the request returns at once."""
    row = await db.get(AssetTilePyramid, asset_id)
    if row is not None:
        return JSONResponse(PyramidRead.model_validate(row).model_dump(), status_code=200)
    await get_or_404(db, Asset, asset_id)
    if asset_id not in _PYRAMID_BUILDS:
        _PYRAMID_BUILDS.add(asset_id)

        async def _build() -> None:
            try:
                await build_pyramid(asset_id)
            except Exception:  # noqa: BLE001 - a bad image must not take the server down
                logger.exception("pyramid build failed for %s", asset_id)
            finally:
                _PYRAMID_BUILDS.discard(asset_id)

        asyncio.get_running_loop().create_task(_build())
    return JSONResponse({"status": "building"}, status_code=202)


@router.get("/{asset_id}/pyramid/{level:int}/{x:int}_{y:int}")
async def get_asset_pyramid_tile(asset_id: uuid.UUID, level: int, x: int, y: int, db: AsyncSession = Depends(get_db)):
    row = await db.get(AssetTilePyramid, asset_id)
    if row is None or not (0 <= level < row.levels):
        raise HTTPException(status_code=404, detail="No such pyramid level")
    full = _safe_path(f"{row.dir}/{level}/{x}_{y}.webp")
    if not os.path.isfile(full):
        raise HTTPException(status_code=404, detail="No such pyramid tile")
    # Immutable: a pyramid belongs to one asset, and an asset's bytes never change (sha256).
    return FileResponse(
        full, media_type="image/webp", headers={"Cache-Control": "public, max-age=31536000, immutable"}
    )
