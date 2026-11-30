"""Server-side stitch + encode of a map editor export (Plan/04 §4.4, phase1-api-contract).

The browser never holds the full 8K/16K bitmap. It renders the map in chunks, reads each
back and PUTs the raw RGBA8 here; the chunks land in a numpy MEMMAP under
`<assets_dir>/_jobs/<job_id>/canvas.rgba`, so the backend does not hold it in RAM either
until encode time. `finish` checks every chunk arrived, then a background task encodes the
PNG (OpenCV), files it as an `assets` row exactly like an upload
(`uploads/map_export/<sha256>.png`, asset_type `map_export`), points the project's
`rendered_asset_id` at it (revision NOT bumped - the render is not the document) and builds
its 512² WebP pyramid (services/pyramid.py) for the play map.

THE REGISTRY IS IN MEMORY. The backend is a single process (scripts/dev-backend.ps1 runs one
uvicorn; never `--workers`), so a dict is the whole job system: no queue, no table. A
restart loses jobs in flight - the client sees 404 on its next poll and re-exports - and
the next job sweeps their leftover work directories. Finished jobs are forgotten after
`FINISHED_TTL_S`; a job still receiving that has seen no chunk for `IDLE_TTL_S` is
cancelled.

Threading: chunk writes run in the threadpool and the encode in a worker thread, while the
event loop does the DB writes. The PNG (services/png_encode.py) and the pyramid each fan
out over every core. Each job's `lock` serialises memmap access against
cancel/finish, because touching a memmap after its mapping is released crashes the process
rather than raising.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import math
import os
import shutil
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Optional

import numpy as np

from app.core.config import settings
from app.services import png_encode
from app.services import pyramid as pyramid_service

log = logging.getLogger(__name__)

JOBS_DIRNAME = "_jobs"
FINISHED_TTL_S = 3600
IDLE_TTL_S = 3600
#: zlib level for the PNG. 1 is ~3x faster than OpenCV's old default of 3 for a few % size.
#: (A textured 8K map barely compresses at any level - 192 MB of RGB -> ~81 MB.)
PNG_COMPRESSION = 1

#: Share of `progress` spent on the PNG; the pyramid fills the rest.
_PNG_SHARE = 0.35


@dataclass
class ExportJob:
    id: str
    project_id: uuid.UUID
    width: int
    height: int
    chunk_size: int
    kind: str = "export"
    status: str = "receiving"
    progress: float = 0.0
    message: Optional[str] = None
    result: Optional[dict[str, Any]] = None
    received: set[tuple[int, int]] = field(default_factory=set)
    cancel: threading.Event = field(default_factory=threading.Event)
    lock: threading.Lock = field(default_factory=threading.Lock)
    mm: Optional[np.memmap] = None
    touched: float = field(default_factory=time.monotonic)
    finished_at: Optional[float] = None
    task: Optional[asyncio.Task] = None
    timings: dict[str, float] = field(default_factory=dict)
    #: Which column the render fills (Phase 8 publish, services/map_publish.py): `gm` =
    #: rendered_asset_id (every plain export), `player` = player_asset_id, `both` = the two
    #: (a map with no GM-only layer renders once).
    variant: str = "gm"
    #: Set by a PUBLISH: the document revision + render key(s) the chunks were rendered from,
    #: recorded on the asset as "published at revision N". None for a plain export.
    revision: Optional[int] = None
    render_key: Optional[str] = None
    player_render_key: Optional[str] = None
    #: Phase 9 export options (schemas ExportJobCreate): file format + quality, pyramid (None =
    #: the variant's default), a credit line drawn bottom-right, the 16K experimental switch.
    format: str = "png"
    quality: int = 92
    pyramid: Optional[bool] = None
    attribution: Optional[str] = None
    experimental: bool = False

    @property
    def wants_pyramid(self) -> bool:
        return self.variant != "file" if self.pyramid is None else bool(self.pyramid)

    @property
    def cols(self) -> int:
        return math.ceil(self.width / self.chunk_size)

    @property
    def rows(self) -> int:
        return math.ceil(self.height / self.chunk_size)

    @property
    def work_dir(self) -> str:
        return os.path.join(jobs_root(), self.id)

    def as_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "status": self.status,
            "progress": round(self.progress, 4),
            "message": self.message,
            "result": self.result,
            "variant": self.variant,
        }


_jobs: dict[str, ExportJob] = {}
_registry_lock = threading.Lock()
_swept_stale_dirs = False


class JobError(Exception):
    """A request the job cannot take in its current state; carries the HTTP status."""

    def __init__(self, status: int, detail: str, **extra: Any):
        super().__init__(detail)
        self.status = status
        self.detail = detail
        self.extra = extra


def jobs_root() -> str:
    return os.path.join(os.path.abspath(settings.assets_dir), JOBS_DIRNAME)


def get_job(job_id: str) -> Optional[ExportJob]:
    with _registry_lock:
        return _jobs.get(job_id)


def chunk_dims(job: ExportJob, cx: int, cy: int) -> Optional[tuple[int, int]]:
    """(cw, ch) of chunk (cx, cy), or None if it is outside the canvas."""
    if cx < 0 or cy < 0 or cx >= job.cols or cy >= job.rows:
        return None
    cs = job.chunk_size
    return min(cs, job.width - cx * cs), min(cs, job.height - cy * cs)


def missing_chunks(job: ExportJob) -> list[list[int]]:
    return [[cx, cy] for cy in range(job.rows) for cx in range(job.cols) if (cx, cy) not in job.received]


def _release(job: ExportJob) -> None:
    """Drop the memmap and delete the work dir. Caller holds job.lock."""
    job.mm = None  # last reference: unmaps and closes the file, so Windows lets us delete it
    shutil.rmtree(job.work_dir, ignore_errors=True)


def _prune_locked(now: float) -> None:
    for jid, job in list(_jobs.items()):
        if job.status in ("done", "failed", "cancelled"):
            if job.finished_at is not None and now - job.finished_at > FINISHED_TTL_S:
                del _jobs[jid]
        elif job.status == "receiving" and now - job.touched > IDLE_TTL_S:
            with job.lock:
                job.cancel.set()
                job.status, job.message, job.finished_at = "cancelled", "abandoned (no chunks received)", now
                _release(job)


def _sweep_stale_dirs_locked() -> None:
    """Work dirs left by a previous backend process (its registry died with it)."""
    global _swept_stale_dirs
    if _swept_stale_dirs:
        return
    _swept_stale_dirs = True
    root = jobs_root()
    if not os.path.isdir(root):
        return
    for name in os.listdir(root):
        if name not in _jobs:
            shutil.rmtree(os.path.join(root, name), ignore_errors=True)


# ---------------------------------------------------------------- Phase 9: 16K guard + estimate

#: The 16K switch is refused below this much free disk (the user's call, 2026-11-29).
MIN_FREE_BYTES = 3 * 1024**3
#: WebP's hard limit per side.
WEBP_MAX_SIDE = 16383
#: Measured: an 8K (8192x8192) export is ~20 s end to end on the dev PC; time scales with px.
_SECONDS_PER_8K = 20.0


def _free_bytes() -> int:
    probe = os.path.abspath(settings.assets_dir)
    while probe and not os.path.isdir(probe):
        parent = os.path.dirname(probe)
        if parent == probe:
            break
        probe = parent
    try:
        return shutil.disk_usage(probe or ".").free
    except OSError:
        return 0


def estimate(width: int, height: int, fmt: str = "png", pyramid: bool = False, free: Optional[int] = None) -> dict[str, Any]:
    """Disk + time an export needs: the memmap canvas (RGBA), the encoded file and, if asked,
    the pyramid. Arithmetic over measured ratios; `free_bytes` is the assets drive."""
    px = width * height
    encoded = {"png": 0.45, "jpeg": 0.12, "webp": 0.1}.get(fmt, 0.45) * px * 3
    needed = int(px * 4 + encoded + (px * 3 * 0.15 * 1.34 if pyramid else 0))
    seconds = round(_SECONDS_PER_8K * px / (8192 * 8192) * (1.4 if pyramid else 1.0), 1)
    free = _free_bytes() if free is None else free
    ok, reason = True, None
    if free < MIN_FREE_BYTES:
        ok, reason = False, f"Only {free / 1024**3:.1f} GB free on the assets drive; a 16K export needs at least 3 GB."
    elif free < needed:
        ok, reason = False, f"Needs ~{needed / 1024**3:.1f} GB free, {free / 1024**3:.1f} GB available."
    return {"width": width, "height": height, "needed_bytes": needed, "free_bytes": free,
            "min_free_bytes": MIN_FREE_BYTES, "seconds": seconds, "ok": ok, "reason": reason}


def _active_locked() -> list[ExportJob]:
    return [j for j in _jobs.values() if j.status in ("receiving", "encoding", "pyramid")]


def create_job(
    project_id: uuid.UUID,
    width: int,
    height: int,
    chunk_size: int,
    variant: str = "gm",
    revision: Optional[int] = None,
    render_key: Optional[str] = None,
    player_render_key: Optional[str] = None,
    *,
    fmt: str = "png",
    quality: int = 92,
    pyramid: Optional[bool] = None,
    attribution: Optional[str] = None,
    experimental: bool = False,
) -> ExportJob:
    if fmt == "webp" and max(width, height) > WEBP_MAX_SIDE:
        raise JobError(400, f"WebP is limited to {WEBP_MAX_SIDE} px per side - export PNG or JPEG instead")
    if max(width, height) > 8192 and not experimental:
        raise JobError(400, "Exports over 8192 px per side need the experimental 16K switch")
    job = ExportJob(
        id=uuid.uuid4().hex, project_id=project_id, width=width, height=height, chunk_size=chunk_size,
        variant=variant, revision=revision, render_key=render_key, player_render_key=player_render_key,
        format=fmt, quality=quality, pyramid=pyramid, attribution=(attribution or "").strip() or None,
        experimental=experimental,
    )
    with _registry_lock:
        _prune_locked(time.monotonic())
        _sweep_stale_dirs_locked()
        if experimental:
            # One job at a time: a 16K canvas is a GB memmap plus a GB-sized encode.
            if _active_locked():
                raise JobError(409, "Another export is running - wait for it to finish before a 16K export")
            est = estimate(width, height, fmt, job.wants_pyramid)
            if not est["ok"]:
                raise JobError(507, est["reason"] or "Not enough free disk", estimate=est)
        elif any(j.experimental for j in _active_locked()):
            raise JobError(409, "A 16K export is running - wait for it to finish")
        os.makedirs(job.work_dir, exist_ok=True)
        job.mm = np.memmap(os.path.join(job.work_dir, "canvas.rgba"), dtype=np.uint8, mode="w+", shape=(height, width, 4))
        _jobs[job.id] = job
    return job


def write_chunk(job: ExportJob, cx: int, cy: int, data: bytes) -> None:
    """Copy one RGBA8 chunk into the memmap (blocking; run it in the threadpool)."""
    dims = chunk_dims(job, cx, cy)
    if dims is None:
        raise JobError(400, f"Chunk ({cx}, {cy}) is outside a {job.cols}x{job.rows} chunk grid")
    cw, ch = dims
    expected = cw * ch * 4
    if len(data) != expected:
        raise JobError(400, f"Chunk ({cx}, {cy}) must be {cw}x{ch} RGBA8 = {expected} bytes, got {len(data)}")
    with job.lock:
        if job.status != "receiving" or job.mm is None:
            raise JobError(409, f"Job is {job.status}, not receiving chunks")
        t0 = time.perf_counter()
        x0, y0 = cx * job.chunk_size, cy * job.chunk_size
        job.mm[y0 : y0 + ch, x0 : x0 + cw] = np.frombuffer(data, dtype=np.uint8).reshape(ch, cw, 4)
        job.timings["write"] = job.timings.get("write", 0.0) + time.perf_counter() - t0
        job.received.add((cx, cy))
        job.touched = time.monotonic()
        job.progress = len(job.received) / (job.cols * job.rows)


def finish(job: ExportJob) -> None:
    """Validate completeness and start the encode on the running event loop."""
    with job.lock:
        if job.status != "receiving":
            raise JobError(409, f"Job is {job.status}, not receiving chunks")
        missing = missing_chunks(job)
        if missing:
            raise JobError(400, f"{len(missing)} chunk(s) not received", missing=missing)
        job.status, job.progress = "encoding", 0.0
    job.task = asyncio.get_running_loop().create_task(_run(job))


def cancel(job: ExportJob) -> None:
    """Cancel and forget. A running encode notices the flag and cleans up after itself."""
    job.cancel.set()
    with job.lock:
        if job.status in ("receiving", "encoding", "pyramid"):
            job.status, job.message = "cancelled", "cancelled"
            job.finished_at = time.monotonic()
        # Safe at any stage: every memmap access happens under job.lock.
        _release(job)
    with _registry_lock:
        _jobs.pop(job.id, None)


def _check_cancel(job: ExportJob) -> None:
    if job.cancel.is_set():
        raise pyramid_service.Cancelled()


# ---------------------------------------------------------------- the encode


def _encode_png(job: ExportJob) -> tuple[np.ndarray, bytes]:
    """memmap -> (BGR[A] image for the pyramid, PNG bytes). Drops the alpha channel when
    the render is fully opaque (the usual case): a third smaller, faster to encode."""
    import cv2

    with job.lock:
        _check_cancel(job)
        mm = job.mm
        if mm is None:
            raise pyramid_service.Cancelled()
        t0 = time.perf_counter()
        opaque = int(mm[..., 3].min()) == 255
        img = cv2.cvtColor(mm, cv2.COLOR_RGBA2BGR if opaque else cv2.COLOR_RGBA2BGRA)
        # The stitched copy is all we need from here on: free the memmap + its file now
        # (local reference first, or Windows refuses to delete the still-mapped file).
        del mm
        _release(job)
    job.timings["convert"] = time.perf_counter() - t0
    _check_cancel(job)
    if job.attribution:
        draw_attribution(img, job.attribution)
    if job.format in ("jpeg", "webp"):
        t0 = time.perf_counter()
        if img.ndim == 3 and img.shape[2] == 4 and job.format == "jpeg":
            img = cv2.cvtColor(img, cv2.COLOR_BGRA2BGR)  # JPEG has no alpha
        params = [cv2.IMWRITE_JPEG_QUALITY, job.quality] if job.format == "jpeg" else [cv2.IMWRITE_WEBP_QUALITY, job.quality]
        ok, buf = cv2.imencode(".jpg" if job.format == "jpeg" else ".webp", img, params)
        if not ok:
            raise RuntimeError(f"Could not encode {job.format.upper()}")
        job.timings["encode"] = time.perf_counter() - t0
        return img, buf.tobytes()
    t0 = time.perf_counter()
    try:
        # Multi-core (services/png_encode.py): cv2.imencode deflates on one core, 6 s at 8K.
        png = png_encode.encode_png(img, bgr=True, level=PNG_COMPRESSION, cancel=job.cancel)
    except png_encode.Cancelled:
        raise pyramid_service.Cancelled() from None
    job.timings["png"] = time.perf_counter() - t0
    return img, png


_EXT = {"png": "png", "jpeg": "jpg", "webp": "webp"}
_MIME = {"png": "image/png", "jpeg": "image/jpeg", "webp": "image/webp"}


def draw_attribution(img: np.ndarray, text: str) -> None:
    """A credit line bottom-right, in place (BGR / BGRA uint8): a dark translucent band with
    light text, sized to the image. Only the strip is touched, so a 16K canvas costs nothing."""
    from PIL import Image, ImageDraw, ImageFont

    h, w = img.shape[:2]
    size = max(11, round(min(w, h) * 0.011))
    try:
        font = ImageFont.load_default(size=size)
    except TypeError:  # Pillow < 10.1
        font = ImageFont.load_default()
    pad = max(4, size // 2)
    probe = ImageDraw.Draw(Image.new("L", (1, 1)))
    x0, y0, x1, y1 = probe.textbbox((0, 0), text, font=font)
    tw, th = min(w - 2 * pad, x1 - x0), y1 - y0
    bw, bh = max(1, min(w, tw + 2 * pad)), max(1, min(h, th + 2 * pad))
    left, top = w - bw, h - bh
    strip = img[top:h, left:w]
    channels = strip.shape[2] if strip.ndim == 3 else 1
    rgb = strip[..., 2::-1] if channels >= 3 else strip
    band = Image.fromarray(np.ascontiguousarray(rgb)).convert("RGBA")
    band = Image.alpha_composite(band, Image.new("RGBA", band.size, (20, 16, 12, 150)))
    ImageDraw.Draw(band).text((pad - x0, pad - y0), text, font=font, fill=(245, 238, 222, 255))
    out = np.asarray(band.convert("RGB"))
    if channels >= 3:
        strip[..., :3] = out[..., ::-1]
        if channels == 4:
            strip[..., 3] = 255
    else:
        strip[...] = np.asarray(band.convert("L"))


def _store_png(png: bytes, fmt: str = "png") -> tuple[str, str]:
    sha = hashlib.sha256(png).hexdigest()
    ext = _EXT.get(fmt, "png")
    rel = f"uploads/map_export/{sha}.{ext}"
    full = os.path.join(os.path.abspath(settings.assets_dir), "uploads", "map_export", f"{sha}.{ext}")
    if not os.path.isfile(full):
        os.makedirs(os.path.dirname(full), exist_ok=True)
        tmp = f"{full}.{uuid.uuid4().hex}.tmp"
        with open(tmp, "wb") as fh:
            fh.write(png)
        os.replace(tmp, full)
    return sha, rel


def _build_pyramid(job: ExportJob, img: np.ndarray, asset_id: uuid.UUID) -> int:
    def progress(done: int, total: int) -> None:
        job.progress = _PNG_SHARE + (1 - _PNG_SHARE) * done / total

    t0 = time.perf_counter()
    levels = pyramid_service.build_pyramid_files(
        img,
        pyramid_service._abs(pyramid_service.pyramid_rel_dir(asset_id)),
        cancel=job.cancel,
        progress=progress,
        reuse=True,  # the asset is content-addressed: same id = same pixels (E2E-PARALLEL)
    )
    job.timings["pyramid"] = time.perf_counter() - t0
    return levels


async def _run(job: ExportJob) -> None:
    from sqlalchemy import select
    from sqlalchemy.exc import IntegrityError

    from app.core.database import AsyncSessionLocal
    from app.models import Asset
    from app.models.map_projects import MapProject

    started = time.perf_counter()
    try:
        img, png = await asyncio.to_thread(_encode_png, job)
        sha, rel = await asyncio.to_thread(_store_png, png, job.format)
        job.progress = _PNG_SHARE
        _check_cancel(job)

        height, width = img.shape[:2]
        async with AsyncSessionLocal() as db:
            project = await db.get(MapProject, job.project_id)
            if project is None:
                raise RuntimeError("The project was deleted during the export")
            asset = (await db.execute(select(Asset).where(Asset.sha256 == sha))).scalar_one_or_none()
            if asset is None:
                asset = Asset(
                    filename=f"{project.slug or 'map'}.{_EXT.get(job.format, 'png')}",
                    storage_path=rel,
                    asset_type="map_export",
                    mime_type=_MIME.get(job.format, "image/png"),
                    width=width,
                    height=height,
                    file_size=len(png),
                    sha256=sha,
                    source="map_export",
                    raw_data={"project_id": str(job.project_id), **({"purpose": "file"} if job.variant == "file" else {})},
                )
                db.add(asset)
                try:
                    await db.commit()
                except IntegrityError:
                    # Another job stored the same picture between our select and insert
                    # (sha256 is unique): use its row.
                    await db.rollback()
                    asset = (await db.execute(select(Asset).where(Asset.sha256 == sha))).scalar_one()
            asset_id = asset.id
        del png

        if job.variant == "file" and not job.wants_pyramid:
            # Phase 7 VTT export (routers/vtt.py): the PNG is an intermediate - no pyramid, no
            # project column (a floor render must not become the project's render), no broadcast.
            del img
            job.timings["total"] = time.perf_counter() - started
            job.result = {"asset_id": str(asset_id), "variant": "file", "width": width, "height": height, "pyramid_levels": 0,
                          "timings_ms": {k: round(v * 1000) for k, v in job.timings.items()}}
            job.status, job.progress, job.message = "done", 1.0, None
            return

        job.status = "pyramid"
        levels = await asyncio.to_thread(_build_pyramid, job, img, asset_id)
        del img
        _check_cancel(job)

        async with AsyncSessionLocal() as db:
            await pyramid_service.save_pyramid_row(
                db, asset_id, levels, pyramid_service.DEFAULT_TILE_SIZE, width, height
            )
            project = await db.get(MapProject, job.project_id)
            if project is not None and job.variant != "file":
                # Deliberately NOT a revision bump and not an updated_at touch: the render is
                # not the document, and a bump would 409 the editor's next autosave.
                if job.variant in ("gm", "both"):
                    project.rendered_asset_id = asset_id
                if job.variant in ("player", "both"):
                    project.player_asset_id = asset_id
                if job.revision is not None:
                    from app.services import map_publish

                    stored = await map_publish.lock_asset(db, asset_id)
                    if stored is not None:
                        if job.variant in ("gm", "both"):
                            map_publish.write_state(stored, job.project_id, "gm", job.revision, job.render_key)
                        if job.variant in ("player", "both"):
                            key = job.player_render_key if job.variant == "both" else job.render_key
                            map_publish.write_state(stored, job.project_id, "player", job.revision, key)
            await db.commit()
        # Phase 7 send / save to library (routers/battlemap_send.py): `floor` = one battlemap
        # floor's render - a pyramid for the play map, but no project column and no publish.
        if project is not None and job.variant not in ("floor", "file"):
            from app.services import map_publish

            # Ids + revision only (the room is player-safe); viewers refetch their own view.
            await map_publish.broadcast_published(job.project_id, job.revision, job.variant)

        job.timings["total"] = time.perf_counter() - started
        job.result = {
            "asset_id": str(asset_id),
            "variant": job.variant,
            "width": width,
            "height": height,
            "pyramid_levels": levels,
            # Where the backend's time went, in ms (the perf harness reports it).
            "timings_ms": {k: round(v * 1000) for k, v in job.timings.items()},
        }
        job.status, job.progress, job.message = "done", 1.0, None
        log.info("export job %s done: %s", job.id, {k: round(v, 3) for k, v in job.timings.items()})
    except pyramid_service.Cancelled:
        job.status, job.message = "cancelled", "cancelled"
    except Exception as exc:  # noqa: BLE001 - reported through the job, never raised into the loop
        log.exception("export job %s failed", job.id)
        if job.status != "cancelled":
            job.status, job.message = "failed", str(exc) or exc.__class__.__name__
    finally:
        job.finished_at = time.monotonic()
        with job.lock:
            _release(job)
