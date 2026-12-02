"""The travel planner's terrain grid of an atlas project (Plan 12 S10 "At the table").

`GET /atlas/projects/{id}/terrain` (GM only - no player variant). Client contract:
`Client/src/types/tableTop.ts` (`TerrainGrid`, `TERRAIN_CLASSES` - the byte order below is the
wire format, append only).

Built from the document's raster tiles on disk the same way services/water_mask.py and
services/unexplored_mask.py read theirs: 512x512 R8 tiles, raw-deflated, content-addressed,
keyed `ty * 65536 + tx`, at the document's raster scale (`raster.scale`, 1:2 default). Land,
freshwater, elevation and the biome paint's per-material weight stores are all R8 at THAT scale
(client `paint/colourLayer.ts` `rasterStoreFormat`: only RGBA colour layers and the Unexplored
mask differ). Empty tiles are never stored, so an unnamed tile is all zeros.

The grid is `cell_px` image px per cell, `cell_px = max(1, ceil(canvas_w / 512))`, so it is at
most 512 cells wide. Per cell (box-averaged with cv2 INTER_AREA):

- land mean < 128 -> 'sea' (no land layer -> every cell starts as 'land'). A tile the document
  names but the disk can't give back reads as land, like water_mask.
- freshwater mean >= 128 (and not sea) -> 'fresh'.
- else the biome paint (`params.worldgenBiomes` texturePaint layer; slot 0 = the layer id, slot i
  = `<layer>~m<i>`, client `document/rasterIds.ts`): the material with the largest weight, mapped
  by `MATERIAL_CLASS`; forest-floor within 20 degrees of the equator (when the latitude is known)
  is 'jungle'. No biome layer / no weight -> 'land'.
- elevation (`kind 'elevation'`, byte 255 = `doc.worldgen.elevationPeakM`, else 3000 m like
  applyPeople's NOMINAL_PEAK_M) turns non-sea, non-fresh, non-snow cells into 'mountains' at
  >= 2000 m and 'hills' at >= 800 m.

Roads are the generated Roads layer's paths (`params.worldgenPeople == 'roads'`) plus any path
drawn in the 'road' or 'cobble' style, never on the Sea lanes / Trade routes layers - their
control points, flat image px. Towns are the generated Settlements pins.
"""
from __future__ import annotations

import base64
import math
import threading
import uuid
import zlib
from collections import OrderedDict
from typing import Any, Callable, Optional

import numpy as np

from app.services import tile_store, unexplored_mask
from app.services.unexplored_mask import TILE_SIZE

TERRAIN_CLASSES = ("sea", "fresh", "plains", "forest", "hills", "mountains", "marsh", "desert", "jungle", "snow", "steppe", "land")
CLS = {name: i for i, name in enumerate(TERRAIN_CLASSES)}

#: Cells across at most.
MAX_CELLS = 512
#: Biome material -> terrain class ('forest-floor' may become 'jungle', see module doc).
MATERIAL_CLASS = {
    "grass": "plains",
    "dirt": "plains",
    "dry-grass": "steppe",
    "sand": "desert",
    "snow": "snow",
    "rock": "mountains",
    "forest-floor": "forest",
    "swamp": "marsh",
    "mud": "marsh",
}
JUNGLE_MAX_LAT = 20.0
NOMINAL_PEAK_M = 3000.0
MOUNTAIN_M = 2000.0
HILL_M = 800.0
#: 40,030 km: the planner's nominal globe (an equirect map without units).
EQUATOR_KM = 40030.0
KM_PER_MI = 1.609344
ROAD_STYLES = ("road", "cobble")
#: Generated path layers that are NOT roads even when drawn in a road style.
NOT_ROAD_LAYERS = ("seaLanes", "tradeRoutes")
FRESHWATER_LAYER_ID = "freshwater"
ELEVATION_LAYER_ID = "elevation"


def _layers(doc: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        layer
        for g in doc.get("groups") or []
        for layer in ((g or {}).get("layers") or [])
        if isinstance(layer, dict)
    ]


def _params(layer: dict[str, Any]) -> dict[str, Any]:
    p = layer.get("params")
    return p if isinstance(p, dict) else {}


