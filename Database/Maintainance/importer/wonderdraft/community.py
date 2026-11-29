"""Community Wonderdraft-format asset packs (Plan/05 §4.3, source priority 1).

Wonderdraft loads user packs from ``%APPDATA%\\Wonderdraft\\assets\\<Pack>\\`` with the same
folder layout as its own resource pack (Plan/01, Plan/05 §4.2)::

    <Pack>/sprites/symbols/<set>/*.png      + optional <set>/.wonderdraft_symbols (JSON)
    <Pack>/sprites/mountains/<set>/*.png
    <Pack>/sprites/trees/<set>/*.png         + optional textures/trees/<set>/<same name> mask
    <Pack>/textures/{ground,water,paths,borders,frames,boxes,patterns}/*.png
    <Pack>/brushes/*.png
    (themes/, fonts, ... are not images and are skipped)

Packs are shared as folders or as ``.zip`` files whose root is either the pack folder or its
contents. Images may be PNG or WebP (JPG for textures). Everything here is pure: it walks a
root, reads bytes, classifies with the same rules as the built-in art (``classify.py``) and
yields catalogue rows. ``scripts/import_wd_packs.py`` writes them to the DB.

Row key: ``raw_data.pack_key = "<pack name>/<path inside the pack>"`` (case kept), with source
``wd-pack:<pack name>`` - the community analogue of seed_editor_assets.py's pck_path.
"""
from __future__ import annotations

import hashlib
import io
import os
import zipfile
from dataclasses import dataclass, field
from typing import Callable, Dict, Iterator, List, Optional, Tuple

from PIL import Image

from . import classify as cls
from .atlas_build import anchor_for, custom_colour_count, slugify

IMAGE_EXTS = {".png", ".webp", ".jpg", ".jpeg"}
#: Folders a pack root may contain; used to find the root inside a zip.
PACK_TOP_FOLDERS = {"sprites", "textures", "brushes", "themes", "fonts", "paths", "symbols"}
SINGLE_KINDS = {
    "texture": "texture", "path_style": "path_style", "region_border": "region_border",
    "frame_9patch": "frame", "box_9patch": "box", "coastline_pattern": "pattern", "brush": "brush",
}
MAX_IMAGE_SIDE = 8192


@dataclass
class PackFile:
    rel: str  # path inside the pack, forward slashes
    read: Callable[[], bytes]


@dataclass
class Pack:
    name: str
    origin: str  # folder or zip path
    kind: str  # 'folder' | 'zip'
    files: List[PackFile] = field(default_factory=list)

    @property
    def source(self) -> str:
        return f"wd-pack:{self.name}"

    @property
    def slug(self) -> str:
        return slugify(self.name)


# ------------------------------------------------------------------------------ discovery

def _folder_pack(path: str) -> Pack:
    pack = Pack(name=os.path.basename(path.rstrip("\\/")), origin=path, kind="folder")
    for dirpath, _dirs, names in os.walk(path):
        for n in names:
            full = os.path.join(dirpath, n)
            rel = os.path.relpath(full, path).replace(os.sep, "/")
            pack.files.append(PackFile(rel, (lambda f=full: open(f, "rb").read())))
    pack.files.sort(key=lambda f: f.rel.lower())
    return pack


def _zip_pack(path: str) -> Pack:
    zf = zipfile.ZipFile(path)
    names = [n for n in zf.namelist() if not n.endswith("/") and "__MACOSX" not in n]
    # Root = the shortest prefix whose next segment is a known pack folder.
    prefix = ""
    for n in names:
        parts = n.split("/")
        for i, p in enumerate(parts[:-1]):
            if p.lower() in PACK_TOP_FOLDERS:
                cand = "/".join(parts[:i])
                if not prefix or len(cand) < len(prefix):
                    prefix = cand
                break
    name = prefix.rsplit("/", 1)[-1] if prefix else os.path.splitext(os.path.basename(path))[0]
    pack = Pack(name=name, origin=path, kind="zip")
    cut = len(prefix) + 1 if prefix else 0
    for n in names:
        if prefix and not n.startswith(prefix + "/"):
            continue
        pack.files.append(PackFile(n[cut:], (lambda m=n: zf.read(m))))
    pack.files.sort(key=lambda f: f.rel.lower())
    return pack


def discover(root: str) -> List[Pack]:
    """Every pack under ``root``: each sub-folder, and each ``*.zip``. A folder and a zip with the
    same pack name: the folder wins (Wonderdraft itself only reads folders)."""
    if not root or not os.path.isdir(root):
        return []
    packs: Dict[str, Pack] = {}
    entries = sorted(os.listdir(root), key=str.lower)
    for e in entries:
        full = os.path.join(root, e)
        if os.path.isdir(full):
            p = _folder_pack(full)
            packs[p.name.lower()] = p
    for e in entries:
        full = os.path.join(root, e)
        if os.path.isfile(full) and e.lower().endswith(".zip"):
            try:
                p = _zip_pack(full)
            except zipfile.BadZipFile:
                continue
            packs.setdefault(p.name.lower(), p)
    return sorted(packs.values(), key=lambda p: p.name.lower())


# ------------------------------------------------------------------------------ catalogue

