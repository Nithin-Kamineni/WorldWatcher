"""The Unexplored ("terra incognita") mask of an atlas project, read from its tiles on disk
(Plan/10 GLB2). Client side: `Client/src/editor/core/document/unexplored.ts`.

The layer is kind 'unexplored' (fixed id 'unexplored'), an R8 mask stored like every editor
raster: 512x512 tiles, raw-deflated, content-addressed under `_editor_tiles/<project>/<hash>`
(services/tile_store.py), keyed `ty * 65536 + tx`. Its scale is HALF the document's raster scale
(1:4 at the default 1:2: `UNEXPLORED_SCALE_FACTOR`). 255 = unexplored, >= 128 counts as hidden.

- `load_mask(project_id, doc)` assembles the whole mask (NumPy, 2048x1024 for an 8K map), cached
  per tile-hash set. A tile the document names but the disk doesn't have reads as fully HIDDEN:
  the player rules fail closed.
- `sampler(mask)` is the `is_unexplored(x, y)` the player filter takes
  (services/atlas_visibility.py `player_document`).
- `mask_png(mask)` is the viewer's 1:16 PNG (`GET /atlas/projects/{id}/unexplored.png`): only the
  shape, so it is player-safe.
- `has_hidden(doc)`: any hidden pixel (= any stored tile) forces the GM / player publish split.
"""
from __future__ import annotations

import math
import threading
import uuid
import zlib
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any, Callable, Optional

import numpy as np

from app.services import tile_store

UNEXPLORED_LAYER_ID = "unexplored"
UNEXPLORED_SCALE_FACTOR = 0.5
UNEXPLORED_THRESHOLD = 128
TILE_SIZE = 512
#: Viewer PNG: mask px per PNG px (1:4 mask -> 1:16 PNG).
PNG_FACTOR = 4


@dataclass(frozen=True)
class UnexploredMask:
    data: np.ndarray  # uint8, (mask_h, mask_w)
    scale: float  # mask px per image px
    width: int  # canvas, image px
    height: int


def unexplored_layer(doc: dict[str, Any]) -> Optional[dict[str, Any]]:
    for g in doc.get("groups") or []:
        for layer in (g or {}).get("layers") or []:
            if isinstance(layer, dict) and layer.get("kind") == "unexplored":
                return layer
    return None


def _tiles(doc: dict[str, Any], layer_id: str) -> list[tuple[int, str]]:
    raster = doc.get("raster") or {}
    out = []
    for t in raster.get("tiles") or []:
        if isinstance(t, dict) and t.get("layer") == layer_id and isinstance(t.get("key"), int) and isinstance(t.get("hash"), str):
            out.append((t["key"], t["hash"]))
    return sorted(out)


def has_hidden(doc: dict[str, Any]) -> bool:
    """Does the saved document hide anything? Empty tiles are never stored, so a tile = a hidden px."""
    layer = unexplored_layer(doc)
    return bool(layer and _tiles(doc, str(layer.get("id") or UNEXPLORED_LAYER_ID)))


def _canvas(doc: dict[str, Any]) -> tuple[int, int]:
    c = doc.get("canvas") or {}
    w = c.get("width") if isinstance(c.get("width"), (int, float)) else 1
    h = c.get("height") if isinstance(c.get("height"), (int, float)) else 1
    return max(1, int(w)), max(1, int(h))


def _scale(doc: dict[str, Any]) -> float:
    raster = doc.get("raster") or {}
    s = raster.get("scale")
    base = float(s) if isinstance(s, (int, float)) and 0 < s <= 1 else 0.5
    return base * UNEXPLORED_SCALE_FACTOR


_CACHE: "OrderedDict[tuple, UnexploredMask]" = OrderedDict()
_CACHE_MAX = 8
_LOCK = threading.Lock()


