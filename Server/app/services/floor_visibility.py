"""THE player filter for a play-map floor's walls, doors and lights (map editor Phase 7; PV10).

A line-for-line mirror of the client's `editor/core/battle/floorVisibility.ts` `playerFloor`.
Both run the SAME cases (`Client/src/editor/core/battle/floorFilter.cases.json`: vitest and
tests/test_floor_visibility.py), so they cannot drift. Anything a player can receive about a
floor goes through `player_floor` - the UI hiding something is never the only guard.

Rules (decided 2026-11-29):
 1. Walls pass unchanged (id + points only).
 2. A CLOSED SECRET door becomes a plain wall with an opaque id (`secret_wall_id`): nothing about
    it says "door". An OPEN secret door is an ordinary door.
 3. Doors lose the `secret` flag.
 4. GM-only lights are dropped; the `gmOnly` flag is dropped from the rest.
 5. Ambient passes unchanged.

Works on the raw JSON values (None / junk read as empty) and never mutates them.
"""
import math
from typing import Any


def secret_wall_id(door_id: str) -> str:
    """FNV-1a 32 of the door id -> 'w' + 8 hex (same as the client's `secretWallId`)."""
    h = 0x811C9DC5
    for ch in door_id:
        h ^= ord(ch)
        h = (h * 0x01000193) & 0xFFFFFFFF
    return f"w{h:08x}"


def _list(v: Any) -> list:
    return v if isinstance(v, list) else []


def _is_num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def player_floor(walls: Any = None, doors: Any = None, lighting: Any = None) -> dict[str, Any]:
    out_walls: list[dict[str, Any]] = []
    for w in _list(walls):
        if isinstance(w, dict) and isinstance(w.get("id"), str) and isinstance(w.get("points"), list):
            out_walls.append({"id": w["id"], "points": w["points"]})
    out_doors: list[dict[str, Any]] = []
    for d in _list(doors):
        if not isinstance(d, dict) or not isinstance(d.get("id"), str) or not isinstance(d.get("points"), list):
            continue
        is_open = d.get("open") is True
        if d.get("secret") is True and not is_open:
            out_walls.append({"id": secret_wall_id(d["id"]), "points": d["points"]})
        else:
            out_doors.append({"id": d["id"], "points": d["points"], "open": is_open})
    lighting_raw = lighting if isinstance(lighting, dict) else {}
    ambient = lighting_raw.get("ambient")
    ambient = ambient if _is_num(ambient) else 0
    lights: list[dict[str, Any]] = []
    for light in _list(lighting_raw.get("lights")):
        if not isinstance(light, dict) or light.get("gmOnly") is True:
            continue
        lights.append({k: v for k, v in light.items() if k != "gmOnly"})
    return {"walls": out_walls, "doors": out_doors, "lighting": {"ambient": ambient, "lights": lights}}