def _first(doc: dict[str, Any], pred: Callable[[dict[str, Any]], bool]) -> Optional[dict[str, Any]]:
    for layer in _layers(doc):
        if pred(layer):
            return layer
    return None


def _num(v: Any) -> Optional[float]:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    f = float(v)
    return f if math.isfinite(f) else None


def _scale(doc: dict[str, Any]) -> float:
    s = _num((doc.get("raster") or {}).get("scale"))
    return s if s is not None and 0 < s <= 1 else 0.5


def _read_tile(project_id: uuid.UUID, tile_hash: str, missing: int) -> np.ndarray:
    try:
        raw = zlib.decompress(tile_store.read_tile_file(tile_store.relative_tile_path(project_id, tile_hash)), -15)
    except (OSError, ValueError, zlib.error):
        raw = b""
    if len(raw) != TILE_SIZE * TILE_SIZE:
        return np.full((TILE_SIZE, TILE_SIZE), missing, dtype=np.uint8)
    return np.frombuffer(raw, dtype=np.uint8).reshape(TILE_SIZE, TILE_SIZE)


def _load_store(project_id: uuid.UUID, doc: dict[str, Any], store_id: str, missing: int = 0) -> Optional[np.ndarray]:
    """One R8 store at the document's raster scale, or None when it has no tiles."""
    tiles = unexplored_mask._tiles(doc, store_id)
    if not tiles:
        return None
    width, height = unexplored_mask._canvas(doc)
    s = _scale(doc)
    mw, mh = max(1, math.ceil(width * s)), max(1, math.ceil(height * s))
    data = np.zeros((mh, mw), dtype=np.uint8)
    for k, h in tiles:
        tx, ty = k % 65536, k // 65536
        x0, y0 = tx * TILE_SIZE, ty * TILE_SIZE
        if x0 >= mw or y0 >= mh:
            continue
        tile = _read_tile(project_id, h, missing)
        w, hh = min(TILE_SIZE, mw - x0), min(TILE_SIZE, mh - y0)
        data[y0:y0 + hh, x0:x0 + w] = tile[:hh, :w]
    return data


def _to_cells(data: np.ndarray, scale: float, cell_px: int, gw: int, gh: int) -> np.ndarray:
    """Mask (scale mask px per image px) -> per-cell mean (float32, gh x gw)."""
    import cv2  # lazily, like water_mask / unexplored_mask

    span_w = max(1, math.ceil(gw * cell_px * scale))
    span_h = max(1, math.ceil(gh * cell_px * scale))
    padded = np.zeros((span_h, span_w), dtype=np.float32)
    h, w = min(data.shape[0], span_h), min(data.shape[1], span_w)
    padded[:h, :w] = data[:h, :w]
    return cv2.resize(padded, (gw, gh), interpolation=cv2.INTER_AREA)


def km_per_px(doc: dict[str, Any]) -> Optional[float]:
    canvas = doc.get("canvas") if isinstance(doc.get("canvas"), dict) else {}
    units = canvas.get("units") if isinstance(canvas.get("units"), dict) else {}
    per = _num(units.get("perPixel"))
    if per is not None and per > 0:
        if units.get("name") == "km":
            return per
        if units.get("name") == "mi":
            return per * KM_PER_MI
    width, _ = unexplored_mask._canvas(doc)
    if canvas.get("projection") == "equirect":
        return EQUATOR_KM / width
    frame = _frame(doc)
    if frame is not None:
        return frame["kmPerPx"]
    return None


def _frame(doc: dict[str, Any]) -> Optional[dict[str, float]]:
    parent = doc.get("parent") if isinstance(doc.get("parent"), dict) else {}
    f = parent.get("frame") if isinstance(parent.get("frame"), dict) else None
    if f is None:
        return None
    out = {}
    for k in ("lat0", "kmPerPx", "equatorKm", "childHeight"):
        v = _num(f.get(k))
        if v is None:
            return None
        out[k] = v
    if out["kmPerPx"] <= 0 or out["equatorKm"] <= 0:
        return None
    return out


