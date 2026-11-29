"""`.wonderdraft_map` -> a WorldWatcher map editor document + raster tiles (Phase 8, Q6).

Pure: no DB, no app settings. `convert_map(source, assets_lookup, on_missing)` returns
`(document, tiles, report)`:

* `document` - a full client `MapProjectDoc` (Client/src/editor/core/document/types.ts), shaped
  the way the client's `migrate()` keeps it (so a load is a no-op upgrade).
* `tiles` - {sha256 hex: deflated bytes}, exactly what the client stores: a tile is 512x512 raw
  bytes (R8 for land / freshwater, RGBA8 premultiplied for an rgba colour layer), RAW deflate
  level 6, named by the sha256 of the DEFLATED bytes; all-zero tiles are not stored.
* `report` - `document.raw.wonderdraft` (also returned on its own for the job API).

Format notes: Database/Maintainance/importer/wonderdraft/wonderdraft_map_format.md.

Coordinates: our canvas is the WD map size and WD positions are image px, so everything maps
1:1. Rasters are converted band by band (one 512-px tile row at a time), so peak memory is the
decompressed file plus one band, not a full-resolution float copy of each raster.
"""
from __future__ import annotations

import hashlib
import math
import os
import re
import zlib
from collections import Counter, defaultdict
from typing import Any, Callable, Iterable, Optional, Union

import numpy as np

from . import themes as T
from .gcpf import read_gcpf
from .policy import DEFAULT_ON_MISSING, ON_MISSING_POLICIES, placeholder_asset_id, resolve_missing
from .variant import Color, GodotObject, Raw, Vec2, image_of, read_store_var

TILE = 512
#: Mask px per image px of the land / freshwater rasters (document raster.scale).
RASTER_SCALE = 0.5
#: An rgba colour layer is stored at half the document scale (paint/colourLayer.ts).
COLOUR_SCALE_FACTOR = 0.5
SCHEMA_VERSION = 1
SUPPORTED_VERSION = 15
GROUP_ORDER = ["water", "terrain", "paths", "objects", "regions", "effects", "labels", "overlay"]
#: WD label / preset sizes are authored against a 1920 px wide map (document/labels.ts).
WD_REFERENCE_WIDTH = 1920
MIN_CANVAS, MAX_CANVAS = 256, 16384

#: Land coverage ramp: coverage = 0.5 + (height - water_level) * K. K is picked per map so the
#: ramp spans ~RAMP_PX mask px across the coast (the terrain shader takes the crisp edge from
#: (m - 0.5) / gradient, so a soft linear ramp is what it wants), clamped to [K_MIN, K_MAX].
RAMP_PX = 6.0
K_MIN, K_MAX = 8.0, 48.0

CATEGORIES = ["land", "freshwater", "ground", "water_tint", "symbols", "territories", "labels", "paths",
              "grid", "frame", "scale", "windroses", "boxes", "trace", "theme", "fonts"]

#: Top-level keys this converter maps (anything else goes to report.unknown).
KNOWN_KEYS = {"version", "map_width", "map_height", "water_level", "water_flip_x", "water_flip_y", "water_offset",
              "water_stain", "windroses", "theme", "layers", "paths", "territories", "symbols", "labels",
              "sharpen_labels", "mask", "ground", "water_tint", "trace", "grid", "frame", "scale", "boxes",
              "load_default_symbols", "load_default_not_symbols", "included_default_packs", "included_packs"}

FONT_FAMILIES = ["IM Fell DW Pica", "IM Fell English Italic", "Aladin", "Barlow Condensed", "Bilbo",
                 "Cinzel Decorative", "East Sea Dokdo", "Fredericka the Great", "Gentium Book Basic", "Katibeh",
                 "Lancelot", "Marko One", "Merriweather", "Metamorphous", "Uncial Antiqua"]
DEFAULT_FONT = FONT_FAMILIES[0]

BORDER_FROM_TEXTURE = {"border_solid": "solid", "border_dash": "dash", "border_dark_dot": "darkDot", "border_gradient": "gradient"}
PATH_STYLE_FROM_TEXTURE = {"path_solid": "solid", "path_blended": "blended", "path_circle": "dotted", "path_dash": "dashed",
                           "path_dash_dot": "dashDot", "path_dash_dot_dot": "dashDotDot", "path_directional": "arrows",
                           "path_double_paired": "double", "path_hash_marks": "hash", "path_solid_outlined": "outlined"}
FRAME_TEXTURES = ["celtic_dotted", "celtic_leaves", "celtic_woven_1", "celtic_woven_2", "checkered_opaque",
                  "checkered_transparent", "double_pen_opaque", "double_pen_transparent", "double_pen_vignette",
                  "entwined_corner_opaque", "entwined_corner_transparent", "hatch_opaque", "hatch_transparent",
                  "old_ink_opaque", "old_ink_transparent", "solid_line_opaque", "solid_line_tansparent"]
BOX_TEXTURES = ["checkered_opaque", "double_pen_opaque", "entwined_corner_opaque", "fancy_paper", "old_ink_opaque", "solid_line_opaque"]
NAME_KIND_BY_PRESET = {"town": "settlement", "city": "settlement", "water": "water", "region": "region", "terrain": "terrain",
                       "country": "country", "overland": "country", "interest": "building"}

ProgressFn = Callable[[str, float], None]


class WdImportError(ValueError):
    """The file can't be imported at all (not a WD map, corrupt, wrong root)."""


# ------------------------------------------------------------------------------ helpers

def deflate_raw(raw: bytes) -> bytes:
    """RAW deflate, level 6 - what the client's fflate `deflateSync(raw, {level: 6})` produces
    (byte-for-byte equality is not needed: tiles are named by the hash of what is stored)."""
    c = zlib.compressobj(6, zlib.DEFLATED, -15)
    return c.compress(raw) + c.flush()


def _clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else hi if v > hi else v


def _f(v: Any, d: float = 0.0) -> float:
    try:
        x = float(v)
    except (TypeError, ValueError):
        return d
    return x if math.isfinite(x) else d


def hex_rgb(c: Any, default: str = "#000000") -> str:
    if isinstance(c, (Color, list, tuple)) and len(c) >= 3:
        return "#" + "".join(f"{int(round(_clamp(_f(x), 0, 1) * 255)):02x}" for x in c[:3])
    return default


def hex_rgba(c: Any, default: str = "#000000ff") -> str:
    if isinstance(c, (Color, list, tuple)) and len(c) >= 4:
        return "#" + "".join(f"{int(round(_clamp(_f(x), 0, 1) * 255)):02x}" for x in c[:4])
    return default


def alpha(c: Any, d: float = 1.0) -> float:
    return _clamp(_f(c[3], d), 0, 1) if isinstance(c, (Color, list, tuple)) and len(c) >= 4 else d


