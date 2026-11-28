"""Sprite-atlas packing primitives for step 9 (Plan/05 §4.1). Pure Pillow, no numpy.

* ``MaxRects``   - the MaxRects bin packer (Jukka Jylanki's "best short side fit"), no
                   rotation: a rotated stamp would need the client to un-rotate it.
* ``pack_pages`` - pack (key, w, h) items onto as few pages <= max_size as it can, each frame
                   reserving ``pad`` px on every side. A set that fits one page gets the
                   smallest square-ish page it fits; one that overflows fills full pages first.
* ``compose_page`` - paste the images and **extrude** each one's edge pixels into its
                   padding, so bilinear filtering / mipmap levels sample the sprite's own edge
                   colour instead of a neighbour (or transparent black) at the frame border.
* ``trim``       - crop to the alpha bounding box; the offset goes into the frame JSON.

Coordinates returned are always the sprite's top-left *inside* its padding.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

from PIL import Image


@dataclass
class Rect:
    x: int
    y: int
    w: int
    h: int

    @property
    def right(self) -> int:
        return self.x + self.w

    @property
    def bottom(self) -> int:
        return self.y + self.h

    def intersects(self, o: "Rect") -> bool:
        return self.x < o.right and o.x < self.right and self.y < o.bottom and o.y < self.bottom

    def contains(self, o: "Rect") -> bool:
        return self.x <= o.x and self.y <= o.y and self.right >= o.right and self.bottom >= o.bottom


class MaxRects:
    """One bin. ``insert`` returns the top-left of the placed rect, or None if it does not fit."""

    def __init__(self, width: int, height: int):
        self.width, self.height = width, height
        self.free: List[Rect] = [Rect(0, 0, width, height)]
        self.used: List[Rect] = []

    def _find(self, w: int, h: int) -> Optional[Rect]:
        best, best_short, best_long = None, math.inf, math.inf
        for f in self.free:
            if w <= f.w and h <= f.h:
                lw, lh = f.w - w, f.h - h
                short, long_ = min(lw, lh), max(lw, lh)
                if short < best_short or (short == best_short and long_ < best_long):
                    best, best_short, best_long = Rect(f.x, f.y, w, h), short, long_
        return best

    def insert(self, w: int, h: int) -> Optional[Tuple[int, int]]:
        node = self._find(w, h)
        if node is None:
            return None
        new_free: List[Rect] = []
        for f in self.free:
            if not f.intersects(node):
                new_free.append(f)
                continue
            # Split f around node into up to four maximal free rects.
            if node.x > f.x:
                new_free.append(Rect(f.x, f.y, node.x - f.x, f.h))
            if node.right < f.right:
                new_free.append(Rect(node.right, f.y, f.right - node.right, f.h))
            if node.y > f.y:
                new_free.append(Rect(f.x, f.y, f.w, node.y - f.y))
            if node.bottom < f.bottom:
                new_free.append(Rect(f.x, node.bottom, f.w, f.bottom - node.bottom))
        # Prune free rects contained in another one.
        pruned: List[Rect] = []
        for i, a in enumerate(new_free):
            if any(j != i and b.contains(a) and (not a.contains(b) or j < i) for j, b in enumerate(new_free)):
                continue
            pruned.append(a)
        self.free = pruned
        self.used.append(node)
        return node.x, node.y


@dataclass
class Page:
    width: int
    height: int
    placements: Dict[str, Tuple[int, int]] = field(default_factory=dict)  # key -> sprite top-left


class PackError(ValueError):
    pass


def _order(items: Sequence[Tuple[str, int, int]], pad: int):
    # Biggest first (by longer side, then area) is what MaxRects-BSSF packs best; key as a
    # tie-break keeps the output deterministic.
    return sorted(items, key=lambda t: (-max(t[1], t[2]), -(t[1] * t[2]), t[0]))


def _try_pack(items, width: int, height: int, pad: int) -> Optional[Dict[str, Tuple[int, int]]]:
    bin_ = MaxRects(width, height)
    out = {}
    for key, w, h in items:
        pos = bin_.insert(w + 2 * pad, h + 2 * pad)
        if pos is None:
            return None
        out[key] = (pos[0] + pad, pos[1] + pad)
    return out


def _crop_extent(placements, sizes, pad: int) -> Tuple[int, int]:
    w = max(placements[k][0] + sizes[k][0] + pad for k in placements)
    h = max(placements[k][1] + sizes[k][1] + pad for k in placements)
    return w, h


def _smallest_single_page(items, max_size: int, pad: int, step: int = 8):
    """Smallest square side (multiple of ``step``) that packs everything, then cropped."""
    area = sum((w + 2 * pad) * (h + 2 * pad) for _, w, h in items)
    longest = max(max(w, h) + 2 * pad for _, w, h in items)
    lo = max(longest, int(math.ceil(math.sqrt(area))))
    lo = int(math.ceil(lo / step) * step)
    if lo > max_size:
        return None
    hit = _try_pack(items, max_size, max_size, pad)
    if hit is None:
        return None
    best_side, best = max_size, hit
    lo_i, hi_i = lo // step, max_size // step  # binary search over the side length
    while lo_i <= hi_i:
        mid = (lo_i + hi_i) // 2
        side = min(mid * step, max_size)
        got = _try_pack(items, side, side, pad)
        if got is not None:
            best_side, best = side, got
            hi_i = mid - 1
        else:
            lo_i = mid + 1
    return best


def pack_pages(items: Iterable[Tuple[str, int, int]], max_size: int = 4096, pad: int = 2) -> List[Page]:
    """Pack ``(key, w, h)`` items. Every item lands on exactly one page; pages never exceed
    ``max_size`` and are cropped to what they use (power-of-two is not required)."""
    items = _order(list(items), pad)
    if not items:
        return []
    sizes = {k: (w, h) for k, w, h in items}
    if len(sizes) != len(items):
        raise PackError("duplicate keys")
    for k, w, h in items:
        if w <= 0 or h <= 0:
            raise PackError(f"{k}: empty size {w}x{h}")
        if w + 2 * pad > max_size or h + 2 * pad > max_size:
            raise PackError(f"{k}: {w}x{h} + padding does not fit a {max_size}px page")

    single = _smallest_single_page(items, max_size, pad)
    if single is not None:
        w, h = _crop_extent(single, sizes, pad)
        return [Page(w, h, single)]

    # Overflow: fill full-size pages greedily, then shrink the last one.
    pages: List[Dict[str, Tuple[int, int]]] = []
    remaining = items
    while remaining:
        bin_ = MaxRects(max_size, max_size)
        placed, rest = {}, []
        for key, w, h in remaining:
            pos = bin_.insert(w + 2 * pad, h + 2 * pad)
            if pos is None:
                rest.append((key, w, h))
            else:
                placed[key] = (pos[0] + pad, pos[1] + pad)
        if not placed:  # cannot happen after the size check above
            raise PackError("no progress packing a page")
        pages.append(placed)
        remaining = rest
    last_items = [(k, *sizes[k]) for k in pages[-1]]
    shrunk = _smallest_single_page(_order(last_items, pad), max_size, pad)
    if shrunk is not None:
        pages[-1] = shrunk
    return [Page(*_crop_extent(p, sizes, pad), p) for p in pages]


def trim(img: Image.Image) -> Tuple[Image.Image, int, int]:
    """Crop RGBA ``img`` to its alpha bounding box. Returns (cropped, x offset, y offset).
    A fully transparent image is kept whole (there is nothing to anchor a crop to)."""
    bbox = img.getchannel("A").getbbox()
    if bbox is None or bbox == (0, 0, img.width, img.height):
        return img, 0, 0
    return img.crop(bbox), bbox[0], bbox[1]


def paste_extruded(page: Image.Image, img: Image.Image, x: int, y: int, pad: int) -> None:
    """Paste ``img`` at (x, y) and repeat its outermost pixels ``pad`` px outward."""
    page.paste(img, (x, y))
    if pad <= 0:
        return
    w, h = img.size
    page.paste(img.crop((0, 0, w, 1)).resize((w, pad), Image.NEAREST), (x, y - pad))
    page.paste(img.crop((0, h - 1, w, h)).resize((w, pad), Image.NEAREST), (x, y + h))
    page.paste(img.crop((0, 0, 1, h)).resize((pad, h), Image.NEAREST), (x - pad, y))
    page.paste(img.crop((w - 1, 0, w, h)).resize((pad, h), Image.NEAREST), (x + w, y))
    for cx, cy, px, py in ((0, 0, x - pad, y - pad), (w - 1, 0, x + w, y - pad),
                           (0, h - 1, x - pad, y + h), (w - 1, h - 1, x + w, y + h)):
        page.paste(img.crop((cx, cy, cx + 1, cy + 1)).resize((pad, pad), Image.NEAREST), (px, py))


def compose_page(page: Page, images: Dict[str, Image.Image], pad: int) -> Image.Image:
    out = Image.new("RGBA", (page.width, page.height), (0, 0, 0, 0))
    for key, (x, y) in page.placements.items():
        paste_extruded(out, images[key], x, y, pad)
    return out


def page_fill(page: Page, sizes: Dict[str, Tuple[int, int]]) -> float:
    """Sprite pixels (unpadded) / page pixels."""
    used = sum(sizes[k][0] * sizes[k][1] for k in page.placements)
    return used / float(page.width * page.height)


def check_layout(pages: Sequence[Page], sizes: Dict[str, Tuple[int, int]], pad: int, max_size: int) -> List[str]:
    """Problems with a packing: padded rects overlapping or leaving the page, oversize pages,
    keys missing or placed twice. Empty list == valid."""
    problems = []
    seen = set()
    for pi, p in enumerate(pages):
        if p.width > max_size or p.height > max_size:
            problems.append(f"page {pi} is {p.width}x{p.height} > {max_size}")
        rects = []
        for k, (x, y) in p.placements.items():
            if k in seen:
                problems.append(f"{k} placed twice")
            seen.add(k)
            w, h = sizes[k]
            r = Rect(x - pad, y - pad, w + 2 * pad, h + 2 * pad)
            if r.x < 0 or r.y < 0 or r.right > p.width or r.bottom > p.height:
                problems.append(f"{k} padded rect {r} leaves page {pi} ({p.width}x{p.height})")
            rects.append((k, r))
        rects.sort(key=lambda t: t[1].x)
        for i, (ka, a) in enumerate(rects):  # sweep on x
            for kb, b in rects[i + 1:]:
                if b.x >= a.right:
                    break
                if a.intersects(b):
                    problems.append(f"{ka} overlaps {kb} on page {pi}")
    missing = set(sizes) - seen
    if missing:
        problems.append(f"{len(missing)} keys not placed: {sorted(missing)[:5]}")
    return problems
