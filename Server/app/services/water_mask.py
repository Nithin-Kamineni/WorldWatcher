"""Where the open sea is on an atlas project, for the Atlas page's "living atlas" shimmer
(Plan 12 S9, F18). Built from the LAND layer's tiles on disk, the same way
services/unexplored_mask.py builds the blackout from its own.

The land layer is kind 'land' (fixed id 'land', client `document/createDocument.ts`), an R8 mask
at the document's raster scale (`raster.scale`, 1:2 by default - `paint/colourLayer.ts`
`rasterStoreFormat`), 255 = land, in 512x512 raw-deflated tiles keyed `ty * 65536 + tx`. Empty
tiles are never stored, so a tile the document does not name is open sea. A tile it names but the
disk can't give back reads as fully LAND (`unexplored_mask._read_tile` fills 255): the shimmer
then simply stays off there, which can never draw a coast that isn't one.

- Freshwater (lakes, rivers) is a separate layer and is NOT sea: it never enters this mask.
- `water_png(project_id, doc, unexplored=None)`: 1:16 of the canvas, grayscale, 255 = open sea,
  0 = land (box-averaged, so coasts are soft). Given the Unexplored mask (player reads), every PNG
  px that covers ANY hidden mask px is 0 - the shimmer must never outline a hidden coast.
- No land layer -> a 1x1 black PNG (the endpoint's answer; the view sends no URL then).
"""
from __future__ import annotations

import math
import threading
import uuid
from collections import OrderedDict
from typing import Any, Optional

import numpy as np

from app.services import unexplored_mask
from app.services.unexplored_mask import TILE_SIZE, UNEXPLORED_THRESHOLD, UnexploredMask

LAND_LAYER_ID = "land"
#: Image px per PNG px (the same 1:16 as the Unexplored PNG).
PNG_DIVISOR = 16


def land_layer(doc: dict[str, Any]) -> Optional[dict[str, Any]]:
    for g in doc.get("groups") or []:
        for layer in (g or {}).get("layers") or []:
            if isinstance(layer, dict) and layer.get("kind") == "land":
                return layer
    return None


def _scale(doc: dict[str, Any]) -> float:
    s = (doc.get("raster") or {}).get("scale")
    return float(s) if isinstance(s, (int, float)) and not isinstance(s, bool) and 0 < s <= 1 else 0.5


def _box(data: np.ndarray, factor: int, out_h: int, out_w: int, how: str) -> np.ndarray:
    """`data` reduced by `factor` (mean or max per block) to exactly (out_h, out_w), zero-padded."""
    padded = np.zeros((out_h * factor, out_w * factor), dtype=np.uint16)
    h, w = min(data.shape[0], padded.shape[0]), min(data.shape[1], padded.shape[1])
    padded[:h, :w] = data[:h, :w]
    blocks = padded.reshape(out_h, factor, out_w, factor)
    if how == "max":
        return blocks.max(axis=(1, 3))
    return blocks.sum(axis=(1, 3)) / float(factor * factor)


def load_land(project_id: uuid.UUID, doc: dict[str, Any]) -> Optional[np.ndarray]:
    """The whole land mask (uint8, mask px), or None without a land layer. Blocking file IO."""
    layer = land_layer(doc)
    if layer is None:
        return None
    width, height = unexplored_mask._canvas(doc)
    scale = _scale(doc)
    mw, mh = max(1, math.ceil(width * scale)), max(1, math.ceil(height * scale))
    data = np.zeros((mh, mw), dtype=np.uint8)
    for k, h in unexplored_mask._tiles(doc, str(layer.get("id") or LAND_LAYER_ID)):
        tx, ty = k % 65536, k // 65536
        x0, y0 = tx * TILE_SIZE, ty * TILE_SIZE
        if x0 >= mw or y0 >= mh:
            continue
        tile = unexplored_mask._read_tile(project_id, h)  # missing -> 255 = land (no shimmer)
        w, hh = min(TILE_SIZE, mw - x0), min(TILE_SIZE, mh - y0)
        data[y0:y0 + hh, x0:x0 + w] = tile[:hh, :w]
    return data


def water_image(project_id: uuid.UUID, doc: dict[str, Any], unexplored: Optional[UnexploredMask] = None) -> Optional[np.ndarray]:
    """The 1:16 water image (uint8, 255 = sea), or None without a land layer."""
    land = load_land(project_id, doc)
    if land is None:
        return None
    width, height = unexplored_mask._canvas(doc)
    out_w, out_h = max(1, math.ceil(width / PNG_DIVISOR)), max(1, math.ceil(height / PNG_DIVISOR))
    factor = max(1, round(PNG_DIVISOR * _scale(doc)))
    land_avg = _box(land, factor, out_h, out_w, "mean")
    water = (255.0 - land_avg + 0.5).clip(0, 255).astype(np.uint8)
    if unexplored is not None:
        ufac = max(1, round(PNG_DIVISOR * unexplored.scale))
        hidden = _box(unexplored.data, ufac, out_h, out_w, "max") >= UNEXPLORED_THRESHOLD
        water[hidden] = 0
    return water


_CACHE: "OrderedDict[tuple, bytes]" = OrderedDict()
_CACHE_MAX = 16
_LOCK = threading.Lock()


def water_png(project_id: uuid.UUID, doc: dict[str, Any], unexplored: Optional[UnexploredMask] = None) -> bytes:
    """`water_image` as a grayscale PNG; a 1x1 black PNG without a land layer. Cached per land
    tile set (+ the blackout's identity on player reads)."""
    import cv2  # lazily, like unexplored_mask / thumbs

    layer = land_layer(doc)
    tiles = tuple(unexplored_mask._tiles(doc, str(layer.get("id") or LAND_LAYER_ID))) if layer else ()
    hidden_tiles = None
    if unexplored is not None:
        ul = unexplored_mask.unexplored_layer(doc)
        hidden_tiles = tuple(unexplored_mask._tiles(doc, str((ul or {}).get("id") or unexplored_mask.UNEXPLORED_LAYER_ID)))
    key = (str(project_id), unexplored_mask._canvas(doc), _scale(doc), layer is not None, tiles, hidden_tiles)
    with _LOCK:
        hit = _CACHE.get(key)
        if hit is not None:
            _CACHE.move_to_end(key)
            return hit
    img = water_image(project_id, doc, unexplored)
    if img is None:
        img = np.zeros((1, 1), dtype=np.uint8)
    ok, buf = cv2.imencode(".png", img)
    if not ok:
        raise RuntimeError("PNG encode failed")
    png = buf.tobytes()
    with _LOCK:
        _CACHE[key] = png
        while len(_CACHE) > _CACHE_MAX:
            _CACHE.popitem(last=False)
    return png


def clear_cache() -> None:
    with _LOCK:
        _CACHE.clear()