def _read_tile(project_id: uuid.UUID, tile_hash: str) -> np.ndarray:
    try:
        raw = zlib.decompress(tile_store.read_tile_file(tile_store.relative_tile_path(project_id, tile_hash)), -15)
    except (OSError, ValueError, zlib.error):
        raw = b""
    if len(raw) != TILE_SIZE * TILE_SIZE:
        # Missing or malformed: fail closed (fully hidden), never leak what it covered.
        return np.full((TILE_SIZE, TILE_SIZE), 255, dtype=np.uint8)
    return np.frombuffer(raw, dtype=np.uint8).reshape(TILE_SIZE, TILE_SIZE)


def load_mask(project_id: uuid.UUID, doc: dict[str, Any]) -> Optional[UnexploredMask]:
    """The whole mask, or None when the document has no Unexplored layer. Blocking file IO: call
    it through `run_in_threadpool` from async code."""
    layer = unexplored_layer(doc)
    if layer is None:
        return None
    width, height = _canvas(doc)
    scale = _scale(doc)
    tiles = _tiles(doc, str(layer.get("id") or UNEXPLORED_LAYER_ID))
    key = (str(project_id), width, height, scale, tuple(h for _, h in tiles), tuple(k for k, _ in tiles))
    with _LOCK:
        hit = _CACHE.get(key)
        if hit is not None:
            _CACHE.move_to_end(key)
            return hit
    mw, mh = max(1, math.ceil(width * scale)), max(1, math.ceil(height * scale))
    data = np.zeros((mh, mw), dtype=np.uint8)
    for k, h in tiles:
        tx, ty = k % 65536, k // 65536
        x0, y0 = tx * TILE_SIZE, ty * TILE_SIZE
        if x0 >= mw or y0 >= mh:
            continue
        tile = _read_tile(project_id, h)
        w, hh = min(TILE_SIZE, mw - x0), min(TILE_SIZE, mh - y0)
        data[y0:y0 + hh, x0:x0 + w] = tile[:hh, :w]
    mask = UnexploredMask(data=data, scale=scale, width=width, height=height)
    with _LOCK:
        _CACHE[key] = mask
        while len(_CACHE) > _CACHE_MAX:
            _CACHE.popitem(last=False)
    return mask


def sampler(mask: Optional[UnexploredMask]) -> Optional[Callable[[float, float], bool]]:
    """(x, y) image px -> unexplored? (== the client's `store.sample(x, y) >= 128`)."""
    if mask is None:
        return None
    data, s = mask.data, mask.scale
    mh, mw = data.shape

    def is_unexplored(x: float, y: float) -> bool:
        mx, my = math.floor(x * s), math.floor(y * s)
        if mx < 0 or my < 0 or mx >= mw or my >= mh:
            return False
        return int(data[my, mx]) >= UNEXPLORED_THRESHOLD

    return is_unexplored


def mask_png(mask: Optional[UnexploredMask], factor: int = PNG_FACTOR) -> bytes:
    """The mask box-averaged down by `factor` (1:16 of the image) as a grayscale PNG (255 =
    unexplored). An absent layer is a 1x1 black PNG (nothing hidden)."""
    import cv2  # the server's OpenCV (thumbs, wall detection); imported lazily like those

    if mask is None:
        img = np.zeros((1, 1), dtype=np.uint8)
    else:
        d = mask.data
        mh, mw = d.shape
        oh, ow = max(1, math.ceil(mh / factor)), max(1, math.ceil(mw / factor))
        padded = np.zeros((oh * factor, ow * factor), dtype=np.uint16)
        padded[:mh, :mw] = d
        img = (padded.reshape(oh, factor, ow, factor).sum(axis=(1, 3)) / (factor * factor) + 0.5).astype(np.uint8)
    ok, buf = cv2.imencode(".png", img)
    if not ok:
        raise RuntimeError("PNG encode failed")
    return buf.tobytes()


def clear_cache() -> None:
    with _LOCK:
        _CACHE.clear()
