"""Art packs -> editor catalogue rows (Plan/09 ART2).

Root folder (``WW_ART_PACKS``, default ``Database/Maintainance/assets/editor/art-packs/``,
git-ignored like all editor art) holds:

* **folder packs** - each sub-folder is one pack (``forgotten-adventures/FA_Assets_Webp/...``).
  Folders starting with ``_`` (``_downloads``) are not packs.
* **Dungeondraft packs** - every ``*.dungeondraft_pack`` in the root or one level down.

Licence, credit, style and grid scale come from the committed manifest
(``Database/Maintainance/art_packs/manifest.json``), matched on the folder name; a pack the
manifest doesn't know still imports, as ``style: custom`` with no licence claim.

Rows are keyed on ``raw_data.pack_key`` = "<pack key>/<path in the pack without the top
container folder and extension>", so swapping the PNG download for the WebP one (or back)
updates rows instead of re-creating them. Source ``art-pack:<pack key>`` (folder) or
``dd-pack:<pack id>`` (Dungeondraft).

Top-down props anchor at their centre (0.5, 0.5), not Wonderdraft's bottom-centre.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from dataclasses import dataclass, field
from typing import Callable, Dict, Iterator, List, Optional, Sequence, Tuple

from . import categories as cats
from . import dungeondraft as dd
from . import fa

HERE = os.path.dirname(os.path.abspath(__file__))
MAINT = os.path.dirname(os.path.dirname(HERE))  # Database/Maintainance
MANIFEST = os.path.join(MAINT, "art_packs", "manifest.json")
IMAGE_EXTS = (".webp", ".png")  # .jpg in these packs are textures
#: When a pack ships the same file as PNG and WebP, WebP wins (a fifth of the size).
EXT_PREFERENCE = {".webp": 0, ".png": 1}
#: Top folders that only say "this is the asset tree" ('FA_Assets_Webp', 'FA_Assets_PNG').
_CONTAINER_WORDS = {"fa", "assets", "asset", "webp", "png", "pack", "core", "mapmaking"}
MAX_IMAGE_SIDE = 8192


def default_root() -> str:
    env = os.environ.get("WW_ART_PACKS")
    return env if env else os.path.join(MAINT, "assets", "editor", "art-packs")


def load_manifest(path: str = MANIFEST) -> dict:
    if not os.path.isfile(path):
        return {"packs": []}
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


@dataclass
class PackProfile:
    key: str
    name: str
    source: str
    style: str
    px_per_square: Optional[int]
    licence: Optional[str] = None
    licence_url: Optional[str] = None
    licence_checked: Optional[str] = None
    credit: Optional[str] = None
    source_url: Optional[str] = None
    naming: str = "generic"  # 'fa' -> fa.py name rules + FA folder categories

    @classmethod
    def from_manifest(cls, entry: dict) -> "PackProfile":
        return cls(key=entry["key"], name=entry.get("name") or entry["key"], source=entry.get("source") or f"art-pack:{entry['key']}",
                   style=entry.get("style") or "custom", px_per_square=entry.get("pxPerSquare"),
                   licence=entry.get("licence"), licence_url=entry.get("licence_url"),
                   licence_checked=entry.get("licence_checked"), credit=entry.get("credit"),
                   source_url=entry.get("source_url"), naming=entry.get("naming") or "generic")


def profile_for_folder(folder_name: str, manifest: dict) -> PackProfile:
    slug = slugify(folder_name)
    for e in manifest.get("packs", []):
        if e.get("folder") == folder_name or e.get("key") == slug:
            return PackProfile.from_manifest(e)
    return PackProfile(key=slug, name=folder_name, source=f"art-pack:{slug}", style="custom", px_per_square=None)


def slugify(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s or "pack"


# ------------------------------------------------------------------------------ files

@dataclass
class SourceFile:
    rel: str  # path inside the pack, '/'-separated, container folder included
    size: int
    read: Callable[[], bytes]
    abspath: Optional[str] = None  # folder packs: where the file is on disk
    dd_tags: List[str] = field(default_factory=list)


@dataclass
class Pack:
    kind: str  # 'folder' | 'dungeondraft'
    origin: str
    profile: PackProfile
    files: List[SourceFile] = field(default_factory=list)
    skipped: Dict[str, int] = field(default_factory=dict)  # reason -> count, filled by catalogue()
    dd: Optional[dd.DdPack] = None


def _strip_container(rel: str) -> str:
    parts = rel.split("/")
    while len(parts) > 1 and set(cats.name_words(parts[0])) <= _CONTAINER_WORDS:
        parts = parts[1:]
    return "/".join(parts)


def _folder_pack(path: str, manifest: dict) -> Pack:
    name = os.path.basename(path.rstrip("\\/"))
    pack = Pack(kind="folder", origin=path, profile=profile_for_folder(name, manifest))
    for dirpath, dirs, names in os.walk(path):
        dirs.sort()
        for n in sorted(names):
            full = os.path.join(dirpath, n)
            rel = os.path.relpath(full, path).replace(os.sep, "/")
            try:
                size = os.path.getsize(full)
            except OSError:
                continue
            pack.files.append(SourceFile(rel, size, (lambda f=full: open(f, "rb").read()), abspath=full))
    return pack


def _dd_pack(path: str, manifest: dict) -> Pack:
    p = dd.open_pack(path)
    prof = None
    for e in manifest.get("packs", []):
        if e.get("dd_pack_id") == p.pack_id:
            prof = PackProfile.from_manifest(e)
    if prof is None:
        prof = PackProfile(key=slugify(p.pack_id), name=p.name, source=f"dd-pack:{p.pack_id}", style="custom",
                           px_per_square=p.px_per_square,
                           credit=f"{p.name} by {p.author}" if p.author else p.name)
    pack = Pack(kind="dungeondraft", origin=path, profile=prof, dd=p)
    for e in p.entries:
        pack.files.append(SourceFile(e.rel, e.size, e.read, dd_tags=p.tags_of(e.rel)))
    return pack


def discover(root: str, manifest: Optional[dict] = None, only: Optional[Sequence[str]] = None) -> List[Pack]:
    """Every pack under ``root`` (none when it is missing). ``only`` = pack keys / folder names."""
    if not root or not os.path.isdir(root):
        return []
    manifest = manifest if manifest is not None else load_manifest()
    packs: List[Pack] = []
    dd_files: List[str] = []
    for e in sorted(os.listdir(root), key=str.lower):
        full = os.path.join(root, e)
        if e.lower().endswith(".dungeondraft_pack") and os.path.isfile(full):
            dd_files.append(full)
        elif os.path.isdir(full) and not e.startswith("_") and not e.startswith("."):
            listing = sorted(os.listdir(full))
            inner = [os.path.join(full, x) for x in listing if x.lower().endswith(".dungeondraft_pack")]
            dd_files.extend(inner)
            if inner and all(x.lower().endswith(".dungeondraft_pack") for x in listing):
                continue  # a folder holding only Dungeondraft packs is not a folder pack itself
            if only and e not in only and slugify(e) not in only:
                continue
            packs.append(_folder_pack(full, manifest))
    for f in dd_files:
        try:
            p = _dd_pack(f, manifest)
        except (dd.DungeondraftPackError, ValueError, OSError) as exc:
            bad = Pack(kind="dungeondraft", origin=f, profile=PackProfile(slugify(os.path.basename(f)), os.path.basename(f),
                                                                          "dd-pack:?", "custom", None))
            bad.skipped = {f"unreadable pack: {exc}": 1}
            packs.append(bad)
            continue
        if only and p.profile.key not in only and p.dd and p.dd.pack_id not in only:
            continue
        packs.append(p)
    return packs


# ------------------------------------------------------------------------------ rows

@dataclass
class Row:
    pack: Pack
    rel: str
    key: str
    kind: str
    category: str
    set_name: str
    name: str
    tags: List[str]
    footprint: Optional[Tuple[int, int]]
    sub: Optional[str]
    variant: Optional[str]
    look: str
    ext: str
    size: int
    read: Callable[[], bytes]
    abspath: Optional[str]
    folders: Tuple[str, ...]
    parsed: Optional[fa.FaName] = None
    custom_colours: int = 0
    colorable: bool = False
    width: int = 0
    height: int = 0
    sha256: Optional[str] = None
    anchor_x: float = 0.5
    anchor_y: float = 0.5
    footprint_derived: bool = False  # footprint computed from the image size, not the file name

    @property
    def source(self) -> str:
        return self.pack.profile.source

    def raw(self, storage_rel: Optional[str] = None) -> dict:
        p = self.pack.profile
        r = {"pack_key": self.key, "pack_name": p.name, "pack_path": self.rel, "pack_origin": self.pack.kind,
             "style": p.style, "set_key": self.set_name}
        if p.px_per_square:
            r["pxPerSquare"] = p.px_per_square
        if self.footprint:
            r["footprint"] = {"w": self.footprint[0], "h": self.footprint[1]}
            if self.footprint_derived:
                r["footprint_source"] = "image"
        for k, v in (("licence", p.licence), ("licence_url", p.licence_url), ("licence_checked", p.licence_checked),
                     ("credit", p.credit), ("source_url", p.source_url)):
            if v:
                r[k] = v
        if self.variant:
            r["variant"] = self.variant
        if self.look:
            r["look"] = self.look
        if self.sub:
            r["sub"] = self.sub
        if self.colorable:
            r["colour_mode"] = "dd-red-hue"
            r["mask_source"] = "self"
        if storage_rel:
            r["file"] = storage_rel
        return r


def _tags(category: str, sub: Optional[str], style: str, folders: Sequence[str], extra: Sequence[str] = ()) -> List[str]:
    out: List[str] = [category, f"style:{style}"]
    if sub:
        out.append(f"sub:{sub}")
    # Region of the pack ('Woodlands', 'Underdark') as a biome facet: FA's biome folders.
    if folders:
        top = cats.folder_key(folders[0])
        if top and top not in ("core settlements", "effects"):
            out.append(f"biome:{top.replace(' ', '-')}")
    out.extend(extra)
    return list(dict.fromkeys(out))


def _pretty(words: Sequence[str]) -> str:
    return " ".join(cats.name_words("_".join(words))) if words else ""


def display_name(n: "fa.FaName") -> str:
    """'Coffin_Wood_Walnut_Top_B2_1x2' -> 'coffin wood walnut top B2': words split on camelCase and
    lower-cased, design numbers ('Tracks_Dirt_02') and the variant kept, the footprint dropped."""
    out: List[str] = []
    for t in n.tokens:
        if fa.parse_footprint(t):
            continue
        if t == n.variant or t.isdigit() or fa.VARIANT.match(t):
            out.append(t)
        else:
            out.extend(cats.name_words(t) or [t])
    return " ".join(out)


#: Kit-bash parts (a corpse built from hair / outfit / tattoo layers, wound overlays): useful when
#: assembling, noise in a stamp browser. Left out in base-variants mode, kept with --all-variants.
KITBASH_FOLDERS = {"modular", "wound overlays", "box stickers", "box sprays"}


def _folder_rows(pack: Pack, skipped: Dict[str, int], skip_kitbash: bool = False) -> List[Row]:
    prof = pack.profile
    by_key: Dict[str, Row] = {}
    for f in pack.files:
        stem_rel, ext = os.path.splitext(f.rel)
        ext = ext.lower()
        if ext not in IMAGE_EXTS:
            skipped["texture or not an image" if ext in (".jpg", ".jpeg") else "not an image"] = \
                skipped.get("texture or not an image" if ext in (".jpg", ".jpeg") else "not an image", 0) + 1
            continue
        inner = _strip_container(f.rel)
        parts = inner.split("/")
        folders, stem = tuple(parts[:-1]), os.path.splitext(parts[-1])[0]
        if cats.is_skipped_folder(folders):
            skipped["texture / path folder"] = skipped.get("texture / path folder", 0) + 1
            continue
        if skip_kitbash and any(cats.folder_key(x) in KITBASH_FOLDERS for x in folders):
            skipped["kit-bash part (base variants only)"] = skipped.get("kit-bash part (base variants only)", 0) + 1
            continue
        name = fa.parse_name(stem)
        if name.is_path:
            skipped["path strip"] = skipped.get("path strip", 0) + 1
            continue
        if prof.naming == "fa":
            category = cats.fa_category(folders, stem)
        else:
            category = cats.guess_category(inner)
        sub = cats.sub_noun(name.tokens, folders)  # all words: "Light" is also a look word
        cand = fa.Candidate(rel=f.rel, folders=folders, name=name)
        set_label = fa.set_label(name)
        key = f"{prof.key}/{os.path.splitext(inner)[0]}"
        extra = ["fa"] + ([cats.GORE_TAG] if cats.fa_is_gore(folders) else []) if prof.naming == "fa" else []
        row = Row(pack=pack, rel=f.rel, key=key, kind="stamp", category=category,
                  set_name=_pretty(set_label.split(" ")) or stem, name=display_name(name) or stem,
                  tags=_tags(category, sub, prof.style, folders, extra),
                  footprint=name.footprint, sub=sub, variant=name.variant, look=fa.look_of(cand), ext=ext,
                  size=f.size, read=f.read, abspath=f.abspath, folders=folders, parsed=name)
        prev = by_key.get(key)
        if prev is None or EXT_PREFERENCE[ext] < EXT_PREFERENCE[prev.ext]:
            if prev is not None:
                skipped["duplicate (other format)"] = skipped.get("duplicate (other format)", 0) + 1
            by_key[key] = row
        else:
            skipped["duplicate (other format)"] = skipped.get("duplicate (other format)", 0) + 1
    return list(by_key.values())


def _dd_rows(pack: Pack, skipped: Dict[str, int]) -> List[Row]:
    prof = pack.profile
    assert pack.dd is not None
    set_of_tag: Dict[str, str] = {}
    for s, tags in pack.dd.sets.items():
        for t in tags:
            set_of_tag.setdefault(t, s)
    rows: List[Row] = []
    for f in pack.files:
        if not dd.is_stamp(f.rel):
            low = f.rel.lower()
            reason = "dungeondraft: " + (low.split("/")[1] if low.startswith("textures/") and low.count("/") > 1 else "other")
            if low.endswith(dd.IMAGE_EXTS):
                skipped[reason] = skipped.get(reason, 0) + 1
            continue
        folder_kind = dd.stamp_kind_folder(f.rel)
        parts = f.rel.split("/")
        folders, stem = tuple(parts[2:-1]), os.path.splitext(parts[-1])[0]
        name = fa.parse_name(stem)
        tag_names = [t for t in f.dd_tags if t.lower() != dd.COLORABLE_TAG]
        colorable = any(t.lower() == dd.COLORABLE_TAG for t in f.dd_tags)
        if folder_kind == "portals":
            category = "doors"
        elif folder_kind == "lights":
            category = "lighting"
        else:
            category = None
            for t in tag_names:  # Dungeondraft's own tags name categories ("Furniture", "Lights")
                category = cats.category_of_name(t)
                if category:
                    break
            if not category:
                g = cats.guess_category("/".join(list(folders) + [parts[-1]]))
                category = "props" if g == cats.DEFAULT_UPLOAD_CATEGORY else g
        sub = cats.sub_noun(name.tokens, folders)  # all words: "Light" is also a look word
        set_name = next((set_of_tag[t] for t in tag_names if t in set_of_tag), None) or fa.set_label(name)
        key = f"{prof.key}/{os.path.splitext(f.rel)[0]}"
        extra = ["dungeondraft"] + [f"dd:{slugify(t)}" for t in tag_names] + (["colorable"] if colorable else [])
        rows.append(Row(pack=pack, rel=f.rel, key=key, kind="stamp", category=category,
                        set_name=_pretty(set_name.split(" ")) or set_name, name=display_name(name) or stem,
                        tags=_tags(category, sub, prof.style, (), extra), footprint=name.footprint, sub=sub,
                        variant=name.variant, look=" ".join(name.look_words), ext=os.path.splitext(f.rel)[1].lower(),
                        size=f.size, read=f.read, abspath=None, folders=folders, parsed=name,
                        custom_colours=1 if colorable else 0, colorable=colorable))
    return rows


def catalogue(pack: Pack, base_variants_only: bool = True, max_per_set: int = 0) -> List[Row]:
    """Rows for one pack (no image reads yet: ``measure`` does that). ``base_variants_only``
    keeps one look per set (fa.base_variants); ``max_per_set`` > 0 then caps each set."""
    skipped: Dict[str, int] = dict(pack.skipped)
    if pack.kind == "dungeondraft" and pack.dd is None:
        return []
    rows = _dd_rows(pack, skipped) if pack.kind == "dungeondraft" else _folder_rows(pack, skipped, base_variants_only)
    total = len(rows)
    if base_variants_only:
        cands = [fa.Candidate(rel=r.rel, folders=r.folders, name=r.parsed, extra={"row": r}) for r in rows if r.parsed]
        rows = [c.extra["row"] for c in fa.base_variants(cands)]
    if max_per_set > 0:
        seen: Dict[str, int] = {}
        kept = []
        for r in rows:
            k = f"{'/'.join(r.folders)}|{r.set_name}"
            seen[k] = seen.get(k, 0) + 1
            if seen[k] <= max_per_set:
                kept.append(r)
        rows = kept
    if total - len(rows):
        skipped["other variant (base variants only)"] = total - len(rows)
    pack.skipped = skipped
    rows.sort(key=lambda r: r.key.lower())
    return rows


def measure(row: Row, with_hash: bool) -> Optional[str]:
    """Fill width/height (image header only) and, if asked, sha256. Returns a problem or None."""
    from PIL import Image
    import io

    try:
        if row.abspath and not with_hash:
            with Image.open(row.abspath) as im:
                row.width, row.height = im.size
        else:
            data = row.read()
            with Image.open(io.BytesIO(data)) as im:
                row.width, row.height = im.size
            if with_hash:
                row.sha256 = hashlib.sha256(data).hexdigest()
    except Exception as exc:  # noqa: BLE001 - one broken file must not stop the pack
        return f"{row.key}: not a readable image ({exc})"
    if row.width > MAX_IMAGE_SIDE or row.height > MAX_IMAGE_SIDE:
        return f"{row.key}: {row.width}x{row.height} is larger than {MAX_IMAGE_SIDE} px"
    if not row.footprint:
        fp = footprint_from_size(row.width, row.height, row.pack.profile.px_per_square)
        if fp:
            row.footprint, row.footprint_derived = fp, True
    return None


def footprint_from_size(width: int, height: int, px_per_square: Optional[int]) -> Optional[Tuple[int, int]]:
    """Footprint in grid squares of an image drawn at ``px_per_square`` (FA 200): each side rounded
    to the nearest whole square (halves up), at least 1. None when the size or the scale is unknown."""
    if not (width and height and px_per_square):
        return None
    return (max(1, int(width / px_per_square + 0.5)), max(1, int(height / px_per_square + 0.5)))


def scan(root: str, base_variants_only: bool = True, max_per_set: int = 0,
         only: Optional[Sequence[str]] = None) -> Iterator[Tuple[Pack, List[Row]]]:
    for pack in discover(root, only=only):
        yield pack, catalogue(pack, base_variants_only, max_per_set)
