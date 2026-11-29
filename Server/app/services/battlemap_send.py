"""Send to campaign map: the field-by-field rule for (re-)sending a battlemap floor (map editor
Phase 7, Plan/05 §5.1). Pure; tests/test_battlemap_send.py.

Decided 2026-11-29:
 - ALWAYS replaced: the image (background asset), width / height, grid, raw_data.authoredStage.
 - ALWAYS kept: tokens, initiative, the explored-fog mask (and every other raw_data key). The fog
   mask is image space, so it stays valid while the size is unchanged; a size change reads as
   "nothing explored" by decodeFogGrid's rule.
 - walls / doors / lighting: when the map page has NOT changed them since the last send (content
   hashes in raw_data.editorSend), they are replaced silently. When it has, the caller chooses per
   floor:
     'replace' - the editor's;
     'keep'    - the map's, untouched;
     'merge'   - the editor's items replace items with the same id, and items ADDED on the map
                 page (ids the last send never had) stay.
   'auto' with a change on the map page is a conflict: the endpoint answers 409 naming the floors
   and fields, and the send dialog asks.
 - A door's open/closed state on the map is kept by id whatever the choice (it is play state). It
   is also left out of the doors hash, so opening a door in play is not "the DM edited the walls".
"""
import hashlib
import json
from dataclasses import dataclass, field
from typing import Any, Literal, Optional

Choice = Literal["auto", "replace", "keep", "merge"]
FIELDS = ("walls", "doors", "lighting")
SEND_KEY = "editorSend"
FLOOR_KEY = "editorFloorId"
EMPTY_LIGHTING: dict[str, Any] = {"ambient": 0, "lights": []}


def _list(v: Any) -> list:
    return v if isinstance(v, list) else []


def _dict(v: Any) -> dict:
    return v if isinstance(v, dict) else {}


def _canon(v: Any) -> str:
    return json.dumps(v, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def _norm(field_name: str, value: Any) -> Any:
    """What the hash covers: order-independent; doors without their play state (`open`)."""
    if field_name == "lighting":
        lt = _dict(value)
        amb = lt.get("ambient") if isinstance(lt.get("ambient"), (int, float)) else 0
        lights = sorted((x for x in _list(lt.get("lights")) if isinstance(x, dict)), key=lambda x: str(x.get("id")))
        return {"ambient": amb, "lights": lights}
    items = [i for i in _list(value) if isinstance(i, dict)]
    if field_name == "doors":
        items = [{k: v for k, v in i.items() if k != "open"} for i in items]
    return sorted(items, key=lambda i: str(i.get("id")))


def content_hash(field_name: str, value: Any) -> str:
    return hashlib.sha256(_canon(_norm(field_name, value)).encode("ascii")).hexdigest()


def _ids(field_name: str, value: Any) -> list[str]:
    items = _list(_dict(value).get("lights")) if field_name == "lighting" else _list(value)
    return sorted({i["id"] for i in items if isinstance(i, dict) and isinstance(i.get("id"), str)})


def _is_empty(field_name: str, value: Any) -> bool:
    if field_name == "lighting":
        lt = _dict(value)
        return not _list(lt.get("lights")) and not lt.get("ambient")
    return not _list(value)


def changed_on_map(existing: dict[str, Any]) -> list[str]:
    """Fields the map page changed since the last send. A floor never sent from the editor (no
    record) counts as changed wherever it has content - we can't know it is safe to overwrite."""
    record = _dict(_dict(existing.get("raw_data")).get(SEND_KEY))
    hashes = record.get("hashes")
    out = []
    for f in FIELDS:
        cur = existing.get(f)
        if not isinstance(hashes, dict) or f not in hashes:
            if not _is_empty(f, cur):
                out.append(f)
        elif hashes[f] != content_hash(f, cur):
            out.append(f)
    return out


def _keep_door_state(doors: list, existing_doors: Any) -> list:
    state = {d["id"]: d.get("open") is True for d in _list(existing_doors) if isinstance(d, dict) and isinstance(d.get("id"), str)}
    out = []
    for d in doors:
        if isinstance(d, dict) and d.get("id") in state:
            d = {**d, "open": state[d["id"]]}
        out.append(d)
    return out


def _merge_items(incoming: list, existing: list, last_ids: set) -> list:
    inc_ids = {i.get("id") for i in incoming if isinstance(i, dict)}
    kept = [i for i in existing if isinstance(i, dict) and i.get("id") not in inc_ids and i.get("id") not in last_ids]
    return list(incoming) + kept


@dataclass
class FloorMerge:
    walls: list
    doors: list
    lighting: dict
    #: The new raw_data.editorSend record (hashes of what is now stored + the ids this send had).
    send_record: dict
    #: Non-empty = a conflict ('auto' and the map page changed these): write NOTHING.
    conflict: list = field(default_factory=list)


def merge_floor(existing: Optional[dict[str, Any]], incoming: dict[str, Any], choice: Choice = "auto") -> FloorMerge:
    """`existing` = the map_floors row as a dict (walls, doors, lighting, raw_data), or None for a
    new floor; `incoming` = the editor's {walls, doors, lighting}."""
    inc_walls = _list(incoming.get("walls"))
    inc_doors = _list(incoming.get("doors"))
    inc_light = incoming.get("lighting") if isinstance(incoming.get("lighting"), dict) else dict(EMPTY_LIGHTING)
    sent_ids = {"walls": _ids("walls", inc_walls), "doors": _ids("doors", inc_doors), "lighting": _ids("lighting", inc_light)}

    if existing is None:
        walls, doors, lighting = inc_walls, inc_doors, inc_light
    else:
        if choice == "auto":
            changed = changed_on_map(existing)
            if changed:
                return FloorMerge(walls=[], doors=[], lighting={}, send_record={}, conflict=changed)
            choice = "replace"
        ex_walls, ex_doors = _list(existing.get("walls")), _list(existing.get("doors"))
        ex_light = existing.get("lighting") if isinstance(existing.get("lighting"), dict) else dict(EMPTY_LIGHTING)
        if choice == "keep":
            walls, doors, lighting = ex_walls, ex_doors, ex_light
        elif choice == "replace":
            walls, doors, lighting = inc_walls, inc_doors, inc_light
        elif choice == "merge":
            last = _dict(_dict(_dict(existing.get("raw_data")).get(SEND_KEY)).get("ids"))
            walls = _merge_items(inc_walls, ex_walls, set(last.get("walls") or []))
            doors = _merge_items(inc_doors, ex_doors, set(last.get("doors") or []))
            lights = _merge_items(_list(inc_light.get("lights")), _list(ex_light.get("lights")), set(last.get("lighting") or []))
            lighting = {"ambient": inc_light.get("ambient", 0), "lights": lights}
        else:
            raise ValueError(f"unknown choice {choice!r}")
        doors = _keep_door_state(doors, ex_doors)

    record = {
        "hashes": {"walls": content_hash("walls", walls), "doors": content_hash("doors", doors), "lighting": content_hash("lighting", lighting)},
        "ids": sent_ids,
    }
    return FloorMerge(walls=walls, doors=doors, lighting=lighting, send_record=record)
