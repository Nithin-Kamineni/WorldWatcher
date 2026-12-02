"""THE player-visibility filter for atlas documents (map editor Phase 8, Plan Q4).

A line-for-line mirror of the client's `editor/core/atlas/visibility.ts` `playerDocument`. Both
run the SAME cases (`Client/src/editor/core/atlas/playerFilter.cases.json`: vitest and
tests/test_atlas.py), so they cannot drift. Every player-facing endpoint passes the document
through `player_document` - the UI hiding something is never the only guard.

Rules (decided 2026-11-29):
 1. A GM-only LAYER is gone with everything on it: stamps, paths, shapes, territories, labels,
    overlays, pins (a GM-only pin group is a GM-only `pins` layer) and raster tiles (every
    sub-store: `<layer>~m<i>`).
 2. A GM-only PIN is gone; a pin linked to a NOTE is gone (notes are DM content).
 3. A GM-only TERRITORY (secret faction) keeps its shape but loses `factionId` and `name`.
 4. Trace images (overlay kind 'trace') are gone.
 5. `raw` (import reports, unknown parts) is gone.
 6. The `gmOnly` flags themselves are dropped from what remains.
 7. (Phase 7) walls, doors and lights are emptied: battle data reaches players only through
    services/floor_visibility.py.
 8. (Plan/10 GLB2) The UNEXPLORED layer is always kept (its tiles too), even if flagged GM-only.
    When the document has one and `is_unexplored(x, y)` is passed (image px -> under the
    blackout?), pins and labels whose anchor is under it are dropped, and territories (detail-map
    links included) ENTIRELY under it (`polygon_fully_unexplored`). Without the layer the sampler
    is ignored. services/unexplored_mask.py builds the sampler from the layer's tiles on disk.
 9. (Plan 12 S6) `people` (the people stage's record: why each town is here, kingdoms' facts,
    landmark names) is GM content and is gone whole. Pin `tier` and a pins layer's
    `showFromTier` are view choices, not visibility: they pass through untouched.

Works on the raw JSON dict (missing collections are treated as empty) and never mutates it.
"""
from typing import Any, Callable, Optional

VECTOR_COLLECTIONS = ("paths", "shapes", "labels", "overlays", "regions", "pins")
RASTER_SUB_SEPARATOR = "~"
#: Interior samples per bbox side for `polygon_fully_unexplored` (== client COVER_GRID).
COVER_GRID = 8

Sampler = Callable[[float, float], bool]


def point_in_flat_polygon(pts: list, x: float, y: float) -> bool:
    """Even-odd rule over flat [x0, y0, x1, y1, ...] (== client pointInFlatPolygon)."""
    inside = False
    n = len(pts) // 2
    j = n - 1
    for i in range(n):
        xi, yi = float(pts[i * 2]), float(pts[i * 2 + 1])
        xj, yj = float(pts[j * 2]), float(pts[j * 2 + 1])
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def polygon_fully_unexplored(pts: Any, is_unexplored: Sampler) -> bool:
    """Every vertex and every COVER_GRID² bbox cell centre inside the polygon is unexplored."""
    if not isinstance(pts, list) or len(pts) < 2:
        return False
    try:
        flat = [float(v) for v in pts]
    except (TypeError, ValueError):
        return False
    xs = flat[0:len(flat) - (len(flat) % 2):2]
    ys = flat[1::2]
    for x, y in zip(xs, ys):
        if not is_unexplored(x, y):
            return False
    if len(flat) < 6:
        return True
    min_x, max_x, min_y, max_y = min(xs), max(xs), min(ys), max(ys)
    w = (max_x - min_x) / COVER_GRID
    h = (max_y - min_y) / COVER_GRID
    for j in range(COVER_GRID):
        y = min_y + (j + 0.5) * h
        for i in range(COVER_GRID):
            x = min_x + (i + 0.5) * w
            if point_in_flat_polygon(flat, x, y) and not is_unexplored(x, y):
                return False
    return True


def has_unexplored_layer(doc: dict[str, Any]) -> bool:
    return any(
        isinstance(layer, dict) and layer.get("kind") == "unexplored"
        for g in doc.get("groups") or []
        for layer in (g or {}).get("layers") or []
    )


def _raster_owner(raster_id: str) -> str:
    i = raster_id.find(RASTER_SUB_SEPARATOR)
    return raster_id if i < 0 else raster_id[:i]


def gm_only_layer_ids(doc: dict[str, Any]) -> set[str]:
    out: set[str] = set()
    for g in doc.get("groups") or []:
        for layer in (g or {}).get("layers") or []:
            if isinstance(layer, dict) and layer.get("gmOnly") is True and layer.get("kind") != "unexplored" and isinstance(layer.get("id"), str):
                out.add(layer["id"])
    return out


def _layer_ids(doc: dict[str, Any]) -> set[str]:
    return {
        layer["id"]
        for g in doc.get("groups") or []
        for layer in (g or {}).get("layers") or []
        if isinstance(layer, dict) and isinstance(layer.get("id"), str)
    }


