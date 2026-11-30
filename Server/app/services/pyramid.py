"""512² WebP mip pyramids for big map images (Plan/04 §4.4 and §5, phase1-api-contract).

The play map streams an 8K/16K background as tiles instead of decoding one huge bitmap.
Level 0 is full resolution, level L is downscaled by 2^L (each side `ceil(side / 2^L)`),
and the last level is the first one that fits in a single tile. Tiles are `tile_size`²
WebP (edge tiles smaller) at `<assets_dir>/_pyramids/<asset_id>/<level>/<x>_<y>.webp`,
indexed by an `asset_tile_pyramids` row.

Encoding fans out over a thread pool: cv2.imencode releases the GIL, so tiles encode in
parallel on every core. A pyramid is written into a temp directory and swapped in at the
end, so a reader never sees half of one and a rebuild replaces the old one atomically.

Assets are content-addressed (sha256), so two exports of the same picture - a re-publish of an
unchanged map, or two e2e tests rendering the same seeded fixture at once - share one asset id
and therefore one pyramid folder. Builds of one folder are serialised (`_build_lock`), and a
folder that already holds a complete pyramid of the same image (`pyramid.json`, written last
inside the temp folder) is reused when the caller allows it (export jobs do). The swap moves the
old folder aside before moving the new one in, retrying while a reader holds a tile open (E2E-PARALLEL:
the old rmtree-then-rename left a half-deleted folder in the way and failed with WinError 5).

`build_pyramid_files` is the DB-free core (export jobs call it with the stitched image they
already hold); `build_pyramid(asset_id)` loads any existing image asset - e.g. a campaign
floor background - and records the row (the Phase P backfill).
"""
from __future__ import annotations

import math
import os
import shutil
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Callable, Optional

import numpy as np

from app.core.config import settings

PYRAMIDS_DIRNAME = "_pyramids"
DEFAULT_TILE_SIZE = 512
WEBP_QUALITY = 90
MANIFEST_NAME = "pyramid.json"

_locks_guard = threading.Lock()
_locks: dict[str, threading.Lock] = {}


def _build_lock(out_dir: str) -> threading.Lock:
    """One lock per pyramid folder, so two builds of the same asset run one after the other."""
    key = os.path.normcase(os.path.abspath(out_dir))
    with _locks_guard:
        lock = _locks.get(key)
        if lock is None:
            lock = _locks[key] = threading.Lock()
        return lock


def complete_levels(out_dir: str, width: int, height: int, tile_size: int, quality: int) -> Optional[int]:
    """The level count of a finished pyramid of a `width` x `height` image already in `out_dir`
    at these settings, else None (missing, from before manifests, or built differently)."""
    import json

    try:
        with open(os.path.join(out_dir, MANIFEST_NAME), "r", encoding="utf-8") as fh:
            m = json.load(fh)
    except (OSError, ValueError):
        return None
    want = {"width": width, "height": height, "tile_size": tile_size, "quality": quality}
    if any(m.get(k) != v for k, v in want.items()):
        return None
    levels = m.get("levels")
    if levels != level_count(width, height, tile_size) or not os.path.isdir(os.path.join(out_dir, str(levels - 1))):
        return None
    return levels


class Cancelled(Exception):
    pass


def pyramid_rel_dir(asset_id: uuid.UUID) -> str:
    return f"{PYRAMIDS_DIRNAME}/{asset_id}"


def _abs(relative: str) -> str:
    root = os.path.abspath(settings.assets_dir)
    full = os.path.abspath(os.path.join(root, relative))
    if os.path.commonpath([root, full]) != root:
        raise ValueError("path escapes the assets root")
    return full


def tile_path(asset_id: uuid.UUID, level: int, x: int, y: int) -> str:
    return _abs(f"{pyramid_rel_dir(asset_id)}/{level}/{x}_{y}.webp")


def level_count(width: int, height: int, tile_size: int = DEFAULT_TILE_SIZE) -> int:
    """Levels down to (and including) the first that fits in one tile.

    >>> level_count(512, 512), level_count(513, 10), level_count(8192, 8192), level_count(700, 500, 256)
    (1, 2, 5, 3)
    """
    levels = 1
    w, h = width, height
    while max(w, h) > tile_size:
        w, h = math.ceil(w / 2), math.ceil(h / 2)
        levels += 1
    return levels


