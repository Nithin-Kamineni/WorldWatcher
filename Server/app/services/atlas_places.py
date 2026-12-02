"""World-wide place search for the Atlas page (Plan 12 S9, F14): `GET /atlas/worlds/{id}/places`.

A search has to look inside EVERY atlas map of the world (all levels), and a document can hold
tens of thousands of items, so each map's searchable part is extracted ONCE into a small
`PlaceIndex` - labels, named territories, linked pins, its parent rect - and kept in an
in-process LRU keyed by (project id, revision, player). A save bumps the revision, so a stale
index is never served; the router only loads documents on a miss.

Player indexes are built from THE player filter's output (`player_document` with the Unexplored
sampler from the tiles on disk, exactly like `/view?player=true`), so GM-only layers, GM-only
pins, note-linked pins, secret territory names and anything under the blackout are never even in
the index. They also carry the blackout itself (bit-packed), so the router can drop detail maps
`/children?player=true` would drop (`rect_fully_unexplored`) without loading the parent again.

Pins never store names (Phase 8): the index keeps each pin's `link`, and the router matches it
against entities found by name, then reads the live name through `resolve_links`.
"""
from __future__ import annotations

import math
import threading
import uuid
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

import numpy as np

from app.services import unexplored_mask
from app.services.atlas_visibility import player_document

REGION_LEVEL_NAMES = {"kingdom": "Kingdom", "province": "Province", "city": "City"}


@dataclass(frozen=True)
class LabelEntry:
    id: str
    text: str
    x: float
    y: float
    subtitle: str


@dataclass(frozen=True)
class RegionEntry:
    id: str
    name: str
    x: Optional[float]
    y: Optional[float]
    subtitle: str


@dataclass(frozen=True)
class PinEntry:
    id: str
    link_type: str
    link_id: str  # lower-case
    x: float
    y: float
    group: str


@dataclass
class PlaceIndex:
    labels: list[LabelEntry] = field(default_factory=list)
    regions: list[RegionEntry] = field(default_factory=list)
    pins: list[PinEntry] = field(default_factory=list)
    #: document.parent.rect (this map's crop on its parent), or None.
    parent_rect: Optional[dict] = None
    #: Player indexes only: the blackout as packed bits (np.packbits along x) + its scale, or None
    #: when nothing is hidden. Exact (same threshold as unexplored_mask.sampler).
    hidden_bits: Optional[np.ndarray] = None
    hidden_scale: float = 0.0
    hidden_w: int = 0

    def hidden_sampler(self) -> Optional[Callable[[float, float], bool]]:
        bits = self.hidden_bits
        if bits is None:
            return None
        s, mw, mh = self.hidden_scale, self.hidden_w, bits.shape[0]

        def is_unexplored(x: float, y: float) -> bool:
            mx, my = math.floor(x * s), math.floor(y * s)
            if mx < 0 or my < 0 or mx >= mw or my >= mh:
                return False
            return bool((int(bits[my, mx >> 3]) >> (7 - (mx & 7))) & 1)

        return is_unexplored


def _num(v: Any) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def parent_rect(doc: dict[str, Any]) -> Optional[dict]:
    """document.parent.rect as floats, or None (malformed / top-level)."""
    parent = doc.get("parent") if isinstance(doc, dict) else None
    rect = parent.get("rect") if isinstance(parent, dict) else None
    if isinstance(rect, dict) and all(_num(rect.get(k)) is not None for k in ("x", "y", "width", "height")):
        return {k: float(rect[k]) for k in ("x", "y", "width", "height")}
    return None


def label_subtitle(layer_name: str) -> str:
    """"Town names" -> "Town", "Realm labels" -> "Realm"; a plain "Labels" layer -> "Label"."""
    name = (layer_name or "").strip()
    low = name.lower()
    for suffix in (" names", " labels"):
        if low.endswith(suffix) and len(name) > len(suffix):
            return name[: -len(suffix)]
    if low in ("", "labels", "names", "label"):
        return "Label"
    return name