def latitude_fn(doc: dict[str, Any]) -> Optional[Callable[[float], float]]:
    """Image y -> latitude (degrees, + north), or None when the map has no latitude."""
    canvas = doc.get("canvas") if isinstance(doc.get("canvas"), dict) else {}
    _, height = unexplored_mask._canvas(doc)
    if canvas.get("projection") == "equirect":
        return lambda y: 90.0 - (y / height) * 180.0
    f = _frame(doc)
    if f is not None:
        # geoFrame.ts frameChildToParent: a child ROW is one latitude.
        kd = f["equatorKm"] / 360.0
        return lambda y: f["lat0"] + (f["childHeight"] / 2.0 - y) * f["kmPerPx"] / kd
    settings = _world_settings(doc)
    north, south = _num(settings.get("latNorth")), _num(settings.get("latSouth"))
    if north is not None and south is not None:
        return lambda y: north + (south - north) * (y / height)
    return None


def _world_settings(doc: dict[str, Any]) -> dict[str, Any]:
    wg = doc.get("worldgen") if isinstance(doc.get("worldgen"), dict) else {}
    s = wg.get("settings")
    return s if isinstance(s, dict) else {}


def peak_m(doc: dict[str, Any]) -> float:
    wg = doc.get("worldgen") if isinstance(doc.get("worldgen"), dict) else {}
    p = _num(wg.get("elevationPeakM"))
    return p if p is not None and p > 1 else NOMINAL_PEAK_M


def roads(doc: dict[str, Any]) -> list[list[float]]:
    layers = {str(layer.get("id")): layer for layer in _layers(doc) if layer.get("kind") == "paths"}
    road_layers = {lid for lid, layer in layers.items() if _params(layer).get("worldgenPeople") == "roads"}
    not_road = {lid for lid, layer in layers.items() if _params(layer).get("worldgenPeople") in NOT_ROAD_LAYERS}
    out = []
    for p in doc.get("paths") or []:
        if not isinstance(p, dict):
            continue
        lid = str(p.get("layer"))
        if lid in not_road or not (lid in road_layers or p.get("style") in ROAD_STYLES):
            continue
        pts = p.get("points")
        if not isinstance(pts, list) or len(pts) < 4:
            continue
        nums = [_num(v) for v in pts[: len(pts) - len(pts) % 2]]
        if any(v is None for v in nums):
            continue
        out.append(nums)
    return out


def towns(doc: dict[str, Any]) -> list[dict[str, float]]:
    ids = {
        str(layer.get("id"))
        for layer in _layers(doc)
        if layer.get("kind") == "pins" and _params(layer).get("worldgenPeople") == "settlements"
    }
    out = []
    for pin in doc.get("pins") or []:
        if not isinstance(pin, dict) or str(pin.get("layer")) not in ids:
            continue
        x, y = _num(pin.get("x")), _num(pin.get("y"))
        if x is None or y is None:
            continue
        tier = pin.get("tier")
        out.append({"x": x, "y": y, "tier": int(tier) if isinstance(tier, int) and not isinstance(tier, bool) else 3})
    return out