def level_size(width: int, height: int, level: int) -> tuple[int, int]:
    f = 2**level
    return max(1, math.ceil(width / f)), max(1, math.ceil(height / f))


def total_tiles(width: int, height: int, tile_size: int = DEFAULT_TILE_SIZE) -> int:
    n = 0
    for lvl in range(level_count(width, height, tile_size)):
        w, h = level_size(width, height, lvl)
        n += math.ceil(w / tile_size) * math.ceil(h / tile_size)
    return n


def _encode_webp(tile: np.ndarray, quality: int) -> bytes:
    import cv2

    ok, buf = cv2.imencode(".webp", np.ascontiguousarray(tile), [cv2.IMWRITE_WEBP_QUALITY, quality])
    if not ok:
        raise RuntimeError("WebP encode failed")
    return buf.tobytes()


def _replace_with_retry(src: str, dst: str, attempts: int = 9) -> None:
    """os.replace, retried briefly: on Windows a just-written directory is often held for a
    moment by antivirus or the search indexer, and the rename fails with WinError 5 (7 of 1,189
    floors in the first backlog run). The files are complete; only the rename has to wait."""
    import time

    for i in range(attempts):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if i == attempts - 1:
                raise
            time.sleep(0.05 * (2 ** i))


def _swap_in(tmp_dir: str, out_dir: str) -> None:
    """Move the finished `tmp_dir` to `out_dir`. An existing folder is first renamed aside (a
    rename, unlike a delete, either happens whole or not at all), retried while a reader has a
    tile open, then deleted best-effort; leftovers from earlier swaps go with it."""
    import glob

    aside = None
    if os.path.isdir(out_dir):
        aside = f"{out_dir}.old-{uuid.uuid4().hex[:8]}"
        _replace_with_retry(out_dir, aside)
    try:
        _replace_with_retry(tmp_dir, out_dir)
    except BaseException:
        if aside is not None and not os.path.exists(out_dir):
            try:
                os.replace(aside, out_dir)  # put the old pyramid back rather than leave none
            except OSError:
                pass
        raise
    for stale in glob.glob(f"{glob.escape(out_dir)}.old-*"):
        shutil.rmtree(stale, ignore_errors=True)


def build_pyramid_files(
    img: np.ndarray,
    out_dir: str,
    *,
    tile_size: int = DEFAULT_TILE_SIZE,
    quality: int = WEBP_QUALITY,
    cancel: Optional[threading.Event] = None,
    progress: Optional[Callable[[int, int], None]] = None,
    workers: Optional[int] = None,
    reuse: bool = False,
) -> int:
    """Write the pyramid of `img` (H x W x 3 BGR or H x W x 4 BGRA, uint8) into `out_dir`
    (absolute; replaced if it exists). Returns the level count. Raises `Cancelled` if
    `cancel` gets set, leaving nothing behind. With `reuse`, a complete pyramid of an image of
    the same size and settings already in `out_dir` is kept as is - only for a content-addressed
    folder, where the same folder means the same pixels."""
    with _build_lock(out_dir):
        if reuse:
            h, w = img.shape[:2]
            levels = complete_levels(out_dir, w, h, tile_size, quality)
            if levels is not None:
                if progress is not None:
                    total = total_tiles(w, h, tile_size)
                    progress(total, total)
                return levels
        return _build_pyramid_files(img, out_dir, tile_size=tile_size, quality=quality, cancel=cancel, progress=progress, workers=workers)