def polygon_centroid(pts: Any) -> tuple[Optional[float], Optional[float]]:
    """Area centroid of a flat [x0, y0, x1, y1, ...] polygon; the vertex mean when degenerate."""
    if not isinstance(pts, list) or len(pts) < 2:
        return None, None
    try:
        flat = [float(v) for v in pts[: len(pts) - (len(pts) % 2)]]
    except (TypeError, ValueError):
        return None, None
    xs, ys = flat[0::2], flat[1::2]
    n = len(xs)
    a = cx = cy = 0.0
    for i in range(n):
        j = (i + 1) % n
        cross = xs[i] * ys[j] - xs[j] * ys[i]
        a += cross
        cx += (xs[i] + xs[j]) * cross
        cy += (ys[i] + ys[j]) * cross
    if abs(a) < 1e-9:
        return sum(xs) / n, sum(ys) / n
    return cx / (3 * a), cy / (3 * a)


def _layer_names(doc: dict[str, Any]) -> dict[str, str]:
    return {
        layer["id"]: str(layer.get("name") or "")
        for g in doc.get("groups") or []
        for layer in (g or {}).get("layers") or []
        if isinstance(layer, dict) and isinstance(layer.get("id"), str)
    }


def extract(doc: dict[str, Any]) -> PlaceIndex:
    """The searchable part of an (already filtered, for players) document."""
    names = _layer_names(doc)
    idx = PlaceIndex(parent_rect=parent_rect(doc))
    for it in doc.get("labels") or []:
        if not isinstance(it, dict) or not isinstance(it.get("text"), str):
            continue
        text = " ".join(it["text"].split())
        x, y = _num(it.get("x")), _num(it.get("y"))
        if text and x is not None and y is not None and isinstance(it.get("id"), str):
            idx.labels.append(LabelEntry(it["id"], text, x, y, label_subtitle(names.get(it.get("layer"), ""))))
    for r in doc.get("regions") or []:
        if not isinstance(r, dict) or not isinstance(r.get("name"), str) or not isinstance(r.get("id"), str):
            continue
        name = " ".join(r["name"].split())
        if not name:
            continue
        cx, cy = polygon_centroid(r.get("points"))
        idx.regions.append(RegionEntry(r["id"], name, cx, cy, REGION_LEVEL_NAMES.get(r.get("level"), "Territory")))
    for p in doc.get("pins") or []:
        if not isinstance(p, dict) or not isinstance(p.get("id"), str):
            continue
        link = p.get("link")
        x, y = _num(p.get("x")), _num(p.get("y"))
        if isinstance(link, dict) and isinstance(link.get("type"), str) and link.get("id") is not None and x is not None and y is not None:
            idx.pins.append(PinEntry(p["id"], link["type"], str(link["id"]).lower(), x, y, names.get(p.get("layer"), "")))
    return idx


def build_index(project_id: uuid.UUID, doc: dict[str, Any], player: bool) -> PlaceIndex:
    """One project's index. Blocking (reads the Unexplored tiles on player reads): run it in a
    thread from async code."""
    doc = doc if isinstance(doc, dict) else {}
    if not player:
        return extract(doc)
    mask = unexplored_mask.load_mask(project_id, doc) if unexplored_mask.unexplored_layer(doc) else None
    idx = extract(player_document(doc, unexplored_mask.sampler(mask)))
    idx.parent_rect = parent_rect(doc)
    if mask is not None:
        hidden = mask.data >= unexplored_mask.UNEXPLORED_THRESHOLD
        if hidden.any():
            idx.hidden_bits = np.packbits(hidden, axis=1)
            idx.hidden_scale = mask.scale
            idx.hidden_w = int(hidden.shape[1])
    return idx


_CACHE: "OrderedDict[tuple[str, int, bool], PlaceIndex]" = OrderedDict()
_CACHE_MAX = 64
_LOCK = threading.Lock()


def cached(project_id: uuid.UUID, revision: int, player: bool) -> Optional[PlaceIndex]:
    key = (str(project_id), int(revision), bool(player))
    with _LOCK:
        hit = _CACHE.get(key)
        if hit is not None:
            _CACHE.move_to_end(key)
        return hit


def store(project_id: uuid.UUID, revision: int, player: bool, idx: PlaceIndex) -> None:
    key = (str(project_id), int(revision), bool(player))
    with _LOCK:
        _CACHE[key] = idx
        _CACHE.move_to_end(key)
        while len(_CACHE) > _CACHE_MAX:
            _CACHE.popitem(last=False)


def clear_cache() -> None:
    with _LOCK:
        _CACHE.clear()