def build_grid(project_id: uuid.UUID, doc: dict[str, Any]) -> dict[str, Any]:
    """The grid as raw arrays + metadata (classes / elevation as uint8 numpy arrays). Blocking
    file IO: call through `run_in_threadpool`."""
    width, height = unexplored_mask._canvas(doc)
    cell_px = max(1, math.ceil(width / MAX_CELLS))
    gw, gh = max(1, math.ceil(width / cell_px)), max(1, math.ceil(height / cell_px))
    s = _scale(doc)

    def cells(store_id: str, missing: int = 0) -> Optional[np.ndarray]:
        data = _load_store(project_id, doc, store_id, missing)
        return None if data is None else _to_cells(data, s, cell_px, gw, gh)

    classes = np.full((gh, gw), CLS["land"], dtype=np.uint8)

    # Biome paint first; sea / fresh / elevation override it below.
    biome = _first(doc, lambda l: l.get("kind") == "texturePaint" and _params(l).get("worldgenBiomes") is True)
    if biome is not None:
        bid = str(biome.get("id"))
        mats = _params(biome).get("materials")
        mats = mats if isinstance(mats, list) else []
        planes, slot_cls = [], []
        for i, m in enumerate(mats):
            c = cells(bid if i == 0 else f"{bid}~m{i}")
            if c is None:
                continue
            planes.append(c)
            slot_cls.append(MATERIAL_CLASS.get(m if isinstance(m, str) else "", "land"))
        if planes:
            stack = np.stack(planes)
            best = stack.argmax(axis=0)
            painted = stack.max(axis=0) > 0
            lut = np.array([CLS[c] for c in slot_cls], dtype=np.uint8)
            classes = np.where(painted, lut[best], classes).astype(np.uint8)
            lat = latitude_fn(doc)
            if lat is not None:
                ys = (np.arange(gh, dtype=np.float64) + 0.5) * cell_px
                tropical = np.abs(np.array([lat(min(float(y), float(height))) for y in ys])) < JUNGLE_MAX_LAT
                classes[(classes == CLS["forest"]) & tropical[:, None]] = CLS["jungle"]

    peak = peak_m(doc)
    elevation = np.zeros((gh, gw), dtype=np.uint8)
    elev_layer = _first(doc, lambda l: l.get("kind") == "elevation")
    if elev_layer is not None:
        e = cells(str(elev_layer.get("id") or ELEVATION_LAYER_ID))
        if e is not None:
            elevation = np.clip(e + 0.5, 0, 255).astype(np.uint8)
            metres = elevation.astype(np.float64) / 255.0 * peak
            free = classes != CLS["snow"]
            classes[free & (metres >= HILL_M)] = CLS["hills"]
            classes[free & (metres >= MOUNTAIN_M)] = CLS["mountains"]

    sea = np.zeros((gh, gw), dtype=bool)
    land_layer = _first(doc, lambda l: l.get("kind") == "land")
    if land_layer is not None:
        land = cells(str(land_layer.get("id") or "land"), missing=255)
        sea = (land < 128) if land is not None else np.ones((gh, gw), dtype=bool)
    fresh_layer = _first(doc, lambda l: l.get("kind") == "freshwater")
    if fresh_layer is not None:
        f = cells(str(fresh_layer.get("id") or FRESHWATER_LAYER_ID))
        if f is not None:
            fresh = (f >= 128) & ~sea
            classes[fresh] = CLS["fresh"]  # keeps its elevation (a mountain tarn)
    classes[sea] = CLS["sea"]
    elevation[sea] = 0

    settings = _world_settings(doc)
    temp, rain = _num(settings.get("temperature")), _num(settings.get("rainfall"))
    lat = latitude_fn(doc)
    return {
        "width": gw,
        "height": gh,
        "cell_px": cell_px,
        "classes": classes,
        "elevation": elevation,
        "peak_m": peak,
        "roads": roads(doc),
        "towns": towns(doc),
        "km_per_px": km_per_px(doc),
        "lat_top": lat(0.0) if lat else None,
        "lat_bottom": lat(float(height)) if lat else None,
        "world": {"temperature": temp, "rainfall": rain} if temp is not None and rain is not None else None,
    }


_CACHE: "OrderedDict[tuple, dict]" = OrderedDict()
_CACHE_MAX = 8
_LOCK = threading.Lock()


def terrain_grid(project_id: uuid.UUID, doc: dict[str, Any], revision: Optional[int] = None) -> dict[str, Any]:
    """The endpoint's JSON body (classes / elevation base64'd). Cached per (project, revision)
    when a revision is given. Blocking: call through `run_in_threadpool`."""
    key = (str(project_id), revision) if revision is not None else None
    if key is not None:
        with _LOCK:
            hit = _CACHE.get(key)
            if hit is not None:
                _CACHE.move_to_end(key)
                return hit
    g = build_grid(project_id, doc)
    body = {
        "project_id": str(project_id),
        **{k: v for k, v in g.items() if k not in ("classes", "elevation")},
        "classes": base64.b64encode(np.ascontiguousarray(g["classes"]).tobytes()).decode("ascii"),
        "elevation": base64.b64encode(np.ascontiguousarray(g["elevation"]).tobytes()).decode("ascii"),
    }
    if key is not None:
        with _LOCK:
            _CACHE[key] = body
            while len(_CACHE) > _CACHE_MAX:
                _CACHE.popitem(last=False)
    return body


def clear_cache() -> None:
    with _LOCK:
        _CACHE.clear()
