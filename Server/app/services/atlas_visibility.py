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

Works on the raw JSON dict (missing collections are treated as empty) and never mutates it.
"""
from typing import Any

VECTOR_COLLECTIONS = ("paths", "shapes", "labels", "overlays", "regions", "pins")
RASTER_SUB_SEPARATOR = "~"


def _raster_owner(raster_id: str) -> str:
    i = raster_id.find(RASTER_SUB_SEPARATOR)
    return raster_id if i < 0 else raster_id[:i]


def gm_only_layer_ids(doc: dict[str, Any]) -> set[str]:
    out: set[str] = set()
    for g in doc.get("groups") or []:
        for layer in (g or {}).get("layers") or []:
            if isinstance(layer, dict) and layer.get("gmOnly") is True and isinstance(layer.get("id"), str):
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


def player_document(doc: dict[str, Any]) -> dict[str, Any]:
    gm = gm_only_layer_ids(doc)
    all_layers = _layer_ids(doc)

    def keep(it: Any) -> bool:
        return isinstance(it, dict) and it.get("layer") not in gm

    out = _without(doc, "raw")
    out["groups"] = [
        {
            **g,
            "layers": [
                {**layer, "gmOnly": False}
                for layer in (g.get("layers") or [])
                if isinstance(layer, dict) and layer.get("gmOnly") is not True
            ],
        }
        for g in (doc.get("groups") or [])
        if isinstance(g, dict)
    ]
    out["objects"] = {k: v for k, v in (doc.get("objects") or {}).items() if k not in gm}
    for coll in ("paths", "shapes", "labels"):
        out[coll] = [it for it in (doc.get(coll) or []) if keep(it)]
    out["overlays"] = [it for it in (doc.get("overlays") or []) if keep(it) and it.get("kind") != "trace"]

    regions = []
    for r in doc.get("regions") or []:
        if not keep(r):
            continue
        regions.append(_without(r, "gmOnly", "factionId", "name") if r.get("gmOnly") is True else _without(r, "gmOnly"))
    out["regions"] = regions

    out["pins"] = [_without(p, "gmOnly") for p in (doc.get("pins") or []) if isinstance(p, dict) and is_pin_player_visible(p, gm, all_layers)]
    # Phase 7: battle data never rides in a player DOCUMENT - players get a floor's walls, doors
    # and lights only through services/floor_visibility.py (secret doors, GM-only lights).
    out["walls"], out["doors"], out["lights"] = [], [], []

    raster = doc.get("raster") or {}
    out["raster"] = {
        **raster,
        "tiles": [t for t in (raster.get("tiles") or []) if isinstance(t, dict) and _raster_owner(str(t.get("layer", ""))) not in gm],
    }
    return out
