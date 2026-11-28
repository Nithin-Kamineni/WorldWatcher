"""Grid calibration for battle-map library maps, read from the image titles (ML2).

Pure stdlib, no app imports: Database/Maintainance/scripts/seed_map_library.py loads this
file by path, the same way it loads services/slugs.py.

Many source titles state the map's size in squares - "Mine Entrance [24x34]",
"Forest Path (30x30)", "[OC] Valkharana sacred place [54X106]". That is enough to calibrate
the grid without looking at the pixels.

How the client draws a grid decides what has to be stored. `maps.grid_size` is in raw
STAGE pixels, and the grid's lines sit at multiples of it from the stage origin. The
background is contain-fitted into the floor's pinned canvas (`raw_data.authoredStage`,
see utils/mapFit.ts), so a grid lines up with the squares printed on the image only when:

  * the image's top-left corner is at stage (0, 0) - the authored canvas has exactly the
    image's aspect ratio, so the contain-fit leaves no letterbox offset; and
  * one image cell is `grid_size` stage pixels - the fit scale is grid_size / cell_px.

So a calibrated floor gets authoredStage = image size x (grid_size / cell_px), with that
scale pinned as `fitScale` so rounding the canvas size cannot nudge it. `grid_size` is one
value per map, which is why every floor carries its own canvas: a day/night variant saved at
a different resolution just gets a different scale for the same grid.
"""
from __future__ import annotations

import re
from typing import Iterable, Optional

# "[24x34]", "(30x30)", "[54X106]", "[26 × 50]". Bracketed, and at most 3 digits a side, so a
# pixel size like "(4800x7000)" in a filename is not mistaken for squares.
_DIMS_RE = re.compile(r"[\[(]\s*(\d{1,3})\s*[xX×]\s*(\d{1,3})\s*[\])]")

# A square narrower than this many image pixels is not a battle-map square; the title meant
# something else.
MIN_CELL_PX = 16.0
# How far apart the horizontal and vertical cell sizes may be (relative) before the stated
# size is judged not to describe this image.
CELL_TOLERANCE = 0.05
# Floors of one map whose aspect ratios agree this closely are the same layout at another
# resolution (day/night variants), so they inherit a sibling's square count.
ASPECT_TOLERANCE = 0.01
# Rough long edge, in stage pixels, of a calibrated floor's authored canvas - about what an
# uncalibrated floor gets from a typical window - so tokens, labels and strokes keep their
# usual proportions. grid_size is clamped to the client's slider range (types/map.ts).
TARGET_STAGE_LONG_EDGE = 1600
GRID_SIZE_MIN = 5
GRID_SIZE_MAX = 50


def parse_cell_dims(text: Optional[str]) -> list[tuple[int, int]]:
    """Every "[A x B]" square count in a title, in order. A title can name several areas
    ("Graveyard [30x44] & Crypt [26x34]"); fit_cells picks the one that matches the image."""
    if not text:
        return []
    out = []
    for a, b in _DIMS_RE.findall(text):
        dims = (int(a), int(b))
        if dims[0] > 0 and dims[1] > 0 and dims not in out:
            out.append(dims)
    return out


def fit_cells(
    width: int, height: int, candidates: Iterable[tuple[int, int]], tolerance: float = CELL_TOLERANCE
) -> Optional[tuple[int, int, float]]:
    """(cols, rows, cell_px) for the candidate that best describes a width x height image, or None.

    Titles are not consistent about order ("[52x24]" on a portrait image), so both
    orientations are tried; the right one makes the horizontal and vertical cell sizes agree.
    cell_px is their mean, which halves the drift on an image whose grid is not perfectly
    square in pixels."""
    if not width or not height or width <= 0 or height <= 0:
        return None
    best: Optional[tuple[float, int, int, float]] = None
    for a, b in candidates:
        for cols, rows in ((a, b), (b, a)):
            cx, cy = width / cols, height / rows
            mismatch = abs(cx - cy) / max(cx, cy)
            cell = (cx + cy) / 2
            if mismatch <= tolerance and cell >= MIN_CELL_PX and (best is None or mismatch < best[0]):
                best = (mismatch, cols, rows, cell)
    return None if best is None else (best[1], best[2], best[3])


def grid_size_for(cols: int, rows: int) -> int:
    """Stage pixels per square, chosen so the authored canvas is about TARGET_STAGE_LONG_EDGE."""
    size = round(TARGET_STAGE_LONG_EDGE / max(cols, rows, 1))
    return max(GRID_SIZE_MIN, min(GRID_SIZE_MAX, size))


def plan_map_grid(floors: list[dict]) -> Optional[dict]:
    """The grid calibration for one library map, or None when no title states a usable size.

    `floors` are manifest floor dicts (width, height, title). Returns
    {"grid_size": int, "cells": (cols, rows), "floors": [authoredStage dict | None, ...]}
    with one entry per floor in order; None means that floor could not be calibrated (its
    grid will not line up with its image, but nothing else changes)."""
    fitted: list[Optional[tuple[int, int, float]]] = [
        fit_cells(f.get("width") or 0, f.get("height") or 0, parse_cell_dims(f.get("title"))) for f in floors
    ]
    known = [(f, fit) for f, fit in zip(floors, fitted) if fit]
    if not known:
        return None

    # Uncalibrated floors borrow the square count of a sibling with the same shape.
    for i, f in enumerate(floors):
        if fitted[i] or not f.get("width") or not f.get("height"):
            continue
        aspect = f["width"] / f["height"]
        for g, fit in known:
            g_aspect = g["width"] / g["height"]
            if abs(aspect - g_aspect) / g_aspect <= ASPECT_TOLERANCE:
                fitted[i] = fit_cells(f["width"], f["height"], [(fit[0], fit[1])], tolerance=1.0)
                break

    cols, rows, _ = known[0][1]
    grid = grid_size_for(cols, rows)
    stages: list[Optional[dict]] = []
    for f, fit in zip(floors, fitted):
        if not fit:
            stages.append(None)
            continue
        scale = grid / fit[2]
        stages.append({
            "width": round(f["width"] * scale, 3),
            "height": round(f["height"] * scale, 3),
            "fitScale": round(scale, 6),
        })
    return {"grid_size": grid, "cells": (cols, rows), "floors": stages}
