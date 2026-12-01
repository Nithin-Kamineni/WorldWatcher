"""Your own PNG packs (Plan/05 §4.3 source 2; Plan/11 UI5, ED4a 9): the category guess for an
uploaded folder or ``.zip`` pack.

This is a port of the client's ``Client/src/editor/core/assets/packUpload.ts`` - the folder upload
guesses there, the zip upload (``POST /editor-assets/upload-pack``) guesses here, and both must
agree. They run the SAME cases (``Client/src/editor/core/assets/packUpload.cases.json``, read by
vitest and ``tests/test_pack_upload.py``), which also pins the keyword table itself. Change one
side, change both.

Categories are the battlemap ones; anything unrecognised is ``custom``. The deepest folder that
names a category wins over the file name, which wins over shallower folders
("Furniture/Tables/oak_table.png" -> furniture). Pure.
"""
from __future__ import annotations

import re
from typing import Optional

DEFAULT_UPLOAD_CATEGORY = "custom"

#: Category -> words that mean it (lower case, singular). Order matters: the first hit wins.
CATEGORY_KEYWORDS: list[tuple[str, list[str]]] = [
    ("floors", ["floor", "tile", "ground", "flagstone", "plank", "carpet", "rug", "texture"]),
    ("walls", ["wall", "pillar", "column", "fence", "palisade"]),
    ("doors", ["door", "gate", "portal", "window", "portcullis"]),
    ("furniture", ["furniture", "table", "chair", "bed", "bench", "shelf", "shelve", "bookcase", "bookshelf", "cabinet",
                   "desk", "throne", "stool", "wardrobe", "dresser", "couch", "sofa"]),
    ("containers", ["container", "barrel", "crate", "chest", "sack", "box", "urn", "jar", "basket", "keg", "coffin"]),
    ("lighting", ["light", "lighting", "torch", "candle", "lamp", "lantern", "brazier", "campfire", "chandelier", "sconce"]),
    ("nature", ["nature", "tree", "bush", "shrub", "plant", "flower", "grass", "fern", "mushroom", "vegetation", "foliage",
                "vine", "log", "stump"]),
    ("rocks", ["rock", "stone", "boulder", "rubble", "debris", "cliff", "crystal"]),
    ("water", ["water", "pond", "puddle", "river", "fountain", "lake"]),
    ("structures", ["structure", "stair", "staircase", "ladder", "bridge", "statue", "altar", "well", "tent"]),
    ("clutter", ["clutter", "book", "bottle", "food", "tool", "weapon", "armour", "armor", "bone", "skull", "scroll",
                 "potion", "coin", "treasure", "blood"]),
    ("props", ["prop", "object", "decor", "decoration", "misc", "item"]),
]

_CAMEL = re.compile(r"([a-z])([A-Z])")
_NON_LETTERS = re.compile(r"[^a-z]+")
_SEP = re.compile(r"[\\/]+")
_EXT = re.compile(r"\.[^.]+$")
_UPLOADABLE = re.compile(r"\.(png|webp)$", re.IGNORECASE)
_SIBILANT_ES = re.compile(r"(ch|sh|x|ss)es$")


def name_words(name: str) -> list[str]:
    """Lower-case words of a name, split on anything not a letter and on camelCase."""
    return [w for w in _NON_LETTERS.split(_CAMEL.sub(r"\1 \2", name).lower()) if w]


def _forms(w: str) -> list[str]:
    out = [w]
    if len(w) > 4 and w.endswith("ies"):
        out.append(w[:-3] + "y")
    if len(w) > 4 and w.endswith("ves"):
        out.append(w[:-3] + "f")
    if len(w) > 3 and _SIBILANT_ES.search(w):
        out.append(w[:-2])
    if len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
        out.append(w[:-1])
    return out


def category_of_name(name: str) -> Optional[str]:
    words = {f for w in name_words(name) for f in _forms(w)}
    for cat, keys in CATEGORY_KEYWORDS:
        if any(k in words for k in keys):
            return cat
    return None


def _stem(file_name: str) -> str:
    return _EXT.sub("", file_name)


def _parts(path: str) -> list[str]:
    return [p for p in _SEP.split(path) if p]


def guess_category(path: str) -> str:
    parts = _parts(path)
    file = parts.pop() if parts else ""
    folders = parts
    deepest = category_of_name(folders[-1]) if folders else None
    if deepest:
        return deepest
    own = category_of_name(_stem(file))
    if own:
        return own
    for i in range(len(folders) - 2, -1, -1):
        c = category_of_name(folders[i])
        if c:
            return c
    return DEFAULT_UPLOAD_CATEGORY


def plan_pack_upload(paths: list[str]) -> tuple[list[dict], list[str]]:
    """``planPackUpload`` for paths: ``({path, pack, category, name}...)``, skipped paths. Only PNG /
    WebP; pack = the top folder (None for a loose file); sorted by path (case-insensitively, which
    is what the client's ``localeCompare`` does for ordinary names)."""
    uploads: list[dict] = []
    skipped: list[str] = []
    for path in sorted(paths, key=lambda p: (p.lower(), p)):
        parts = _parts(path)
        file_name = parts[-1] if parts else path
        if not _UPLOADABLE.search(file_name):
            skipped.append(path)
            continue
        pack = (parts[0].strip()[:80] or None) if len(parts) > 1 else None
        uploads.append({"path": path, "pack": pack, "category": guess_category(path),
                        "name": _stem(file_name).strip() or "stamp"})
    return uploads, skipped


def zip_entry_paths(names: list[str], zip_stem: str) -> dict[str, str]:
    """Entry name -> the path the plan sees. When every entry already sits in ONE top folder the
    zip is a zipped folder and the paths are used as they are (that folder is the pack, exactly as
    if it had been dropped); otherwise each is put under the zip's own name."""
    tops = {(_parts(n) or [""])[0] for n in names if len(_parts(n)) > 1}
    loose = any(len(_parts(n)) <= 1 for n in names)
    if len(tops) == 1 and not loose:
        return {n: "/".join(_parts(n)) for n in names}
    stem = (zip_stem or "").strip() or "pack"
    return {n: "/".join([stem, *_parts(n)]) for n in names}