def is_pin_player_visible(pin: dict[str, Any], gm_layers: set[str], all_layers: set[str]) -> bool:
    layer = pin.get("layer")
    if layer not in all_layers or layer in gm_layers:
        return False
    if pin.get("gmOnly") is True:
        return False
    link = pin.get("link")
    if isinstance(link, dict) and link.get("type") == "note":
        return False
    return True


def _without(d: dict[str, Any], *keys: str) -> dict[str, Any]:
    return {k: v for k, v in d.items() if k not in keys}


def _num(v: Any) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def player_document(doc: dict[str, Any], is_unexplored: Optional[Sampler] = None) -> dict[str, Any]:
    gm = gm_only_layer_ids(doc)
    all_layers = _layer_ids(doc)
    # Rule 8: the sampler applies only with an Unexplored layer.
    under = is_unexplored if is_unexplored is not None and has_unexplored_layer(doc) else None

    def keep(it: Any) -> bool:
        return isinstance(it, dict) and it.get("layer") not in gm

    def visible_point(it: dict[str, Any]) -> bool:
        if under is None:
            return True
        x, y = _num(it.get("x")), _num(it.get("y"))
        return x is None or y is None or not under(x, y)

    out = _without(doc, "raw", "people", "magic", "city")
    out["groups"] = [
        {
            **g,
            "layers": [
                {**layer, "gmOnly": False}
                for layer in (g.get("layers") or [])
                if isinstance(layer, dict) and (layer.get("gmOnly") is not True or layer.get("kind") == "unexplored")
            ],
        }
        for g in (doc.get("groups") or [])
        if isinstance(g, dict)
    ]
    out["objects"] = {k: v for k, v in (doc.get("objects") or {}).items() if k not in gm}
    for coll in ("paths", "shapes"):
        out[coll] = [it for it in (doc.get(coll) or []) if keep(it)]
    out["labels"] = [it for it in (doc.get("labels") or []) if keep(it) and visible_point(it)]
    out["overlays"] = [it for it in (doc.get("overlays") or []) if keep(it) and it.get("kind") != "trace"]

    regions = []
    for r in doc.get("regions") or []:
        if not keep(r):
            continue
        if under is not None and polygon_fully_unexplored(r.get("points"), under):
            continue
        regions.append(_without(r, "gmOnly", "factionId", "name") if r.get("gmOnly") is True else _without(r, "gmOnly"))
    out["regions"] = regions

    out["pins"] = [
        _without(p, "gmOnly")
        for p in (doc.get("pins") or [])
        if isinstance(p, dict) and is_pin_player_visible(p, gm, all_layers) and visible_point(p)
    ]
    # Phase 7: battle data never rides in a player DOCUMENT - players get a floor's walls, doors
    # and lights only through services/floor_visibility.py (secret doors, GM-only lights).
    out["walls"], out["doors"], out["lights"] = [], [], []

    raster = doc.get("raster") or {}
    out["raster"] = {
        **raster,
        "tiles": [t for t in (raster.get("tiles") or []) if isinstance(t, dict) and _raster_owner(str(t.get("layer", ""))) not in gm],
    }
    return out


def unexplored_hidden_counts(doc: dict[str, Any], is_unexplored: Optional[Sampler]) -> dict[str, int]:
    """Plan/10 GLB-S3, GM ONLY: how many pins, labels and territories rule 8 takes from players -
    what the player read keeps WITHOUT the blackout minus what it keeps WITH it. Both sides run
    `player_document` itself, so a GM-only pin under the blackout is not counted (it was never
    the players' to lose) and the numbers can never disagree with what players get. Never put
    the result in a player-facing read: the count alone tells a player something is there."""
    if is_unexplored is None or not has_unexplored_layer(doc):
        return {"pins": 0, "labels": 0, "territories": 0}
    base = player_document(doc)
    under = player_document(doc, is_unexplored)
    return {
        "pins": len(base["pins"]) - len(under["pins"]),
        "labels": len(base["labels"]) - len(under["labels"]),
        "territories": len(base["regions"]) - len(under["regions"]),
    }


def rect_fully_unexplored(rect: Any, is_unexplored: Optional[Sampler]) -> bool:
    """Plan/10 GLB8: a detail map's `parent.rect` ({x, y, width, height}, parent image px) lies
    entirely under the parent's blackout - the same rule 8 applies to a territory's detail link.
    No sampler / no usable rect = not hidden."""
    if is_unexplored is None or not isinstance(rect, dict):
        return False
    vals = [_num(rect.get(k)) for k in ("x", "y", "width", "height")]
    if any(v is None for v in vals):
        return False
    x, y, w, h = vals  # type: ignore[misc]
    return polygon_fully_unexplored([x, y, x + w, y, x + w, y + h, x, y + h], is_unexplored)