def _build_pyramid_files(
    img: np.ndarray,
    out_dir: str,
    *,
    tile_size: int,
    quality: int,
    cancel: Optional[threading.Event],
    progress: Optional[Callable[[int, int], None]],
    workers: Optional[int],
) -> int:
    import json

    import cv2

    height, width = img.shape[:2]
    levels = level_count(width, height, tile_size)
    total = total_tiles(width, height, tile_size)
    tmp_dir = f"{out_dir}.tmp-{uuid.uuid4().hex[:8]}"
    os.makedirs(tmp_dir, exist_ok=True)

    done = 0
    lock = threading.Lock()

    def encode_one(level_img: np.ndarray, lvl: int, tx: int, ty: int) -> None:
        nonlocal done
        if cancel is not None and cancel.is_set():
            return
        y0, x0 = ty * tile_size, tx * tile_size
        data = _encode_webp(level_img[y0 : y0 + tile_size, x0 : x0 + tile_size], quality)
        with open(os.path.join(tmp_dir, str(lvl), f"{tx}_{ty}.webp"), "wb") as fh:
            fh.write(data)
        with lock:
            done += 1
            if progress is not None:
                progress(done, total)

    try:
        with ThreadPoolExecutor(max_workers=workers or min(16, (os.cpu_count() or 4))) as pool:
            futures = []
            current = img
            for lvl in range(levels):
                if lvl > 0:
                    w, h = level_size(width, height, lvl)
                    # Halve the previous level (not level 0): each step is a cheap 2x box filter.
                    current = cv2.resize(current, (w, h), interpolation=cv2.INTER_AREA)
                os.makedirs(os.path.join(tmp_dir, str(lvl)), exist_ok=True)
                lh, lw = current.shape[:2]
                for ty in range(math.ceil(lh / tile_size)):
                    for tx in range(math.ceil(lw / tile_size)):
                        futures.append(pool.submit(encode_one, current, lvl, tx, ty))
                if cancel is not None and cancel.is_set():
                    break
            for f in futures:
                f.result()
        if cancel is not None and cancel.is_set():
            raise Cancelled()
        # Written last: its presence says every tile above is complete (complete_levels).
        with open(os.path.join(tmp_dir, MANIFEST_NAME), "w", encoding="utf-8") as fh:
            json.dump({"width": width, "height": height, "tile_size": tile_size, "quality": quality, "levels": levels}, fh)
        _swap_in(tmp_dir, out_dir)
    except BaseException:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    return levels


def decode_image_file(path: str) -> np.ndarray:
    import cv2

    data = np.fromfile(path, dtype=np.uint8)  # copes with non-ASCII Windows paths
    img = cv2.imdecode(data, cv2.IMREAD_UNCHANGED)
    if img is None:
        raise ValueError("unreadable image")
    if img.ndim == 2:
        img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    if img.dtype != np.uint8:
        img = cv2.convertScaleAbs(img, alpha=255.0 / 65535.0)
    return img


async def save_pyramid_row(db, asset_id: uuid.UUID, levels: int, tile_size: int, width: int, height: int) -> None:
    """Upsert the asset's pyramid row (the caller commits)."""
    from sqlalchemy.dialects.postgresql import insert

    from app.models.map_projects import AssetTilePyramid

    values = dict(
        asset_id=asset_id, levels=levels, tile_size=tile_size, width=width, height=height,
        dir=pyramid_rel_dir(asset_id),
    )
    stmt = insert(AssetTilePyramid).values(**values)
    stmt = stmt.on_conflict_do_update(
        index_elements=[AssetTilePyramid.asset_id],
        set_={k: stmt.excluded[k] for k in ("levels", "tile_size", "width", "height", "dir")},
    )
    await db.execute(stmt)


async def build_pyramid(asset_id: uuid.UUID, db=None, tile_size: int = DEFAULT_TILE_SIZE) -> dict:
    """Build (or rebuild) the pyramid of an existing image asset and record it. Opens its
    own session when `db` is None. Returns `{levels, tile_size, width, height}`."""
    from starlette.concurrency import run_in_threadpool

    from app.core.database import AsyncSessionLocal
    from app.models import Asset

    async def _run(session) -> dict:
        asset = await session.get(Asset, asset_id)
        if asset is None:
            raise LookupError(f"Asset '{asset_id}' not found")
        src = _abs(asset.storage_path)

        def work() -> tuple[int, int, int]:
            img = decode_image_file(src)
            h, w = img.shape[:2]
            return build_pyramid_files(img, _abs(pyramid_rel_dir(asset_id)), tile_size=tile_size), w, h

        levels, w, h = await run_in_threadpool(work)
        await save_pyramid_row(session, asset_id, levels, tile_size, w, h)
        await session.commit()
        return {"levels": levels, "tile_size": tile_size, "width": w, "height": h}

    if db is not None:
        return await _run(db)
    async with AsyncSessionLocal() as session:
        return await _run(session)
