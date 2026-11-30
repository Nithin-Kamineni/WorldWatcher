"""``.dungeondraft_pack`` reader (Plan/09 ART2, §5.3).

A Dungeondraft asset pack is a Godot 3 resource pack (the same GDPC container Wonderdraft uses,
read by ``importer/wonderdraft/pck.py``), but its entries are plain PNG / WebP files, so there is
no ``.stex`` step. Inside, every path sits under ``res://packs/<pack id>/``::

    res://packs/<id>.json                       pack.json (name, id, author, version, ...)
    res://packs/<id>/pack.json                  (some packers put it here instead)
    res://packs/<id>/data/default.dungeondraft_tags
        {"tags": {"<Tag>": ["textures/objects/a.png", ...]}, "sets": {"<Set>": ["<Tag>", ...]}}
    res://packs/<id>/textures/objects/...       props            -> stamps
    res://packs/<id>/textures/portals/...       doors / windows  -> stamps
    res://packs/<id>/textures/lights/...        light shapes     -> stamps
    res://packs/<id>/textures/{terrain,walls,paths,tilesets,...}  noted, not imported (later steps)

The ``Colorable`` tag marks objects Dungeondraft recolours by their red-hue pixels.

Nothing here executes or interprets pack content beyond JSON and image bytes. Pure apart from the
file reads; ``open_pack`` returns readers so a big pack never sits in memory.
"""
from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional, Tuple

from importer.wonderdraft import pck

STAMP_DIRS = ("textures/objects/", "textures/portals/", "textures/lights/")
IMAGE_EXTS = (".png", ".webp", ".jpg", ".jpeg")
DEFAULT_PX_PER_SQUARE = 256  # Dungeondraft's own grid
COLORABLE_TAG = "colorable"


class DungeondraftPackError(ValueError):
    pass


@dataclass
class DdEntry:
    rel: str  # path inside the pack, below res://packs/<id>/
    size: int
    read: Callable[[], bytes]


@dataclass
class DdPack:
    path: str
    pack_id: str
    meta: dict
    tags: Dict[str, List[str]]  # tag -> pack-relative paths
    sets: Dict[str, List[str]]  # set -> tags
    entries: List[DdEntry] = field(default_factory=list)

    @property
    def name(self) -> str:
        return str(self.meta.get("name") or self.pack_id or os.path.splitext(os.path.basename(self.path))[0])

    @property
    def author(self) -> Optional[str]:
        a = self.meta.get("author")
        return str(a) if a else None

    @property
    def px_per_square(self) -> int:
        for k in ("grid_size", "px_per_square", "pxPerSquare"):
            v = self.meta.get(k)
            if isinstance(v, (int, float)) and 8 <= v <= 2048:
                return int(v)
        return DEFAULT_PX_PER_SQUARE

    def tags_of(self, rel: str) -> List[str]:
        return [t for t, paths in self.tags.items() if rel in paths]


_PACK_PREFIX = re.compile(r"^packs/([^/]+)/(.*)$")


def _norm_tag_path(p: str, pack_id: str) -> str:
    p = p.replace("\\", "/")
    if p.startswith("res://"):
        p = p[len("res://"):]
    m = _PACK_PREFIX.match(p)
    if m:
        p = m.group(2)
    return p.lstrip("/")


def parse_tags(text: str, pack_id: str = "") -> Tuple[Dict[str, List[str]], Dict[str, List[str]]]:
    """``default.dungeondraft_tags`` -> (tags, sets); paths normalised to pack-relative."""
    doc = json.loads(text)
    tags: Dict[str, List[str]] = {}
    for tag, paths in (doc.get("tags") or {}).items():
        if isinstance(paths, list):
            tags[str(tag)] = [_norm_tag_path(str(p), pack_id) for p in paths if isinstance(p, str)]
    sets: Dict[str, List[str]] = {}
    for name, members in (doc.get("sets") or {}).items():
        if isinstance(members, list):
            sets[str(name)] = [str(m) for m in members]
    return tags, sets


def open_pack(path: str) -> DdPack:
    with open(path, "rb") as f:
        _header, entries = pck.read_index(f)
    ids = set()
    for e in entries:
        m = _PACK_PREFIX.match(e.rel)
        if m:
            ids.add(m.group(1))
        elif e.rel.startswith("packs/") and e.rel.endswith(".json"):
            ids.add(e.rel[len("packs/"):-len(".json")])
    if not ids:
        raise DungeondraftPackError(f"{path}: no res://packs/<id>/ entries - not a Dungeondraft pack")
    pack_id = sorted(ids, key=lambda i: (-sum(1 for e in entries if e.rel.startswith(f"packs/{i}/")), i))[0]

    def reader(e: "pck.PckEntry") -> Callable[[], bytes]:
        def read() -> bytes:
            with open(path, "rb") as g:
                g.seek(e.offset)
                data = g.read(e.size)
            if len(data) != e.size:
                raise DungeondraftPackError(f"{e.path}: short read")
            return data
        return read

    meta: dict = {}
    tags_text: Optional[str] = None
    out: List[DdEntry] = []
    for e in entries:
        if e.rel in (f"packs/{pack_id}.json", f"packs/{pack_id}/pack.json"):
            try:
                meta = json.loads(reader(e)().decode("utf-8-sig"))
            except (ValueError, UnicodeDecodeError):
                meta = {}
            continue
        m = _PACK_PREFIX.match(e.rel)
        if not m or m.group(1) != pack_id:
            continue
        rel = m.group(2)
        if rel == "data/default.dungeondraft_tags":
            tags_text = reader(e)().decode("utf-8-sig")
            continue
        out.append(DdEntry(rel=rel, size=e.size, read=reader(e)))
    tags, sets = parse_tags(tags_text, pack_id) if tags_text else ({}, {})
    out.sort(key=lambda d: d.rel.lower())
    return DdPack(path=path, pack_id=pack_id, meta=meta if isinstance(meta, dict) else {}, tags=tags, sets=sets,
                  entries=out)


def is_stamp(rel: str) -> bool:
    low = rel.lower()
    return low.startswith(STAMP_DIRS) and low.endswith(IMAGE_EXTS)


def stamp_kind_folder(rel: str) -> str:
    """'objects' | 'portals' | 'lights' for a stamp path."""
    return rel.split("/")[1].lower()