def jsonable(v: Any, depth: int = 0) -> Any:
    """Variant values -> JSON (for report.unknown)."""
    if depth > 6:
        return "..."
    if isinstance(v, Vec2):
        return {"x": round(v.x, 4), "y": round(v.y, 4)}
    if isinstance(v, Color):
        return {"color": [round(x, 4) for x in v]}
    if isinstance(v, Raw):
        if v.kind == "POOL_REAL_ARRAY" and v.count <= 64:
            return [round(x, 4) for x in v.floats()]
        if v.kind == "POOL_COLOR_ARRAY" and v.count <= 16:
            return [[round(x, 4) for x in c] for c in v.colors()]
        if v.kind == "POOL_VECTOR2_ARRAY" and v.count <= 64:
            return [[round(p.x, 3), round(p.y, 3)] for p in v.vec2s()]
        return f"<{v.kind} x{v.count}>"
    if isinstance(v, GodotObject):
        return {"object": v.cls, "props": {k: jsonable(x, depth + 1) for k, x in v.props.items() if k != "script"}}
    if isinstance(v, dict):
        return {str(k): jsonable(x, depth + 1) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [jsonable(x, depth + 1) for x in v[:200]]
    if isinstance(v, float):
        return v if math.isfinite(v) else None
    return v


_V2_RE = re.compile(r"Vector2\(\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*\)")


def parse_points(v: Any) -> "list[tuple[float, float]]":
    """Territory / path points: the var2str text `"[ Vector2( 1958.63, 594.851 ), ... ]"`, a
    PoolVector2Array, or a list of Vector2."""
    if isinstance(v, str):
        return [(float(a), float(b)) for a, b in _V2_RE.findall(v)]
    if isinstance(v, Raw) and v.kind == "POOL_VECTOR2_ARRAY":
        return [(p.x, p.y) for p in v.vec2s()]
    if isinstance(v, (list, tuple)):
        return [(p.x, p.y) for p in v if isinstance(p, Vec2)]
    return []


def font_id(family: str) -> str:
    return re.sub(r"^-|-$", "", re.sub(r"[^a-z0-9]+", "-", family.lower()))


_FONT_BY_ID = {font_id(f): f for f in FONT_FAMILIES}


def match_font(name: Any) -> Optional[str]:
    """labels/fonts.ts `canonicalFamily`, but None (not the default) when nothing matches."""
    if not isinstance(name, str) or not name:
        return None
    fid = font_id(name)
    if fid in _FONT_BY_ID:
        return _FONT_BY_ID[fid]
    for k, fam in _FONT_BY_ID.items():
        if fid.startswith(k):
            return fam
    return None


FONT_STYLE_CLASSES = ("serif", "sans", "script", "blackletter", "display", "handwritten")
#: Keywords in a font NAME -> its style class, checked in this order. Used for a missing WD font
#: and for registry fonts whose index.json entry has no styleClass (the WD 15 before Phase 8).
FONT_CLASS_KEYWORDS = (
    ("blackletter", ("blackletter", "fraktur", "textura", "old english", "uncial", "schwabacher", "rotunda", "gothic")),
    ("handwritten", ("hand", "marker", "dokdo", "caveat", "kalam", "indie", "shadows", "amatic", "permanent", "sketch", "scribble")),
    ("script", ("script", "brush", "cursive", "calligraph", "dancing", "vibes", "pinyon", "tangerine", "parisienne", "swash")),
    ("sans", ("sans", "grotesk", "grotesque", "condensed", "barlow", "roboto", "lato", "montserrat", "oswald", "helvetica", "arial", "inter")),
    ("display", ("display", "decorative", "poster", "cinzel", "fredericka", "aladin", "lancelot", "metamorphous", "katibeh", "bungee", "titling")),
    ("serif", ("serif", "roman", "garamond", "times", "book", "pica", "fell", "gentium", "merriweather", "baskerville", "caslon",
               "bilbo", "marko", "crimson", "lora", "playfair", "georgia", "antiqua", "italic")),
)


def font_class(name: str) -> Optional[str]:
    n = name.lower()
    for cls, words in FONT_CLASS_KEYWORDS:
        if any(w in n for w in words):
            return cls
    return None


class FontRegistry:
    """The label fonts this install has, in GET /api/editor-fonts `details` shape ({id, family,
    group, styleClass}). Read at import time (jobs.py) - never a hardcoded list; an empty one
    (fonts not built, e.g. the test DB) falls back to the client's built-in WD 15 families."""

    def __init__(self, details: Iterable[dict]):
        self.fonts: list[dict] = []
        for d in details or []:
            fid = str(d.get("id") or "")
            if not fid or fid == "default":
                continue
            fam = str(d.get("family") or fid)
            cls = d.get("styleClass") if d.get("styleClass") in FONT_STYLE_CLASSES else font_class(fam)
            self.fonts.append({"id": fid, "family": fam, "group": d.get("group") or "wonderdraft", "styleClass": cls})
        self.from_disk = bool(self.fonts)
        if not self.fonts:
            self.fonts = [{"id": font_id(f), "family": f, "group": "wonderdraft", "styleClass": font_class(f)} for f in FONT_FAMILIES]
        self.by_id = {}
        for f in self.fonts:
            self.by_id.setdefault(f["id"], f["family"])
            self.by_id.setdefault(font_id(f["family"]), f["family"])

    def match(self, name: Any) -> Optional[str]:
        """Same family (labels/fonts.ts canonicalFamily rules: case / punctuation insensitive,
        'Gentium Book Basic Bold' -> 'Gentium Book Basic'); None when there is none."""
        if not isinstance(name, str) or not name:
            return None
        fid = font_id(name)
        if fid in self.by_id:
            return self.by_id[fid]
        for k in sorted(self.by_id, key=len, reverse=True):
            if fid.startswith(k + "-"):
                return self.by_id[k]
        return None

    def class_default(self, cls: Optional[str]) -> Optional[str]:
        """A default font of the style class: WD fonts first, then by family name."""
        hits = sorted((f for f in self.fonts if f["styleClass"] == cls), key=lambda f: (f["group"] != "wonderdraft", f["family"]))
        return hits[0]["family"] if hits else None


def texture_name(path: Any) -> str:
    """'res://textures/borders/border_dash' -> 'border_dash'."""
    s = str(path or "")
    s = s.rsplit("/", 1)[-1]
    return s.split(".", 1)[0]


# ------------------------------------------------------------------------------ assets

def _strip_ext(p: str) -> str:
    base, _, last = p.rpartition("/")
    if "." in last:
        last = last.split(".", 1)[0]
    return f"{base}/{last}" if base else last


class AssetIndex:
    """The `editor_assets` catalogue as the importer needs it (injected, so convert stays pure).

    Rows are dicts with at least `id`, `name`, `kind`, `category`; plus `width`, `height`,
    `anchor_x`, `anchor_y`, `default_scale`, `custom_colours`, `raw_data` when known. WD stamps
    match on `raw_data.pck_path` (the original res:// path, seed_editor_assets.py) with the
    extension stripped; community packs on `raw_data.pack_key` as `user://assets/<pack>/<path>`."""

    def __init__(self, rows: Iterable[dict]):
        self.by_key: dict[str, dict] = {}
        self.by_category: dict[str, list[dict]] = defaultdict(list)
        self.rows = 0
        #: (row, name tokens, category token, longest side, is_bank) for every substitutable stamp.
        self.stamps: list[tuple] = []
        self._rank_cache: dict[str, Optional[tuple]] = {}
        for r in rows:
            self.rows += 1
            raw = r.get("raw_data") or {}
            src = str(r.get("source") or "wonderdraft")
            if r.get("kind", "stamp") == "stamp" and (src in ("wonderdraft", "custom") or src.startswith(("wd-pack:", "bank:"))):
                toks = _tokens(" ".join([str(r.get("name") or ""), str(r.get("set_name") or ""), str(r.get("category") or "")]
                                        + [str(t) for t in (r.get("tags") or [])]))
                side = max(_f(r.get("width")), _f(r.get("height")))
                self.stamps.append((r, toks, _singular(str(r.get("category") or "").lower()), side, src.startswith("bank:")))
            keys = []
            if raw.get("pck_path"):
                keys.append(_strip_ext(str(raw["pck_path"])))
            if raw.get("pack_key"):
                keys.append(_strip_ext("user://assets/" + str(raw["pack_key"])))
            for k in keys:
                self.by_key.setdefault(k.lower(), r)
            if r.get("kind") == "stamp" and r.get("category"):
                self.by_category[str(r["category"])].append(r)

    def find(self, texture: str) -> Optional[dict]:
        return self.by_key.get(_strip_ext(texture).lower())

    def candidates(self, category: Optional[str]) -> list[dict]:
        if category and category in self.by_category:
            return self.by_category[category]
        return []

    def rank_stamp(self, texture: str, wd_type: Optional[str] = None, wd_size: float = 0.0) -> Optional[tuple]:
        """The substitute for a missing WD stamp, as (row, why) - or None when nothing is close.

        Ranked by: (a) overlap of the pack path's name tokens ("_hd_oak/tree_oak_06" -> hd, oak,
        tree) with the candidate's name / set / category / tags; (b) the WD category (trees /
        mountains / symbols, or the symbol's `type`); then WD stamps over 'bank:*' ones; (c) similar
        size (WD `radius` x 2 against the longest side). A candidate must share a token or the
        category. Ties are broken by an integer hash (FNV-1a) of the texture path over the tied
        set sorted by id, so a re-import always picks the same asset."""
        key = f"{texture}|{wd_type}|{round(wd_size)}"
        if key in self._rank_cache:
            return self._rank_cache[key]
        want = _tokens(texture.split("/sprites/", 1)[-1] if "/sprites/" in texture else texture.split("://", 1)[-1])
        cat = _singular((_stamp_category(texture) or wd_type or "").lower())
        want.discard(cat)
        best_key, tied = None, []
        for row, toks, rcat, side, is_bank in self.stamps:
            a = len(want & toks)
            b = 1 if cat and (rcat == cat or cat in toks) else 0
            if not a and not b:
                continue
            c = -abs(math.log(side / wd_size)) if side > 0 and wd_size > 0 else -9.0
            k = (a, b, 0 if is_bank else 1, round(c, 2))
            if best_key is None or k > best_key:
                best_key, tied = k, [row]
            elif k == best_key:
                tied.append(row)
        if not tied:
            self._rank_cache[key] = None
            return None
        tied.sort(key=lambda r: str(r["id"]))
        row = tied[fnv1a(texture) % len(tied)]
        a, b, _src, _c = best_key
        why = (f"{row.get('name')!r} ({row.get('source') or 'wonderdraft'}, {row.get('category')}; "
               f"{a} shared name token{'s' if a != 1 else ''}, category {'match' if b else 'differs'}, "
               f"1 of {len(tied)} equally ranked, picked by a hash of the texture path)")
        self._rank_cache[key] = (row, why)
        return row, why


AssetsLookup = Union[AssetIndex, Iterable[dict], None]

_STOP = {"res", "user", "assets", "sprites", "sprite", "png", "wonderdraft", "image", "hd", "large", "small", "the", "of"}


def _singular(t: str) -> str:
    return t[:-1] if len(t) > 3 and t.endswith("s") and not t.endswith("ss") else t


def _tokens(text: str) -> set:
    """Lowercase word tokens, numbers and filler dropped, plurals folded ('trees' -> 'tree')."""
    return {_singular(t) for t in re.split(r"[^a-z]+", text.lower()) if len(t) > 1 and t not in _STOP}


def fnv1a(s: str) -> int:
    h = 0x811C9DC5
    for b in s.encode("utf-8"):
        h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
    return h


def _stamp_category(texture: str) -> Optional[str]:
    m = re.search(r"/sprites/([^/]+)/", texture)
    return m.group(1) if m else None


# ------------------------------------------------------------------------------ report

class Report:
    def __init__(self, on_missing: str):
        self.on_missing = on_missing
        self.counts = {c: {"imported": 0, "substituted": 0, "placeholder": 0, "skipped": 0} for c in CATEGORIES}
        self.items: list[dict] = []
        self.unknown: dict[str, Any] = {}

    def add(self, category: str, status: str, item: str, detail: str = "", count: int = 1) -> None:
        if category not in self.counts:
            self.counts[category] = {"imported": 0, "substituted": 0, "placeholder": 0, "skipped": 0}
        if status in self.counts[category]:
            self.counts[category][status] += count
        entry = {"category": category, "status": status, "item": item, "detail": detail}
        if count != 1:
            entry["count"] = count
        self.items.append(entry)


# ------------------------------------------------------------------------------ rasters

class TileSink:
    def __init__(self):
        self.tiles: dict[str, bytes] = {}
        self.refs: list[dict] = []

    def put(self, layer: str, tx: int, ty: int, raw: bytes) -> None:
        data = deflate_raw(raw)
        h = hashlib.sha256(data).hexdigest()
        self.tiles.setdefault(h, data)
        self.refs.append({"layer": layer, "key": ty * 65536 + tx, "hash": h})


def _grid(width: int, height: int, scale: float) -> "tuple[int, int, int, int]":
    mw, mh = math.ceil(width * scale), math.ceil(height * scale)
    return mw, mh, math.ceil(mw / TILE), math.ceil(mh / TILE)


def _box_mean(block: np.ndarray, f: int) -> np.ndarray:
    """f x f box mean of a (rows, cols[, c]) array (float32 out). A ragged right / bottom edge is
    padded by replicating the edge, so a mask px straddling the image edge is the mean of the
    image px it covers."""
    r, c = block.shape[:2]
    pr, pc = (-r) % f, (-c) % f
    if pr or pc:
        pad = [(0, pr), (0, pc)] + [(0, 0)] * (block.ndim - 2)
        block = np.pad(block, pad, mode="edge")
    r, c = block.shape[:2]
    shape = (r // f, f, c // f, f) + block.shape[2:]
    return block.reshape(shape).mean(axis=(1, 3), dtype=np.float32)


def _bands(img_h: int, f: int, tiles_y: int):
    for ty in range(tiles_y):
        r0 = ty * TILE * f
        r1 = min(img_h, (ty + 1) * TILE * f)
        if r0 >= img_h:
            break
        yield ty, r0, r1


def _emit(sink: TileSink, layer: str, ty: int, band: np.ndarray, mw: int, mh: int, tiles_x: int, channels: int) -> int:
    """Place a downsampled band (rows x cols[, 4]) uint8 into the tile row and store the
    non-empty tiles. Mask px beyond the canvas stay 0."""
    rows = min(band.shape[0], mh - ty * TILE, TILE)
    cols = min(band.shape[1], mw)
    if rows <= 0 or cols <= 0:
        return 0
    shape = (TILE, tiles_x * TILE) + ((channels,) if channels > 1 else ())
    full = np.zeros(shape, np.uint8)
    full[:rows, :cols] = band[:rows, :cols]
    n = 0
    for tx in range(tiles_x):
        tile = full[:, tx * TILE:(tx + 1) * TILE]
        if tile.any():
            sink.put(layer, tx, ty, np.ascontiguousarray(tile).tobytes())
            n += 1
    return n


def _view(img: "tuple[int, int, str, memoryview]") -> Optional[np.ndarray]:
    w, h, fmt, mv = img
    if fmt != "RGBA8" or len(mv) != w * h * 4:
        return None
    return np.frombuffer(mv, np.uint8).reshape(h, w, 4)


def estimate_land_k(a: np.ndarray, wl: float, f: int, tiles_y: int) -> "tuple[float, float]":
    """(K, median coastal gradient per mask px) - see RAMP_PX."""
    samples = []
    for _ty, r0, r1 in _bands(a.shape[0], f, tiles_y):
        hm = _box_mean(a[r0:r1, :, 3], f) / 255.0
        if hm.shape[0] < 2 or hm.shape[1] < 2:
            continue
        gy, gx = np.gradient(hm)
        g = np.hypot(gx, gy)
        sel = g[(np.abs(hm - wl) < 3 / 255) & (g > 1e-6)]
        if sel.size > 200_000:
            sel = sel[:: sel.size // 200_000 + 1]
        samples.append(sel)
    allg = np.concatenate(samples) if samples else np.zeros(0, np.float32)
    if not allg.size:
        return K_MIN, 0.0
    gmed = float(np.median(allg))
    return float(_clamp(1.0 / (RAMP_PX * gmed), K_MIN, K_MAX)), gmed


def convert_land(sink: TileSink, a: np.ndarray, wl: float, W: int, H: int, report: Report, progress) -> dict:
    f = int(round(1 / RASTER_SCALE))
    mw, mh, tx_n, ty_n = _grid(W, H, RASTER_SCALE)
    k, gmed = estimate_land_k(a, wl, f, ty_n)
    tiles = land_px = wd_px = ours_px = fresh_tiles = 0
    fresh_px = 0
    for ty, r0, r1 in _bands(min(a.shape[0], H), f, ty_n):
        band = a[r0:r1, :W]
        A = band[..., 3]
        wd_px += int(np.count_nonzero(A.astype(np.float32) / 255.0 > wl))
        land_px += A.size
        hm = _box_mean(A, f) / 255.0
        cov = np.clip(np.rint((0.5 + (hm - wl) * k) * 255.0), 0, 255).astype(np.uint8)
        ours_px += int(np.count_nonzero(cov[: max(0, min(cov.shape[0], mh - ty * TILE)), :mw] >= 128))
        tiles += _emit(sink, "land", ty, cov, mw, mh, tx_n, 1)
        fr = np.clip(np.rint(_box_mean(band[..., 0], f)), 0, 255).astype(np.uint8)
        fresh_px += int(np.count_nonzero(fr))
        fresh_tiles += _emit(sink, "freshwater", ty, fr, mw, mh, tx_n, 1)
        if progress:
            progress("land", (ty + 1) / ty_n)
    mask_total = mw * mh
    stats = {
        "k": round(k, 3),
        "coastal_gradient_per_mask_px": round(gmed, 6),
        "wd_land_fraction": round(wd_px / max(1, land_px), 6),
        "our_land_fraction": round(ours_px / max(1, mask_total), 6),
        "tiles": tiles,
        "freshwater_tiles": fresh_tiles,
        "freshwater_mask_px": fresh_px,
    }
    report.add("land", "imported", "mask.A (landmass height)",
               f"coverage = 0.5 + (h - water_level {wl:g}) x K {k:.2f} at 1:2 (2x2 box mean); WD land fraction "
               f"{stats['wd_land_fraction']:.4%}, ours (>= 128) {stats['our_land_fraction']:.4%}; {tiles} tiles")
    if fresh_px:
        report.add("freshwater", "imported", "mask.R (freshwater)", f"2x2 box mean at 1:2; {fresh_tiles} tiles")
    else:
        report.add("freshwater", "info", "mask.R (freshwater)", "empty - nothing to import")
    return stats


def convert_colour(sink: TileSink, layer: str, rgba: np.ndarray, W: int, H: int, progress, phase: str) -> int:
    """Straight-alpha RGBA (WD ground / water_tint) -> premultiplied RGBA8 at 1:4, 4x4 box mean
    of the premultiplied values (paint/colourLayer.ts)."""
    scale = RASTER_SCALE * COLOUR_SCALE_FACTOR
    f = int(round(1 / scale))
    mw, mh, tx_n, ty_n = _grid(W, H, scale)
    n = 0
    for ty, r0, r1 in _bands(min(rgba.shape[0], H), f, ty_n):
        band = rgba[r0:r1, :W]
        if not band[..., 3].any():
            continue
        fl = band.astype(np.float32)
        a = fl[..., 3:4] / 255.0
        fl[..., :3] *= a
        pm = np.clip(np.rint(_box_mean(fl, f)), 0, 255).astype(np.uint8)
        n += _emit(sink, layer, ty, pm, mw, mh, tx_n, 4)
        if progress:
            progress(phase, (ty + 1) / ty_n)
    return n


def _dominant_colour(rgba: np.ndarray) -> Optional[str]:
    """The most common painted colour (for the layer swatch), sampled sparsely."""
    s = rgba[::16, ::16].reshape(-1, 4)
    s = s[s[:, 3] > 0]
    if not s.size:
        return None
    vals, counts = np.unique(s[:, :3], axis=0, return_counts=True)
    r, g, b = vals[int(np.argmax(counts))]
    return f"#{int(r):02x}{int(g):02x}{int(b):02x}"


# ------------------------------------------------------------------------------ document

def _layer(id_: str, kind: str, name: str, params: Optional[dict] = None, visible: bool = True, locked: bool = False) -> dict:
    return {"id": id_, "kind": kind, "name": name, "visible": visible, "locked": locked, "opacity": 1,
            "blend": "normal", "gmOnly": False, "params": params or {}}


def _grid_default() -> dict:
    return {"kind": "none", "pxPerSquare": 256, "feetPerSquare": 5, "visible": False, "colour": "#000000", "opacity": 0.2,
            "hexOrientation": "flat", "lineWidth": 3, "offsetX": 0, "offsetY": 0, "aboveObjects": True, "exported": True}


def _z_suffix(z: int) -> str:
    return "0" if z == 0 else (f"p{z}" if z > 0 else f"m{-z}")


def _stroke(width: float, c: Any) -> Optional[dict]:
    if width <= 0:
        return None
    s = {"width": round(width, 3), "colour": hex_rgb(c)}
    a = alpha(c)
    if a < 1:
        s["opacity"] = round(a, 4)
    return s


class _Ctx:
    def __init__(self, root: dict, index: AssetIndex, on_missing: str, report: Report, W: int, H: int):
        self.root, self.index, self.on_missing, self.report = root, index, on_missing, report
        self.W, self.H = W, H
        self.k_label = max(W, H) / WD_REFERENCE_WIDTH
        self.placeholders: dict[str, str] = {}
        self.objects: dict[str, list] = {}
        self.substituted: list[dict] = []
        self.fonts = FontRegistry([])
        self.font_counts = Counter()
        self.textures_substituted = 0
        self.font_cache: dict[str, str] = {}
    def font(self, name: Any, where: str) -> Optional[str]:
        key = str(name or "")
        cached = self.font_cache.get(key)
        if cached is not None:
            return cached
        fam = self.fonts.match(name)
        if fam:
            self.font_counts["matched"] += 1
            self.report.add("fonts", "imported", key, f"-> {fam} (first used by {where})")
            self.font_cache[key] = fam
            return fam

        def choose(ref: str):
            cls = font_class(ref)
            pick = self.fonts.class_default(cls) if cls else None
            if pick:
                return pick, f"{pick!r} (style class '{cls}' from the name)"
            return DEFAULT_FONT, f"the default font {DEFAULT_FONT!r} (no style class recognised in the name)"

        res = resolve_missing(self.on_missing, "font", key, default=DEFAULT_FONT, chooser=choose)
        self.font_counts[res.status] += 1
        self.report.add("fonts", res.status, key, f"{where}: {res.detail}")
        self.font_cache[key] = res.value
        return res.value


def _symbols(ctx: _Ctx, groups: dict) -> None:
    root, report, index = ctx.root, ctx.report, ctx.index
    symbols = root.get("symbols") or []
    layers_info = root.get("layers") if isinstance(root.get("layers"), dict) else {}
    names = list(layers_info.get("names") or [])
    vis = list(layers_info.get("visibility") or [])
    lock = list(layers_info.get("lock") or [])
    theme = root.get("theme") if isinstance(root.get("theme"), dict) else {}
    theme_custom = [hex_rgb(c) for c in (theme.get("symbol_custom_colors") or [])[:3]]
    if not isinstance(symbols, list):
        report.add("symbols", "unknown", "symbols", f"not an array: {type(symbols).__name__}")
        return
    by_z: dict[int, list[dict]] = defaultdict(list)
    imported = Counter()
    missing: dict[tuple, list] = {}
    notes = Counter()
    for i, s in enumerate(symbols):
        if not isinstance(s, dict):
            report.add("symbols", "skipped", f"symbols[{i}]", "not a dictionary")
            continue
        tex = str(s.get("texture") or "")
        pos = s.get("position")
        if not isinstance(pos, Vec2):
            report.add("symbols", "skipped", f"symbols[{i}] {tex}", "no position")
            continue
        z = int(_clamp(int(_f(s.get("z_index"), 0)), -5, 5))
        row = index.find(tex) if tex else None
        status = "imported"
        if row is not None:
            asset_id = str(row["id"])
        else:
            wd_type = str(s.get("type") or "") or None
            wd_size = 2 * _f(s.get("radius"))
            res = resolve_missing(ctx.on_missing, "stamp", tex, item=True, placeholder=placeholder_asset_id(tex),
                                  chooser=lambda ref, t=wd_type, sz=wd_size: index.rank_stamp(ref, t, sz))
            key = (tex, res.status)
            missing.setdefault(key, [res, 0])[1] += 1
            if res.status == "skipped":
                continue
            status = res.status
            if res.status == "substituted":
                row = res.value
                asset_id = str(row["id"])
            else:
                asset_id = str(res.value)
                ctx.placeholders[asset_id] = tex
        o: dict[str, Any] = {"id": f"wd_s{i}", "asset": asset_id, "x": round(pos.x, 3), "y": round(pos.y, 3)}
        rot = _f(s.get("rotation"))
        if rot:
            o["rot"] = rot
        sc = s.get("scale")
        sx, sy = (sc.x, sc.y) if isinstance(sc, Vec2) else (1.0, 1.0)
        flip_x = bool(s.get("mirror")) ^ (sx < 0)
        flip_y = sy < 0
        if abs(abs(sx) - abs(sy)) > 1e-3:
            notes["non-uniform scale averaged"] += 1
        scale = (abs(sx) + abs(sy)) / 2 or 1.0
        default_scale = _f((row or {}).get("default_scale"), 1.0) or 1.0
        scale /= default_scale  # WD scale is absolute; ours multiplies the asset's default scale
        if abs(scale - 1) > 1e-6:
            o["scale"] = round(scale, 6)
        if flip_x:
            o["flipX"] = True
        if flip_y:
            o["flipY"] = True
        draw_mode = ((row or {}).get("raw_data") or {}).get("draw_mode")
        custom_n = int(_f((row or {}).get("custom_colours"), 0))
        cc = s.get("custom_colors")
        if isinstance(cc, (list, Raw)):
            cols = cc.colors() if isinstance(cc, Raw) else cc
            slots = [hex_rgb(c) if isinstance(c, Color) else None for c in list(cols)[:3]]
            slots += [None] * (3 - len(slots))
            if any(slots):
                o["colours"] = slots
        elif (custom_n > 0 or draw_mode in ("custom_colors", "custom_colors_2")) and len(theme_custom) == 3:
            o["colours"] = theme_custom
            notes["custom-colour stamp with custom_colors null -> theme symbol_custom_colors"] += 1
        sample = s.get("sample")
        samples = draw_mode == "sample_color" if row is not None else s.get("type") == "tree"
        if isinstance(sample, Color) and samples:
            amt = alpha(sample)
            if amt > 0:
                o["tint"] = {"colour": hex_rgb(sample), "amount": round(amt, 4)}
        ow = _f(s.get("outline_width"))
        if ow > 0:
            o["outline"] = {"width": ow, "colour": hex_rgb(s.get("outline_color"), "#ffffff")}
        by_z[z].append(o)
        if status == "imported":
            imported[tex] += 1
        elif status == "substituted":
            ctx.substituted.append({"objectId": o["id"], "layer": f"stamps_wd_{_z_suffix(z)}", "original": tex, "assetId": asset_id})
    for tex, n in sorted(imported.items()):
        report.add("symbols", "imported", tex, "matched editor_assets by original pack path", n)
    for (tex, st), (res, n) in sorted(missing.items(), key=lambda kv: kv[0]):
        report.add("symbols", res.status, tex, res.detail, n)
    for note, n in notes.items():
        report.add("symbols", "inferred", note, "", n)
    if symbols:
        report.add("symbols", "inferred", "sample colour -> tint",
                   "WD `sample` (ground colour under a sample_color stamp) became a colorize tint, amount = its alpha. "
                   "The WD sample_color art is greyscale, so colorize (colour x luminance) is WD's multiply")
    enabled = layers_info.get("enabled", True)
    if not enabled and symbols:
        report.add("symbols", "info", "layers.enabled = false", "WD sub-layers were disabled; z_index kept as layers anyway")
    for z in sorted(by_z):
        idx = 5 - z
        wd_name = names[idx] if 0 <= idx < len(names) and isinstance(names[idx], str) else (f"{z:+d}" if z else "Default")
        name = "Symbols" if wd_name == "Default" else f"Symbols {wd_name}"
        lid = f"stamps_wd_{_z_suffix(z)}"
        groups["objects"].append(_layer(lid, "stamps", name, {"ySort": True, "shadow": None},
                                        visible=bool(vis[idx]) if 0 <= idx < len(vis) else True,
                                        locked=bool(lock[idx]) if 0 <= idx < len(lock) else False))
        ctx.objects[lid] = by_z[z]


def _territories(ctx: _Ctx, groups: dict) -> list:
    report = ctx.report
    t = ctx.root.get("territories")
    items = t.get("territories") if isinstance(t, dict) else t
    out = []
    if not isinstance(items, list) or not items:
        report.add("territories", "info", "territories", "none present")
        return out
    lid = "regions_wd"
    for i, r in enumerate(items):
        if not isinstance(r, dict):
            report.add("territories", "skipped", f"territories[{i}]", "not a dictionary")
            continue
        pts = parse_points(r.get("points"))
        off = r.get("position") if isinstance(r.get("position"), Vec2) else Vec2(0, 0)
        if len(pts) < 3:
            report.add("territories", "skipped", f"territories[{i}]", f"{len(pts)} points (a territory needs 3)")
            continue
        flat = []
        for x, y in pts:
            flat += [round(x + off.x, 3), round(y + off.y, 3)]
        style_tex = texture_name(r.get("style"))
        style = BORDER_FROM_TEXTURE.get(style_tex)
        if style is None:
            res = resolve_missing(ctx.on_missing, "border style", str(r.get("style")),
                                  [(k, v) for k, v in BORDER_FROM_TEXTURE.items()], default="solid", placeholder="solid")
            style = res.value or "solid"
            ctx.textures_substituted += res.status == "substituted"
            report.add("territories", "inferred", f"territories[{i}].style", res.detail + " (our renderer needs one of the 4 WD borders)")
        item = {"id": f"wd_r{i}", "layer": lid, "points": flat, "colour": hex_rgb(r.get("color"), "#b03a2e"),
                "borderWidth": max(0.0, _f(r.get("width"), 4)), "borderStyle": style,
                "innerOpacity": round(_clamp(_f(r.get("opacity"), 0.25), 0, 1), 4)}
        sm = _f(r.get("smoothing"))
        if sm > 0:
            item["smoothing"] = round(_clamp(sm, 0, 1), 4)
        z = _f(r.get("z_index"))
        if z:
            item["sort"] = z
        out.append(item)
        report.add("territories", "imported", f"territories[{i}]", f"{len(pts)} points, border {style}")
    if out:
        groups["regions"].append(_layer(lid, "regions", "Regions"))
    return out


def _labels(ctx: _Ctx, groups: dict) -> list:
    report = ctx.report
    items = ctx.root.get("labels") or []
    out = []
    if not isinstance(items, list) or not items:
        report.add("labels", "info", "labels", "none present")
        return out
    lid = "labels_wd"
    k = ctx.k_label
    align_map = {0: "left", 1: "center", 2: "right"}
    for i, l in enumerate(items):
        if not isinstance(l, dict):
            report.add("labels", "skipped", f"labels[{i}]", "not a dictionary")
            continue
        text = l.get("text")
        pos = l.get("position")
        if not isinstance(text, str) or not text.strip() or not isinstance(pos, Vec2):
            report.add("labels", "skipped", f"labels[{i}]", "empty text or no position")
            continue
        font = ctx.font(l.get("font"), f"labels[{i}]")
        size = max(1.0, _f(l.get("size"), 28))
        item: dict[str, Any] = {"id": f"wd_l{i}", "layer": lid, "text": text, "x": round(pos.x, 3), "y": round(pos.y, 3),
                                "font": font or DEFAULT_FONT, "size": round(size * k, 3), "colour": hex_rgb(l.get("color"), "#3b2a1a")}
        op = alpha(l.get("color"))
        if op < 1:
            item["opacity"] = round(op, 4)
        al = align_map.get(int(_f(l.get("align"), 1)), "center")
        if al != "center":
            item["align"] = al
        rot = _f(l.get("rotation"))
        if rot:
            item["rotation"] = rot
        sp = _f(l.get("extra_spacing_char"))
        if sp:
            item["letterSpacing"] = round(_clamp(sp / size, -0.5, 4), 4)
        cv = _f(l.get("curve"))
        if cv:
            item["curve"] = round(_clamp(cv, -1, 1), 4)
        ol = _stroke(_f(l.get("outline_size")) * k, l.get("outline_color"))
        if ol:
            item["outline"] = ol
        gl = _stroke(_f(l.get("glow_size")) * k, l.get("glow_color"))
        if gl:
            item["glow"] = gl
        z = _f(l.get("z_index"))
        if z:
            item["z"] = z
        out.append(item)
        report.add("labels", "imported", f"labels[{i}] {text!r}", f"font {item['font']}, size {size:g} WD px -> {item['size']:g} px")
    if out:
        report.add("labels", "inferred", "label size scale",
                   f"WD sizes / outline / glow treated as px at a {WD_REFERENCE_WIDTH}-wide map (like our presets): x{k:.4f}; "
                   "position taken as the text block's centre")
        groups["labels"].append(_layer(lid, "labels", "Labels"))
    return out


def _paths(ctx: _Ctx, groups: dict) -> list:
    report = ctx.report
    items = ctx.root.get("paths") or []
    out = []
    if not isinstance(items, list) or not items:
        report.add("paths", "info", "paths", "none present (keys inferred from path_v2.gd, never seen in a file)")
        return out
    lid = "paths_wd"
    for i, p in enumerate(items):
        if not isinstance(p, dict):
            report.add("paths", "skipped", f"paths[{i}]", "not a dictionary")
            continue
        pts = parse_points(p.get("points"))
        off = p.get("position") if isinstance(p.get("position"), Vec2) else Vec2(0, 0)
        if len(pts) < 2:
            report.add("paths", "skipped", f"paths[{i}]", f"{len(pts)} points; keys {sorted(map(str, p.keys()))}")
            continue
        tex = texture_name(p.get("style") or p.get("texture"))
        style = PATH_STYLE_FROM_TEXTURE.get(tex)
        status = "inferred"
        if style is None:
            res = resolve_missing(ctx.on_missing, "path style", tex or "?", list(PATH_STYLE_FROM_TEXTURE.items()),
                                  default="solid", placeholder="solid")
            style = res.value or "solid"
            ctx.textures_substituted += res.status == "substituted"
            report.add("paths", res.status, f"paths[{i}].style", res.detail)
        flat = []
        for x, y in pts:
            flat += [round(x + off.x, 3), round(y + off.y, 3)]
        item = {"id": f"wd_p{i}", "layer": lid, "points": flat, "style": style, "colour": hex_rgb(p.get("color"), "#3b2a1a"),
                "width": max(0.5, _f(p.get("width"), 3))}
        rough = _f(p.get("roughness"))
        if rough > 0:
            item["roughness"] = round(_clamp(rough, 0, 1), 4)
        seed = p.get("noise_seed")
        if isinstance(seed, int):
            item["seed"] = seed & 0xFFFFFFFF
        op = alpha(p.get("color"))
        if op < 1:
            item["opacity"] = round(op, 4)
        if p.get("straight") is True:
            item["sharp"] = True
        z = _f(p.get("z_index"))
        if z:
            item["z"] = z
        out.append(item)
        report.add("paths", status, f"paths[{i}]", f"{len(pts)} points, style {style} (keys inferred: {sorted(map(str, p.keys()))})")
        report.counts["paths"]["imported"] += 1
    if out:
        groups["paths"].append(_layer(lid, "paths", "Paths"))
    return out


def _overlays(ctx: _Ctx, groups: dict, canvas: dict) -> list:
    root, report = ctx.root, ctx.report
    lid = "overlays_wd"
    out = []
    # frame
    fr = root.get("frame")
    if isinstance(fr, dict) and fr.get("enabled"):
        tex = str(fr.get("texture") or "")
        status = "imported"
        detail = f"texture {tex}"
        if tex not in FRAME_TEXTURES:
            res = resolve_missing(ctx.on_missing, "frame texture", tex, [(t, t) for t in FRAME_TEXTURES], default=None)
            tex, status, detail = res.value, res.status, res.detail
            ctx.textures_substituted += res.status == "substituted"
        if tex:
            item = {"kind": "frame", "id": "wd_frame", "layer": lid, "texture": tex, "tint": hex_rgb(fr.get("tint"), "#ffffff")}
            sc = _f(fr.get("size"), 1)
            if sc > 0 and abs(sc - 1) > 1e-6:
                item["scale"] = min(sc, 32)
            op = alpha(fr.get("tint"))
            if op < 1:
                item["opacity"] = round(op, 4)
            out.append(item)
        report.add("frame", status, "frame", detail)
    elif isinstance(fr, dict):
        report.add("frame", "info", "frame", "disabled in WD - not imported" + (f" (texture {fr.get('texture')})" if fr.get("texture") else ""))
    else:
        report.add("frame", "info", "frame", "none present")
    # windroses
    wrs = root.get("windroses") or []
    if isinstance(wrs, list) and wrs:
        for i, w in enumerate(wrs):
            if not isinstance(w, dict) or not isinstance(w.get("position"), Vec2):
                report.add("windroses", "skipped", f"windroses[{i}]", "no position")
                continue
            p = w["position"]
            inner = max(0.0, _f(w.get("inner_radius")))
            item = {"kind": "windrose", "id": f"wd_wr{i}", "layer": lid, "x": round(p.x, 3), "y": round(p.y, 3),
                    "colour": hex_rgb(w.get("color"), "#3e3728"), "lineWidth": max(0.5, _f(w.get("line_width"), 3)),
                    "divisions": int(_clamp(round(_f(w.get("divisions"), 16)), 4, 64)), "innerRadius": inner,
                    "outerRadius": max(inner + 1, _f(w.get("outer_radius"), 4000))}
            rot = _f(w.get("rotation"))
            if rot:
                item["rot"] = rot
            circ = int(_f(w.get("circles")))
            if circ > 0:
                item["circles"] = min(16, circ)
            fade = w.get("fade_out")
            item["fadeOut"] = (0.5 if fade else 0.0) if isinstance(fade, bool) else _clamp(_f(fade, 0.5), 0, 1)
            op = alpha(w.get("color"))
            if op < 1:
                item["opacity"] = round(op, 4)
            out.append(item)
            report.add("windroses", "imported", f"windroses[{i}]",
                       f"{item['divisions']} rays, r {inner:g}..{item['outerRadius']:g}; fade_out {fade!r} -> fadeOut {item['fadeOut']}"
                       + ("; WD `gradient` resource not mapped" if w.get("gradient") is not None else ""))
    else:
        report.add("windroses", "info", "windroses", "none present")
    # boxes
    boxes = root.get("boxes") or []
    if isinstance(boxes, list) and boxes:
        for i, b in enumerate(boxes):
            if not isinstance(b, dict):
                report.add("boxes", "skipped", f"boxes[{i}]", "not a dictionary")
                continue
            rp, rs = b.get("rect_position"), b.get("rect_size")
            if not isinstance(rp, Vec2) or not isinstance(rs, Vec2):
                report.add("boxes", "skipped", f"boxes[{i}]", f"no rect_position/rect_size; keys {sorted(map(str, b.keys()))}")
                continue
            tex = texture_name(b.get("texture")) or "fancy_paper"
            st = "inferred"
            if tex not in BOX_TEXTURES and tex not in FRAME_TEXTURES:
                res = resolve_missing(ctx.on_missing, "box texture", tex, [(t, t) for t in BOX_TEXTURES], default="fancy_paper")
                tex = res.value or "fancy_paper"
                ctx.textures_substituted += res.status == "substituted"
                report.add("boxes", res.status, f"boxes[{i}].texture", res.detail)
            item = {"kind": "box", "id": f"wd_box{i}", "layer": lid, "cx": round(rp.x + rs.x / 2, 3), "cy": round(rp.y + rs.y / 2, 3),
                    "rx": max(1.0, abs(rs.x) / 2), "ry": max(1.0, abs(rs.y) / 2), "texture": tex, "tint": hex_rgb(b.get("tint"), "#ffffff")}
            ms = _f(b.get("margin_scale"), 1)
            if ms > 0 and abs(ms - 1) > 1e-6:
                item["marginScale"] = min(ms, 32)
            out.append(item)
            report.add("boxes", st, f"boxes[{i}]", f"keys inferred from box_tool: {sorted(map(str, b.keys()))}")
            report.counts["boxes"]["imported"] += 1
    else:
        report.add("boxes", "info", "boxes", "none present")
    # scale bar
    sc = root.get("scale")
    if isinstance(sc, dict):
        p = sc.get("position")
        if isinstance(p, Vec2):
            units_name = str(sc.get("units") or "Miles")
            unit = {"miles": "mi", "mile": "mi", "mi": "mi", "kilometers": "km", "kilometres": "km", "km": "km",
                    "feet": "ft", "ft": "ft", "meters": "m", "metres": "m", "m": "m"}.get(units_name.strip().lower())
            segs = int(_clamp(round(_f(sc.get("segments"), 4)), 1, 20))
            seg_units = max(1e-6, _f(sc.get("segment_distance"), 10))
            size = sc.get("size")
            length_px = (size.x if isinstance(size, Vec2) else _f(size)) or 0
            colours = sc.get("colors") if isinstance(sc.get("colors"), list) else []
            item = {"kind": "scaleBar", "id": "wd_scale", "layer": lid, "x": round(p.x, 3), "y": round(p.y, 3),
                    "segmentUnits": seg_units, "segments": segs,
                    "height": max(1.0, size.y if isinstance(size, Vec2) else 24),
                    "lineWidth": max(0.0, _f(sc.get("line_width"), 3)),
                    "colours": [hex_rgb(colours[0], "#2b2118") if len(colours) > 0 else "#2b2118",
                                hex_rgb(colours[1], "#f2e8d0") if len(colours) > 1 else "#f2e8d0",
                                hex_rgb(colours[2], "#2b2118") if len(colours) > 2 else "#2b2118"],
                    "numbers": "all", "unitLabel": units_name[:40], "font": ctx.font(sc.get("font"), "scale.font") or DEFAULT_FONT,
                    "fontSize": max(1.0, _f(sc.get("font_size"), 48)), "fontColour": hex_rgb(sc.get("font_color"), "#2b2118")}
            ol = _stroke(_f(sc.get("outline_width")), sc.get("outline_color"))
            if ol:
                item["outline"] = ol
            out.append(item)
            detail = f"keys inferred from scale.gd: {sorted(map(str, sc.keys()))}"
            if unit and length_px > 0:
                canvas["units"] = {"name": unit, "perPixel": segs * seg_units / length_px}
                detail += f"; canvas units -> {unit}, {canvas['units']['perPixel']:.6g} per px (inferred from size)"
            report.add("scale", "inferred", "scale", detail)
            report.counts["scale"]["imported"] += 1
        else:
            report.add("scale", "skipped", "scale", f"no position; keys {sorted(map(str, sc.keys()))}")
    else:
        report.add("scale", "info", "scale", "none present")
    # trace
    tr = root.get("trace")
    if tr is None:
        report.add("trace", "info", "trace", "none present")
    else:
        report.add("trace", "skipped", "trace",
                   "a trace image would need its picture uploaded as an asset; not imported (keys: "
                   f"{sorted(map(str, tr.keys())) if isinstance(tr, dict) else type(tr).__name__})")
        report.unknown["trace"] = jsonable(tr)
    if out:
        groups["overlay"].append(_layer(lid, "overlays", "Overlays"))
    return out


def _grid_spec(ctx: _Ctx) -> dict:
    g = ctx.root.get("grid")
    spec = _grid_default()
    report = ctx.report
    if not isinstance(g, dict):
        report.add("grid", "info", "grid", "none present")
        return spec
    pattern = int(_f(g.get("pattern"), 0))
    kinds = {0: ("none", "flat"), 1: ("square", "flat"), 2: ("hex", "flat"), 3: ("hex", "pointed")}
    kind, orient = kinds.get(pattern, ("none", "flat"))
    off = g.get("offset") if isinstance(g.get("offset"), Vec2) else Vec2(0, 0)
    layer = int(_f(g.get("layer"), 0))
    spec.update({"kind": kind, "hexOrientation": orient, "visible": kind != "none",
                 "pxPerSquare": _clamp(_f(g.get("size"), 256), 8, 2048), "lineWidth": _clamp(_f(g.get("line_width"), 3), 0.25, 256),
                 "colour": hex_rgb(g.get("color")), "opacity": round(alpha(g.get("color")), 4),
                 "offsetX": _f(off.x), "offsetY": _f(off.y), "aboveObjects": layer == 0})
    if kind == "none" and pattern not in kinds:
        report.add("grid", "unknown", "grid.pattern", f"pattern {pattern} is not 0..3")
    else:
        report.add("grid", "imported", "grid", f"pattern {pattern} -> {kind}{' ' + orient if kind == 'hex' else ''}, size {spec['pxPerSquare']:g}")
    report.add("grid", "inferred", "grid.pattern", "enum order assumed GRID_NONE, GRID_SQUARE, GRID_FLAT_HEX, GRID_POINTED_HEX (from grid_tool identifiers; unverified)")
    report.add("grid", "inferred", "grid.layer", f"layer {layer} -> aboveObjects {layer == 0} (0 assumed 'above symbols'; unverified)")
    report.add("grid", "inferred", "grid.size", "WD size taken as our pxPerSquare (a hex's flat-to-flat width; unverified for hex)")
    ctx.report.unknown["grid pattern inference"] = {"pattern": pattern, "mapped": kind, "hexOrientation": orient}
    return spec


def _theme(ctx: _Ctx) -> "tuple[str, dict, list]":
    report = ctx.report
    th = ctx.root.get("theme")
    if not isinstance(th, dict):
        report.add("theme", "info", "theme", "no embedded theme; using Adventure")
        return "adventure", {}, []

    def col(key):
        c = th.get(key)
        return list(c) if isinstance(c, Color) else None

    wd = {
        "waterTexture": th.get("water_texture"), "groundTexture": th.get("ground_texture"),
        "waterHue": _f(th.get("water_hue")), "waterSaturation": _f(th.get("water_saturation")), "waterValue": _f(th.get("water_value")),
        "vignette": _f(th.get("vignette_strength")), "coastFxDistance": _f(th.get("coastal_fx_distance")),
        "coastlineStyle": int(_f(th.get("coastline_style"))), "coastlineColour": col("coastline_color"),
        "outlineColour": col("landmass_outline_color"), "outlineBlend": _f(th.get("landmass_outline_blend")),
        "groundColour": list((th.get("ground_colors") or [None])[0] or []) or None,
    }

    def cdist(a, b):
        return sum(abs(x - y) for x, y in zip(a, b)) if a and b else 1.0

    def score(t):
        s = 0.0
        s += 0 if wd["waterTexture"] == t["waterTexture"] else 5
        s += 0 if wd["groundTexture"] == t["groundTexture"] else 5
        s += 0 if wd["coastlineStyle"] == t["coastlineStyle"] else 2
        for k in ("waterHue", "waterSaturation", "waterValue", "vignette", "outlineBlend"):
            s += abs(wd[k] - t[k])
        s += abs(wd["coastFxDistance"] - t["coastFxDistance"]) / 32
        for k in ("coastlineColour", "outlineColour", "groundColour"):
            s += cdist(wd[k], t[k])
        return s

    ranked = sorted(T.BUILTIN_THEMES, key=score)
    best = ranked[0]
    best_score = score(best)
    overrides: dict[str, Any] = {}

    def num(key, v, base):
        lo, hi = T.LOOK_RANGES.get(key, (-1e9, 1e9))
        if abs(v - base) > 5e-4:
            overrides[key] = round(_clamp(v, lo, hi), 4)

    for key, wd_key, allowed in (("waterTexture", "waterTexture", T.WATER_TEXTURES), ("groundTexture", "groundTexture", T.GROUND_TEXTURES)):
        v = wd[wd_key]
        if v == best[key]:
            continue
        if v in allowed:
            overrides[key] = v
        else:
            # A custom theme's texture we don't have: the matched theme's own texture (no override).
            res = resolve_missing(ctx.on_missing, key, str(v), default=best[key], placeholder=best[key],
                                  chooser=lambda ref, d=best[key]: (d, f"the {best['id']} theme's own texture {d!r}"))
            if res.status == "substituted":
                ctx.textures_substituted += 1
            report.add("theme", res.status, f"theme.{key}", res.detail + ("" if res.status == "substituted" else " (the theme's own texture is kept)"))
    for key in ("waterHue", "waterSaturation", "waterValue", "vignette", "coastFxDistance", "outlineBlend"):
        num(key, wd[key], best[key])
    if wd["coastlineStyle"] != best["coastlineStyle"]:
        overrides["coastStyle"] = T.coast_style_from_wd(wd["coastlineStyle"])
    for key, src in (("coastColour", "coastlineColour"), ("outlineColour", "outlineColour")):
        if wd[src] and cdist(wd[src], best[src]) > 0.004:
            overrides[key] = hex_rgba(wd[src])
    if wd["groundColour"] and cdist(wd["groundColour"][:3], best["groundColour"][:3]) > 0.004:
        overrides["groundColour"] = hex_rgb(wd["groundColour"])
    fresh, fresh_ol = T.FRESHWATER_THEME_COLOURS.get(best["id"], (None, None))
    for key, wd_key, base in (("freshwaterColour", "freshwater_color", fresh), ("freshwaterOutlineColour", "freshwater_outline_color", fresh_ol)):
        c = col(wd_key)
        if c and (base is None or cdist(c, base) > 0.004):
            overrides[key] = hex_rgba(c)
    cg = th.get("color_grading")
    if isinstance(cg, dict):
        strength = _f(cg.get("strength"))
        if strength > 0:
            overrides["gradeAmount"] = round(_clamp(strength, 0, 1), 4)
            cols = cg.get("colors")
            stops = [hex_rgb(c) for c in (cols.colors() if isinstance(cols, Raw) else [])][:4]
            if len(stops) >= 2:
                overrides["gradeStops"] = stops
            report.add("theme", "inferred", "theme.color_grading", "gradient colours used as evenly spaced grade stops; offsets ignored")
        ctx.report.unknown["theme.color_grading"] = jsonable(cg)
    ws = ctx.root.get("water_stain")
    if isinstance(ws, (int, float)) and abs(ws - 0.5) > 5e-4:
        overrides["waterStain"] = round(_clamp(float(ws), 0, 1), 4)

    style_int = wd["coastlineStyle"]
    report.add("theme", "imported", f"theme -> {best['id']}",
               f"closest built-in theme (score {best_score:.3f}; next {ranked[1]['id']} {score(ranked[1]):.3f}); "
               f"{len(overrides)} overrides: {sorted(overrides)}")
    report.add("theme", "inferred", "theme.coastline_style",
               f"{style_int} -> {T.coast_style_from_wd(style_int)} (0/1 solid, 2 glow, 3 ring, 4 ripple, 5 hatch, 6 dashes)")
    ctx.report.unknown["coastline_style mapping"] = {"wd": style_int, "ours": T.coast_style_from_wd(style_int)}
    unmapped = {k: jsonable(th[k]) for k in ("ground_colors", "ground_color_names", "water_colors", "water_color_names", "path_color",
                                              "symbol_custom_colors", "windrose_color", "randomize_water_mirror", "randomize_water_offsets")
                if k in th}
    if unmapped:
        ctx.report.unknown["theme (unmapped keys)"] = unmapped
        report.add("theme", "info", "theme palettes", "painter palettes, path / windrose / symbol colours and randomise flags are not "
                   "theme overrides in our look; kept in raw.wonderdraft.unknown")
    extra = sorted(set(map(str, th.keys())) - {"water_texture", "ground_texture", "water_hue", "water_saturation", "water_value",
                                                "vignette_strength", "coastal_fx_distance", "coastline_style", "coastline_color",
                                                "landmass_outline_color", "landmass_outline_blend", "freshwater_color",
                                                "freshwater_outline_color", "label_presets", "color_grading", *unmapped.keys()})
    for k in extra:
        ctx.report.unknown[f"theme.{k}"] = jsonable(th[k])
        report.add("theme", "unknown", f"theme.{k}", "not a key this importer knows")

    # label presets -> the map's own presets (override the theme's by id)
    presets = []
    lp = th.get("label_presets")
    if isinstance(lp, dict):
        for name, p in lp.items():
            if not isinstance(p, dict):
                continue
            pid = re.sub(r"[^a-z0-9]+", "-", str(name).lower()).strip("-") or "preset"
            fam = ctx.font(p.get("font_name"), f"theme.label_presets.{name}") or DEFAULT_FONT
            pr: dict[str, Any] = {"id": pid, "name": str(name), "font": fam, "size": max(1.0, _f(p.get("font_size"), 28)),
                                  "colour": hex_rgb(p.get("font_color"), "#3b2a1a")}
            op = alpha(p.get("font_color"))
            if op < 1:
                pr["opacity"] = round(op, 4)
            ol = _stroke(_f(p.get("font_outline_width")), p.get("font_outline_color"))
            if ol:
                pr["outline"] = ol
            if pid in NAME_KIND_BY_PRESET:
                pr["nameKind"] = NAME_KIND_BY_PRESET[pid]
            presets.append(pr)
        if presets:
            report.add("theme", "imported", "theme.label_presets", f"{len(presets)} presets kept as the map's own: {[p['name'] for p in presets]}")
    return best["id"], overrides, presets


# ------------------------------------------------------------------------------ entry point

def load_root(source: Union[str, bytes, bytearray, os.PathLike], progress: Optional[ProgressFn] = None) -> "tuple[dict, dict]":
    data = source if isinstance(source, (bytes, bytearray)) else open(source, "rb").read()
    try:
        info, buf = read_gcpf(bytes(data) if isinstance(data, bytearray) else data,
                              progress=(lambda f: progress("decompress", f)) if progress else None)
        root, vinfo = read_store_var(buf)
    except ValueError as exc:
        raise WdImportError(f"not a readable Wonderdraft map: {exc}") from exc
    if not isinstance(root, dict) or "map_width" not in root:
        raise WdImportError("not a Wonderdraft map (the root has no map_width)")
    info.update(vinfo)
    return root, info


def convert_map(
    source: Union[str, bytes, bytearray, os.PathLike],
    assets_lookup: AssetsLookup = None,
    on_missing: str = DEFAULT_ON_MISSING,
    *,
    file_name: Optional[str] = None,
    progress: Optional[ProgressFn] = None,
    fonts: Optional[Iterable[dict]] = None,
) -> "tuple[dict, dict[str, bytes], dict]":
    """See the module docstring. `progress(phase, fraction)` is called as it goes. `fonts` = the
    label font registry (GET /api/editor-fonts `details`); None/empty = the WD 15."""
    if on_missing not in ON_MISSING_POLICIES:
        raise ValueError(f"on_missing must be one of {ON_MISSING_POLICIES}")
    index = assets_lookup if isinstance(assets_lookup, AssetIndex) else AssetIndex(assets_lookup or [])
    if file_name is None and isinstance(source, (str, os.PathLike)):
        file_name = os.path.basename(os.fspath(source))
    root, info = load_root(source, progress)
    report = Report(on_missing)
    version = root.get("version")
    if version != SUPPORTED_VERSION:
        report.add("theme", "info", "version", f"save version {version!r}; this importer was written against {SUPPORTED_VERSION} - best effort")

    W = int(_clamp(round(_f(root.get("map_width"), 4096)), MIN_CANVAS, MAX_CANVAS))
    H = int(_clamp(round(_f(root.get("map_height"), 2048)), MIN_CANVAS, MAX_CANVAS))
    if (W, H) != (round(_f(root.get("map_width"))), round(_f(root.get("map_height")))):
        report.add("land", "info", "canvas", f"WD size {root.get('map_width')}x{root.get('map_height')} clamped to {W}x{H}")
    wl = _clamp(_f(root.get("water_level"), 0.5), 0.0, 1.0)

    groups: dict[str, list] = {g: [] for g in GROUP_ORDER}
    sink = TileSink()
    ctx = _Ctx(root, index, on_missing, report, W, H)
    ctx.fonts = FontRegistry(fonts or [])
    canvas = {"width": W, "height": H, "units": {"name": "mi", "perPixel": 0.5}, "grid": _grid_default()}
    stats: dict[str, Any] = {}

    # --- rasters
    groups["terrain"].append(_layer("land", "land", "Land"))
    mask = image_of(root.get("mask"))
    a = _view(mask) if mask else None
    if a is None:
        report.add("land", "skipped", "mask", "no RGBA8 mask image - the map has no landmass")
    else:
        if (mask[0], mask[1]) != (W, H):
            report.add("land", "info", "mask size", f"mask is {mask[0]}x{mask[1]}, canvas {W}x{H}")
        stats = convert_land(sink, a, wl, W, H, report, progress)
        for ch, idx in (("G", 1), ("B", 2)):
            # cheap: strided sample of the channel
            sub = a[::4, ::4, idx]
            report.unknown[f"mask.{ch}"] = {"max": int(sub.max()), "nonzero_fraction_sampled": round(float(np.count_nonzero(sub)) / sub.size, 6)}
    groups["water"].append(_layer("freshwater", "freshwater", "Freshwater"))

    ground_colour = hex_rgb((root.get("theme") or {}).get("ground_colors", [None])[0], "#7a9a52") \
        if isinstance(root.get("theme"), dict) and (root["theme"].get("ground_colors") or [None])[0] is not None else "#7a9a52"
    gimg = image_of(root.get("ground"))
    g = _view(gimg) if gimg else None
    gid = "colourPaint_wdground"
    n = 0
    if g is not None:
        n = convert_colour(sink, gid, g, W, H, progress, "ground")
        ground_colour = _dominant_colour(g) or ground_colour
    groups["terrain"].append(_layer(gid, "colourPaint", "Ground colour", {"format": "rgba", "target": "land", "colour": ground_colour}))
    if n:
        report.add("ground", "imported", "ground", f"premultiplied RGBA at 1:4 (4x4 box mean); {n} tiles")
    else:
        report.add("ground", "info", "ground", "empty - the Ground colour layer starts blank")

    wimg = image_of(root.get("water_tint"))
    wt = _view(wimg) if wimg else None
    if wt is not None and wt[..., 3].any():
        wid = "colourPaint_wdwater"
        n = convert_colour(sink, wid, wt, W, H, progress, "water_tint")
        groups["terrain"].append(_layer(wid, "colourPaint", "Water colour",
                                        {"format": "rgba", "target": "water", "colour": _dominant_colour(wt) or "#5f8fa8"}))
        report.add("water_tint", "imported", "water_tint", f"premultiplied RGBA at 1:4, target water; {n} tiles (semantics inferred by analogy with ground)")
    else:
        report.add("water_tint", "info", "water_tint", "empty - no layer made")

    # --- vectors
    if progress:
        progress("vectors", 0.0)
    _symbols(ctx, groups)
    regions = _territories(ctx, groups)
    labels = _labels(ctx, groups)
    paths = _paths(ctx, groups)
    overlays = _overlays(ctx, groups, canvas)
    canvas["grid"] = _grid_spec(ctx)
    theme_id, overrides, presets = _theme(ctx)

    # --- unknown / unmapped top-level keys
    unk = report.unknown
    for k in ("water_flip_x", "water_flip_y", "water_offset", "sharpen_labels", "load_default_symbols", "load_default_not_symbols",
              "included_default_packs", "included_packs"):
        if k in root:
            unk[k] = jsonable(root[k])
    if "water_stain" in root:
        unk["water_stain"] = {"value": jsonable(root["water_stain"]), "mapped": "themeOverrides.waterStain (render effect not measured)"}
    if isinstance(root.get("layers"), dict):
        unk["layers.enabled"] = jsonable(root["layers"].get("enabled"))
    for k in sorted(set(map(str, root.keys())) - KNOWN_KEYS):
        unk[k] = jsonable(root[k])
        report.add("theme", "unknown", k, "top-level key this importer does not know")
    if ctx.placeholders:
        unk["placeholder assets"] = ctx.placeholders
    if root.get("included_packs"):
        report.add("symbols", "info", "included_packs", f"custom packs referenced: {jsonable(root['included_packs'])}")

    for c in CATEGORIES:  # every category says something
        if not any(it["category"] == c for it in report.items):
            report.add(c, "info", c, "nothing to import")

    sym = report.counts["symbols"]
    summary = {
        "symbolsMatched": sym["imported"], "symbolsSubstituted": sym["substituted"],
        "symbolsPlaceholder": sym["placeholder"], "symbolsSkipped": sym["skipped"],
        "fontsMatched": ctx.font_counts["matched"], "fontsSubstituted": ctx.font_counts["substituted"],
        "fontsPlaceholder": ctx.font_counts["placeholder"], "fontsSkipped": ctx.font_counts["skipped"],
        "texturesSubstituted": ctx.textures_substituted,
        "territories": len(regions), "labels": len(labels), "paths": len(paths),
        "overlays": len(overlays), "rasterTiles": len(sink.refs),
        "landFraction": stats.get("our_land_fraction"), "theme": theme_id, "themeOverrides": len(overrides),
        "inferred": sum(1 for i in report.items if i["status"] == "inferred"),
        "unknown": sum(1 for i in report.items if i["status"] == "unknown") + len(report.unknown),
        "fontRegistry": "editor-fonts" if ctx.fonts.from_disk else "built-in WD 15",
    }
    wd = {
        "summary": summary,
        "substituted": ctx.substituted,
        "source": {"fileName": file_name, "version": version, "width": jsonable(root.get("map_width")),
                   "height": jsonable(root.get("map_height")), "assetId": None},
        "onMissing": on_missing,
        "counts": report.counts,
        "report": report.items,
        "unknown": unk,
        "stats": {**stats, "container": {k: info[k] for k in ("mode", "uncompressed", "blocks", "footer_magic_ok", "leftover") if k in info},
                  "assetsIndexed": index.rows, "tiles": len(sink.refs), "uniqueTiles": len(sink.tiles)},
    }
    doc: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "mode": "atlas",
        "canvas": canvas,
        "themeId": theme_id,
        "themeOverrides": overrides,
        "background": {"colour": "#9ec2cc"},
        "groups": [{"id": gid_, "layers": groups[gid_], "collapsed": False} for gid_ in GROUP_ORDER],
        "objects": ctx.objects,
        "paths": paths,
        "regions": regions,
        "labels": labels,
        "shapes": [],
        "overlays": overlays,
        "pins": [],
        "walls": [],
        "doors": [],
        "lights": [],
        "raster": {"tileSize": TILE, "scale": RASTER_SCALE, "tiles": sink.refs},
        "raw": {"wonderdraft": wd},
    }
    if presets:
        doc["labelPresets"] = presets
    if progress:
        progress("vectors", 1.0)
    return doc, sink.tiles, wd


# ------------------------------------------------------------------------------ header peek

def peek_size(path: Union[str, os.PathLike]) -> Optional["tuple[int, int]"]:
    """(map_width, map_height) from the first block only - cheap enough for a folder listing.
    None when the file isn't a readable WD map."""
    import struct

    from .variant import VariantReader

    try:
        with open(path, "rb") as fh:
            head = fh.read(16)
            if head[:4] != b"GCPF":
                return None
            _mode, block, total = struct.unpack_from("<III", head, 4)
            nblocks = (total + block - 1) // block if total and block else 0
            first = fh.read(4 * nblocks)
            if not nblocks or len(first) < 4:
                return None
            (csize,) = struct.unpack_from("<I", first, 0)
            chunk = fh.read(csize)
        info, buf = read_gcpf(head + first + chunk + b"\0" * 0, max_bytes=block)
        r = VariantReader(buf, 4)
        headv = r.u32()
        if headv & 0xFFFF != 18:  # DICTIONARY
            return None
        n = r.u32() & 0x7FFFFFFF
        found = {}
        for _ in range(min(n, 8)):
            k = r.read()
            v = r.read()
            if k in ("map_width", "map_height"):
                found[k] = v
            if len(found) == 2:
                return int(round(found["map_width"])), int(round(found["map_height"]))
    except Exception:  # noqa: BLE001 - a listing never fails on one bad file
        return None
    return None
