"""Step 9 of Plan/05 §4.1: pack the Wonderdraft stamps into per-set sprite atlases.

Input: ``assets/editor/wonderdraft/manifest.json`` + ``png/`` (steps 1-8).
Output: ``assets/editor/atlases/``

    <pack>/<set>.png [, <set>-1.png, <set>-2.png ...]   one page per sheet, <= 4096 px a side
    <pack>/<set>.json                                     frames + set metadata (FRAME_FORMAT)
    index.json                                            every set, every single-image asset,
                                                          every excluded image, totals - the
                                                          seed script's (step 10) only input
    report.md                                             pages / fill per set, exclusions

What goes where
* **stamps** (sprites/mountains|trees|symbols, packs/<name>/sprites/*) -> atlases, one per
  (pack, set). Pack = ``default`` for the base game, the pack folder slugged otherwise.
* **singles** - textures (ground/water), path styles, region borders, 9-patch frames and boxes,
  coastline patterns, brushes: they tile or 9-patch, so an atlas would break their wrapping.
  Listed in index.json for seeding as individual images.
* **excluded** - ``textures/trees`` colour masks (byte-identical to the sprite: Wonderdraft
  tints in a shader), app UI chrome (icons, cursors, branding) and engine-internal shader
  inputs. Each with its reason.

Anchors (the stamp's placement point, as a fraction of its *untrimmed* source size): a
Wonderdraft symbol is a Godot ``Sprite`` with ``centered = true`` and the set's
``.wonderdraft_symbols`` ``offset_x/offset_y`` as its ``offset``, so the placement point sits
at ``(w/2 - offset_x, h/2 - offset_y)`` in image pixels:

    anchor_x = 0.5 - offset_x / w        anchor_y = 0.5 - offset_y / h

Trees (offset_y -35 on a 92 px palm -> 0.88) land on the trunk; sets with offset 0 (clouds,
grass, dunes, farm villages, Arabia) are drawn centred by Wonderdraft, so they get 0.5/0.5 -
the same point a ``.wonderdraft_map`` import will store their positions at. A set-wide offset
on a shorter-than-usual sprite can put the anchor slightly outside the image (hatch_ash
~1.06); that is faithful, not clamped. Only a stamp with no metadata at all gets the plain
(0.5, 1.0) default. ``radius`` (Wonderdraft's scatter spacing) is kept in the frame.

Duplicates: byte-identical PNGs (sha256) inside one set share one packed rect and every name
gets a frame pointing at it. Across sets each atlas stays self-contained (loading a set never
needs another set's sheet); the seed dedupes the image file itself by sha256.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import time
from collections import Counter, OrderedDict, defaultdict
from typing import Dict, List, Optional, Tuple

from PIL import Image

from . import atlas

HERE = os.path.dirname(os.path.abspath(__file__))
MAINT = os.path.normpath(os.path.join(HERE, "..", ".."))
ASSETS_DIR = os.path.join(MAINT, "assets")
WD_DIR = os.path.join(ASSETS_DIR, "editor", "wonderdraft")
ATLAS_DIR = os.path.join(ASSETS_DIR, "editor", "atlases")

MAX_SIZE = 4096
PAD = 2
FRAME_FORMAT = 1

# manifest kind -> editor_assets.kind for images seeded one per file
SINGLE_KINDS = {
    "texture": "texture",
    "path_style": "path_style",
    "region_border": "region_border",
    "frame_9patch": "frame",
    "box_9patch": "box",
    "coastline_pattern": "pattern",
    "brush": "brush",
}
DROP_TAGS = {"mask_identical_to_sprite"}
EXCLUDED_KINDS = {
    "colour_mask": "textures/trees colour mask is byte-identical to its sprites/trees sprite "
                   "(Wonderdraft tints in colorize.shader); colour_mask_asset_id stays NULL",
    "ui": "Wonderdraft's own UI chrome (icons / cursors / branding), not map art",
    "engine_texture": "engine-internal shader input (HDR lut, gradient, river glow), not catalogue art",
}


def slugify(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s or "set"


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def rel_path(path: str) -> str:
    return path[len("res://"):] if path.startswith("res://") else path


def pack_of(row: dict) -> Tuple[str, str]:
    """(pack slug, pack display name)."""
    p = rel_path(row["path"]).split("/")
    if p[0] == "packs":
        return slugify(p[1]), p[1]
    return "default", "Wonderdraft"


def stamp_category(row: dict) -> str:
    """mountains / trees / symbols. For pack stamps the manifest's category is the pack name;
    the pack has its own column, so the category is the sprite group inside the pack."""
    p = rel_path(row["path"]).split("/")
    if p[0] == "packs":
        return p[3]
    return row["category"]


def frame_name(row: dict) -> str:
    return os.path.splitext(rel_path(row["path"]).rsplit("/", 1)[-1])[0]


def custom_colour_count(draw_mode: Optional[str]) -> int:
    # custom_colors.shader and custom_colors_2.shader both expose tint_r / tint_g / tint_b.
    return 3 if (draw_mode or "").startswith("custom_colors") else 0


def anchor_for(row: dict) -> Tuple[float, float, str]:
    meta = row.get("symbol_meta")
    if not meta:
        return 0.5, 1.0, "default"
    w, h = row["width"], row["height"]
    ox, oy = float(meta.get("offset_x") or 0), float(meta.get("offset_y") or 0)
    return round(0.5 - ox / w, 4), round(0.5 - oy / h, 4), "wonderdraft_offset"


def _common(values):
    c = Counter(json.dumps(v) for v in values)
    return json.loads(c.most_common(1)[0][0]), len(c) == 1


def build_frames_doc(pack_slug: str, pack_name: str, set_name: str, set_slug: str, rows: List[dict],
                     pages: List[atlas.Page], page_files: List[str], placements_by_sha: Dict[str, Tuple[int, int, int]],
                     trims: Dict[str, Tuple[int, int, int, int]], sha_of: Dict[str, str],
                     sizes: Dict[str, Tuple[int, int]]) -> dict:
    """The <set>.json document. ``placements_by_sha[sha] = (page, x, y)``,
    ``trims[sha] = (trim_x, trim_y, w, h)``."""
    tags_lists = [r["tags"] for r in rows]
    common_tags = [t for t in tags_lists[0] if all(t in tl for tl in tags_lists[1:])]
    paintable, _ = _common([bool(r["paintable"]) for r in rows])
    draw_mode, _ = _common([r.get("draw_mode") for r in rows])
    display, _ = _common([(r.get("symbol_meta") or {}).get("name") or r.get("display_name") for r in rows])
    category = stamp_category(rows[0])
    first_name_by_sha: Dict[str, str] = {}
    frames = []
    for r in sorted(rows, key=lambda r: frame_name(r).lower()):
        sha = sha_of[r["path"]]
        page, x, y = placements_by_sha[sha]
        tx, ty, w, h = trims[sha]
        ax, ay, src = anchor_for(r)
        f = OrderedDict(name=frame_name(r), page=page, x=x, y=y, w=w, h=h,
                        trimmed=(tx, ty, w, h) != (0, 0, r["width"], r["height"]),
                        trim_x=tx, trim_y=ty, sourceW=r["width"], sourceH=r["height"],
                        anchor_x=ax, anchor_y=ay, anchor_source=src)
        meta = r.get("symbol_meta") or {}
        if meta.get("radius") is not None:
            f["radius"] = meta["radius"]
        f["pck_path"] = r["path"]
        f["png"] = r["png"]
        f["sha256"] = sha
        if sha in first_name_by_sha:
            f["duplicate_of"] = first_name_by_sha[sha]
        else:
            first_name_by_sha[sha] = f["name"]
        extra = [t for t in r["tags"] if t not in common_tags]
        if extra:
            f["tags"] = extra
        if bool(r["paintable"]) != paintable:
            f["paintable"] = bool(r["paintable"])
        if r.get("draw_mode") != draw_mode:
            f["draw_mode"] = r.get("draw_mode")
            f["custom_colours"] = custom_colour_count(r.get("draw_mode"))
        frames.append(f)
    page_docs = []
    for i, (p, fname) in enumerate(zip(pages, page_files)):
        keys = list(p.placements)
        page_docs.append(OrderedDict(index=i, file=fname, width=p.width, height=p.height,
                                     sprites=len(keys), fill=round(atlas.page_fill(p, sizes), 4)))
    return OrderedDict(
        format=FRAME_FORMAT, source="wonderdraft", pack=pack_slug, pack_name=pack_name,
        set=set_slug, set_name=set_name, display_name=display, kind="stamp", category=category,
        tags=common_tags, paintable=paintable, draw_mode=draw_mode,
        custom_colours=custom_colour_count(draw_mode),
        padding=PAD, extrude=PAD, max_size=MAX_SIZE,
        coords="x/y/w/h = the trimmed sprite's rect on its page (inside the padding); trim_x/trim_y = "
               "where that rect sits in the source image; anchor_x/anchor_y = placement point as a "
               "fraction of sourceW/sourceH",
        pages=page_docs, frames=frames,
    )


def run(wd_dir: str = WD_DIR, out_dir: str = ATLAS_DIR, max_size: int = MAX_SIZE, pad: int = PAD) -> dict:
    t0 = time.time()
    manifest = json.load(open(os.path.join(wd_dir, "manifest.json"), encoding="utf-8"))
    images = [r for r in manifest if r.get("status") == "decoded"]
    for r in images:  # sign-off bookkeeping tags are not catalogue tags
        r["tags"] = [t for t in r["tags"] if t not in DROP_TAGS]
    stamps = [r for r in images if r["kind"] == "stamp"]

    if os.path.isdir(out_dir):
        shutil.rmtree(out_dir)
    os.makedirs(out_dir)

    sha_of = {r["path"]: sha256_file(os.path.join(wd_dir, r["png"])) for r in images}

    # ------------------------------------------------------------- group stamps by (pack, set)
    groups: Dict[Tuple[str, str], List[dict]] = defaultdict(list)
    pack_names: Dict[str, str] = {}
    for r in stamps:
        slug, name = pack_of(r)
        pack_names[slug] = name
        groups[(slug, r["set"])].append(r)
    set_slugs: Dict[Tuple[str, str], str] = {}
    for (pack, set_name) in groups:
        s = slugify(set_name)
        if s in {v for (p, _), v in set_slugs.items() if p == pack}:
            raise ValueError(f"set slug collision in {pack}: {s}")
        set_slugs[(pack, set_name)] = s

    sets_out = []
    problems: List[str] = []
    frames_total = rects_total = 0
    packed_paths = set()
    for (pack, set_name) in sorted(groups, key=lambda k: (k[0] != "default", k[0], k[1].lower())):
        rows = groups[(pack, set_name)]
        set_slug = set_slugs[(pack, set_name)]
        # One rect per distinct image in the set.
        imgs: Dict[str, Image.Image] = {}
        trims: Dict[str, Tuple[int, int, int, int]] = {}
        sources: Dict[str, Image.Image] = {}
        for r in rows:
            sha = sha_of[r["path"]]
            if sha in imgs:
                continue
            src = Image.open(os.path.join(wd_dir, r["png"])).convert("RGBA")
            cropped, tx, ty = atlas.trim(src)
            imgs[sha], sources[sha] = cropped, src
            trims[sha] = (tx, ty, cropped.width, cropped.height)
        sizes = {sha: im.size for sha, im in imgs.items()}
        pages = atlas.pack_pages([(sha, w, h) for sha, (w, h) in sizes.items()], max_size, pad)
        problems += [f"{pack}/{set_slug}: {p}" for p in atlas.check_layout(pages, sizes, pad, max_size)]

        os.makedirs(os.path.join(out_dir, pack), exist_ok=True)
        page_files = [f"{set_slug}.png" if i == 0 else f"{set_slug}-{i}.png" for i in range(len(pages))]
        placements_by_sha = {}
        for i, (p, fname) in enumerate(zip(pages, page_files)):
            sheet = atlas.compose_page(p, imgs, pad)
            sheet.save(os.path.join(out_dir, pack, fname), optimize=False, compress_level=9)
            for sha, (x, y) in p.placements.items():
                placements_by_sha[sha] = (i, x, y)

        doc = build_frames_doc(pack, pack_names[pack], set_name, set_slug, rows, pages, page_files,
                               placements_by_sha, trims, sha_of, sizes)
        with open(os.path.join(out_dir, pack, f"{set_slug}.json"), "w", encoding="utf-8") as fh:
            json.dump(doc, fh, indent=1, ensure_ascii=False)

        # Round trip: re-read the written pages and compare every frame with its source PNG.
        sheets = [Image.open(os.path.join(out_dir, pack, f)).convert("RGBA") for f in page_files]
        for f in doc["frames"]:
            src = sources[f["sha256"]]
            region = sheets[f["page"]].crop((f["x"], f["y"], f["x"] + f["w"], f["y"] + f["h"]))
            want = src.crop((f["trim_x"], f["trim_y"], f["trim_x"] + f["w"], f["trim_y"] + f["h"]))
            if region.tobytes() != want.tobytes():
                problems.append(f"{pack}/{set_slug}/{f['name']}: atlas pixels differ from source")
            if f["trimmed"]:
                # Everything trimmed away must be fully transparent.
                mask = Image.new("L", src.size, 255)
                mask.paste(0, (f["trim_x"], f["trim_y"], f["trim_x"] + f["w"], f["trim_y"] + f["h"]))
                outside = Image.new("L", src.size, 0)
                outside.paste(src.getchannel("A"), (0, 0), mask)
                if outside.getbbox() is not None:
                    problems.append(f"{pack}/{set_slug}/{f['name']}: trimmed margin is not transparent")
            packed_paths.add(f["pck_path"])
        frames_total += len(doc["frames"])
        rects_total += len(imgs)
        sets_out.append(OrderedDict(
            pack=pack, pack_name=pack_names[pack], set=set_slug, set_name=set_name, category=doc["category"],
            json=f"{pack}/{set_slug}.json", pages=[pg["file"] for pg in doc["pages"]],
            page_sizes=[[pg["width"], pg["height"]] for pg in doc["pages"]],
            frames=len(doc["frames"]), rects=len(imgs),
            fill=[pg["fill"] for pg in doc["pages"]],
            fill_overall=round(sum(w * h for w, h in sizes.values()) /
                               float(sum(pg["width"] * pg["height"] for pg in doc["pages"])), 4),
        ))

    # ------------------------------------------------------------- singles and exclusions
    singles, excluded = [], []
    for r in images:
        if r["kind"] == "stamp":
            continue
        if r["kind"] in SINGLE_KINDS:
            singles.append(OrderedDict(
                pck_path=r["path"], png=r["png"], sha256=sha_of[r["path"]], kind=SINGLE_KINDS[r["kind"]],
                wd_kind=r["kind"], category=r["category"], set=r["set"], name=frame_name(r),
                tags=r["tags"], width=r["width"], height=r["height"], paintable=bool(r["paintable"]),
                draw_mode=r.get("draw_mode"), custom_colours=custom_colour_count(r.get("draw_mode")),
                ninepatch_margin=r.get("ninepatch_margin"),
            ))
        else:
            excluded.append(OrderedDict(pck_path=r["path"], kind=r["kind"],
                                        reason=EXCLUDED_KINDS.get(r["kind"], f"unhandled kind {r['kind']!r}")))
            if r["kind"] not in EXCLUDED_KINDS:
                problems.append(f"{r['path']}: kind {r['kind']} is neither packed, single nor excluded")

    # ------------------------------------------------------------- accounting
    unpacked_stamps = [r["path"] for r in stamps if r["path"] not in packed_paths]
    if unpacked_stamps:
        problems.append(f"{len(unpacked_stamps)} stamps neither packed nor excluded: {unpacked_stamps[:5]}")
    if frames_total != len(stamps):
        problems.append(f"frames {frames_total} != stamps {len(stamps)}")
    if frames_total + len(singles) + len(excluded) != len(images):
        problems.append("packed + singles + excluded != decoded images")

    pages_total = sum(len(s["pages"]) for s in sets_out)
    sheet_px = sum(w * h for s in sets_out for w, h in s["page_sizes"])
    sprite_px = sum(s["fill_overall"] * sum(w * h for w, h in s["page_sizes"]) for s in sets_out)
    dup_within = frames_total - rects_total
    totals = OrderedDict(
        decoded_images=len(images), stamps=len(stamps), frames=frames_total, packed_rects=rects_total,
        duplicate_frames_sharing_a_rect=dup_within, sets=len(sets_out), packs=len(pack_names),
        pages=pages_total, sheet_pixels=sheet_px, fill_overall=round(sprite_px / sheet_px, 4) if sheet_px else 0,
        singles=len(singles), excluded=len(excluded),
        excluded_by_kind=dict(Counter(e["kind"] for e in excluded)),
        singles_by_kind=dict(Counter(s["kind"] for s in singles)),
        distinct_sha256_seeded=len({sha_of[r["path"]] for r in stamps} | {s["sha256"] for s in singles}),
        sums_ok=not problems, seconds=round(time.time() - t0, 1),
    )
    index = OrderedDict(format=FRAME_FORMAT, generated_at=time.strftime("%Y-%m-%dT%H:%M:%S"),
                        source="wonderdraft", wonderdraft_dir=os.path.relpath(wd_dir, ASSETS_DIR).replace("\\", "/"),
                        max_size=max_size, padding=pad, totals=totals, problems=problems,
                        sets=sets_out, singles=singles, excluded=excluded)
    with open(os.path.join(out_dir, "index.json"), "w", encoding="utf-8") as fh:
        json.dump(index, fh, indent=1, ensure_ascii=False)
    write_report(index, os.path.join(out_dir, "report.md"))
    return index


def write_report(index: dict, path: str) -> None:
    t = index["totals"]
    L = ["# Wonderdraft sprite atlases (Phase 0A, step 9)", "",
         f"Max page {index['max_size']} px, {index['padding']} px padding filled by edge extrusion, "
         "no rotation, MaxRects best-short-side-fit; single-page sets get the smallest square that fits, "
         "cropped to what it uses.", "",
         "| | count |", "|---|---|"]
    for k in ("decoded_images", "stamps", "frames", "packed_rects", "duplicate_frames_sharing_a_rect",
              "packs", "sets", "pages", "fill_overall", "singles", "excluded", "distinct_sha256_seeded"):
        L.append(f"| {k} | {t[k]} |")
    L.append(f"| frames + singles + excluded | {t['frames'] + t['singles'] + t['excluded']} "
             f"{'= decoded ✔' if t['frames'] + t['singles'] + t['excluded'] == t['decoded_images'] else '≠ decoded ✘'} |")
    L += ["", f"Problems: {len(index['problems'])}" + ("" if not index["problems"] else ""), ""]
    L += [f"- {p}" for p in index["problems"][:50]]
    L += ["", "## Sets", "", "| pack | set | category | frames | rects | pages | page sizes | fill |",
          "|---|---|---|---|---|---|---|---|"]
    for s in index["sets"]:
        sizes = ", ".join(f"{w}×{h}" for w, h in s["page_sizes"])
        fills = ", ".join(f"{f:.0%}" for f in s["fill"])
        L.append(f"| {s['pack']} | {s['set_name']} | {s['category']} | {s['frames']} | {s['rects']} | "
                 f"{len(s['pages'])} | {sizes} | {fills} |")
    L += ["", "## Singles (seeded one image each)", "", "| kind | count |", "|---|---|"]
    L += [f"| {k} | {v} |" for k, v in sorted(t["singles_by_kind"].items())]
    L += ["", "## Excluded", "", "| kind | count | reason |", "|---|---|---|"]
    for k, v in sorted(t["excluded_by_kind"].items()):
        L.append(f"| {k} | {v} | {EXCLUDED_KINDS.get(k, '?')} |")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(L) + "\n")