@dataclass
class Row:
    pack: Pack
    rel: str
    kind: str
    category: str
    set_name: str
    name: str
    tags: List[str]
    width: int
    height: int
    anchor_x: float
    anchor_y: float
    paintable: bool
    custom_colours: int
    draw_mode: Optional[str]
    radius: Optional[float]
    ext: str
    read: Callable[[], bytes]  # re-read on write: a big pack must not sit in memory
    size: int
    sha256: str
    mask: Optional["Row"] = None

    @property
    def key(self) -> str:
        return f"{self.pack.name}/{self.rel}"

    def raw(self) -> dict:
        r = {"pack_key": self.key, "pack_name": self.pack.name, "pack_path": self.rel,
             "pack_origin": self.pack.kind, "draw_mode": self.draw_mode}
        if self.radius is not None:
            r["radius"] = self.radius
        if self.mask is not None:
            r["mask_path"] = self.mask.rel
        return r


def _measure(data: bytes) -> Tuple[int, int]:
    with Image.open(io.BytesIO(data)) as im:
        im.load()
        return im.width, im.height


def _classify(rel: str) -> dict:
    # classify_image knows Wonderdraft's own extension; the folder rules are what matter.
    stem_rel = os.path.splitext(rel)[0] + ".png"
    return cls.classify_image(stem_rel)


def catalogue(pack: Pack, problems: Optional[List[str]] = None) -> Tuple[List[Row], int]:
    """(rows, skipped) for one pack. Unreadable images go to ``problems``, not the catalogue."""
    problems = problems if problems is not None else []
    # .wonderdraft_symbols per set folder.
    set_meta: Dict[str, Tuple[Optional[dict], Dict[str, dict]]] = {}
    for f in pack.files:
        if f.rel.rsplit("/", 1)[-1] == ".wonderdraft_symbols":
            folder = f.rel.rsplit("/", 1)[0] if "/" in f.rel else ""
            try:
                set_meta[folder] = cls.set_metadata(f.read().decode("utf-8-sig"))
            except (ValueError, UnicodeDecodeError) as exc:
                problems.append(f"{pack.name}/{f.rel}: unreadable symbol metadata ({exc})")
    rows: List[Row] = []
    masks: Dict[str, Row] = {}
    skipped = 0
    for f in pack.files:
        ext = os.path.splitext(f.rel)[1].lower()
        if ext not in IMAGE_EXTS:
            if f.rel.rsplit("/", 1)[-1] != ".wonderdraft_symbols":
                skipped += 1
            continue
        c = _classify(f.rel)
        if c["kind"] in ("unclassified", "ui", "engine_texture"):
            skipped += 1
            continue
        try:
            data = f.read()
            w, h = _measure(data)
        except Exception as exc:  # noqa: BLE001 - one broken PNG must not stop the pack
            problems.append(f"{pack.name}/{f.rel}: not a readable image ({exc})")
            continue
        if w > MAX_IMAGE_SIDE or h > MAX_IMAGE_SIDE:
            problems.append(f"{pack.name}/{f.rel}: {w}x{h} is larger than {MAX_IMAGE_SIDE} px")
            continue
        folder, base = (f.rel.rsplit("/", 1) if "/" in f.rel else ("", f.rel))
        stem = os.path.splitext(base)[0]
        whole, per_file = set_meta.get(folder, (None, {}))
        meta = per_file.get(stem) or whole or None
        if meta:
            cls.apply_draw_mode(c, meta.get("draw_mode"))
        kind = "stamp" if c["kind"] == "stamp" else SINGLE_KINDS.get(c["kind"], c["kind"])
        if kind == "stamp":
            ax, ay, _src = anchor_for({"symbol_meta": meta, "width": w, "height": h})
        else:
            ax, ay = 0.5, 0.5
        radius = meta.get("radius") if meta else None
        row = Row(
            pack=pack, rel=f.rel, kind=kind, category=c["category"], set_name=c["set"] or c["category"],
            name=stem, tags=list(dict.fromkeys(c["tags"] + ["community"])), width=w, height=h,
            anchor_x=ax, anchor_y=ay, paintable=bool(c["paintable"]),
            custom_colours=custom_colour_count(c.get("draw_mode")) or (3 if c["custom_colours"] else 0),
            draw_mode=c.get("draw_mode"), radius=float(radius) if isinstance(radius, (int, float)) else None,
            ext=".png" if ext == ".png" else (".webp" if ext == ".webp" else ".jpg"),
            read=f.read, size=len(data), sha256=hashlib.sha256(data).hexdigest(),
        )
        if c["kind"] == "colour_mask":
            masks[f.rel] = row
        else:
            rows.append(row)
    # Trees <-> colour masks: a distinct mask becomes the tree's colour_mask; an identical copy
    # (Wonderdraft's own art does this) is dropped, as Phase 0A does.
    for r in rows:
        partner = cls.mask_partner(os.path.splitext(r.rel)[0] + ".png")
        if not partner:
            continue
        stem_partner = os.path.splitext(partner)[0]
        m = next((masks[k] for k in masks if os.path.splitext(k)[0] == stem_partner), None)
        if m is not None and m.sha256 != r.sha256:
            r.mask = m
    return rows, skipped


def scan(root: str) -> Iterator[Tuple[Pack, List[Row], int, List[str]]]:
    for pack in discover(root):
        problems: List[str] = []
        rows, skipped = catalogue(pack, problems)
        yield pack, rows, skipped, problems
