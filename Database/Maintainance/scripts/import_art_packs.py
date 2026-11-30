"""Import art packs (Forgotten Adventures' WebP/PNG tree, ``.dungeondraft_pack`` files) into the
map editor's stamp catalogue (Plan/09 ART2).

**Dry run by default**: scans, categorises, measures and reports - it never connects to the
database. ``--write`` does the real seed:

* an ``assets`` row per distinct image (asset_type 'editor_asset', source 'art-pack'). A file
  that already sits under the assets dir (the default art-packs root does) is referenced IN PLACE
  (storage_path = its path relative to the assets dir), so 2.6 GB of art is not copied twice; a
  file outside it (another ``--root``, a Dungeondraft pack entry) is copied to
  ``<assets>/editor/art-packs/_store/<sha256>.<ext>``. Matched on sha256.
* an ``editor_assets`` row per stamp: kind 'stamp', source ``art-pack:<pack>`` / ``dd-pack:<id>``,
  keyed on ``raw_data.pack_key``; raw_data carries style, pxPerSquare, footprint, licence,
  licence_url, licence_checked, credit, source_url and the file path. Anchor (0.5, 0.5).
  ``default_scale`` is 1.0 on INSERT: the editor scales a battlemap stamp by project pxPerSquare /
  raw_data.pxPerSquare (Plan/09 §5.2). Rows still at the old 140 / pxPerSquare stopgap (0.7 for
  FA) are reset to 1.0; any other value is user state and never overwritten.

Curation (Plan/09 §7, in ``importer/art_packs/categories.py``): the FA horror biome and any
``Gore`` / ``Corpses`` / ``Flesh`` folder are tagged ``content:gore`` (hidden by default in the
browser); crops are nature; FA's ``!Effects`` tree (bar its webs) is category ``effects``; a
file name without a ``WxH`` footprint gets one from the image size / pxPerSquare
(``raw_data.footprint_source = "image"``).

Idempotent: a second ``--write`` inserts nothing. ``--prune`` deletes this importer's rows whose
file is gone, and never runs when the root folder is missing (that would read as "every pack is
gone").

    Database/Maintainance/.venv/Scripts/python.exe -I Database/Maintainance/scripts/import_art_packs.py
        [--root DIR] [--pack KEY ...] [--write] [--all-variants] [--max-per-set N] [--prune]
        [--hash] [--contact-sheets DIR] [--json]
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from collections import Counter
from typing import Dict, List, Optional, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)  # Database/Maintainance
REPO = os.path.dirname(os.path.dirname(ROOT))
sys.path.insert(0, ROOT)
sys.path.insert(0, HERE)

from importer.art_packs import catalogue as cat  # noqa: E402
from importer.art_packs.categories import BATTLEMAP_CATEGORIES, GORE_TAG  # noqa: E402

ASSET_SOURCE = "art-pack"
STORE_DIR = "editor/art-packs/_store"
#: New rows: 1.0. The editor sizes a battlemap stamp by project pxPerSquare / raw_data.pxPerSquare
#: (Plan/09 §5.2), so a 1x1 FA barrel lands on one square at any grid size.
DEFAULT_SCALE = 1.0
#: The old stopgap: rows were inserted at 140 (the editor's default grid) / pxPerSquare = 0.7 for
#: FA. ``write_db`` resets exactly that value to DEFAULT_SCALE.
STOPGAP_BATTLEMAP_PX = 140
SOURCE_PREFIXES = ("art-pack:", "dd-pack:")

#: Plan/09 §4 battlemap targets. The last three are not browser categories: they are counted from
#: folders / sub tags, to see whether the pack covers them.
TARGETS: List[Tuple[str, int]] = [
    ("furniture", 150), ("containers", 60), ("lighting", 40), ("nature", 200), ("rocks", 80), ("doors", 30),
    ("structures", 60), ("clutter", 200), ("water", 30), ("ship / dock", 40), ("town / market", 60),
    ("alchemy / arcane", 30),
]
_GROUP_RULES = {
    "ship / dock": ({"boats", "fishing", "docks", "piers", "ships"}, {"boat", "rowboat", "canoe", "ship", "mast", "anchor", "cannon", "dock", "pier", "net"}),
    "town / market": ({"carts and wagons", "signs and boards", "stalls", "market", "wheelbarrows", "tarps", "hay"},
                      {"stall", "booth", "cart", "wagon", "carriage", "signpost", "sign", "hay", "fence", "awning", "wheelbarrow"}),
    "alchemy / arcane": ({"alchemy", "magic circles", "magic items", "orreries"}, {"cauldron", "alembic", "circle", "orrery", "orb", "potion", "beaker"}),
}


def group_of(row: "cat.Row") -> Optional[str]:
    keys = {" ".join(cat.cats.name_words(f)) for f in row.folders}
    for g, (folders, subs) in _GROUP_RULES.items():
        if keys & folders or (row.sub in subs):
            return g
    return None


def default_assets_dir() -> str:
    env = os.environ.get("WW_ASSETS_DIR")
    if env:  # relative values are relative to Server/, as in app/core/config.py
        return os.path.normpath(os.path.join(REPO, "Server", env)) if not os.path.isabs(env) else env
    return os.path.join(ROOT, "assets")


# ------------------------------------------------------------------------------ report

def summarise(rows: List["cat.Row"]) -> dict:
    by_cat = Counter(r.category for r in rows)
    by_sub = Counter(r.sub or "(none)" for r in rows)
    by_group = Counter(g for g in (group_of(r) for r in rows) if g)
    by_biome = Counter(t.split(":", 1)[1] for r in rows for t in r.tags if t.startswith("biome:"))
    sets = len({(r.pack.profile.key, "/".join(r.folders), r.set_name) for r in rows})
    targets = []
    for name, want in TARGETS:
        have = by_cat.get(name, 0) if name in BATTLEMAP_CATEGORIES else by_group.get(name, 0)
        targets.append({"category": name, "target": want, "have": have, "ok": have >= want})
    return {"rows": len(rows), "sets": sets, "categories": dict(by_cat.most_common()),
            "subs": dict(by_sub.most_common()), "groups": dict(by_group), "biomes": dict(by_biome.most_common()),
            "targets": targets, "bytes": sum(r.size for r in rows),
            "no_footprint": sum(1 for r in rows if not r.footprint),
            "footprint_from_image": sum(1 for r in rows if r.footprint_derived),
            "gore": sum(1 for r in rows if GORE_TAG in r.tags)}


# ------------------------------------------------------------------------------ contact sheets

def contact_sheets(rows: List["cat.Row"], out_dir: str, per_category: int = 48, thumb: int = 112) -> List[str]:
    """One PNG per category: ``per_category`` stamps spread evenly over the category's sorted rows,
    on a checkerboard (transparent art reads on it), each labelled with sub tag and footprint."""
    from PIL import Image, ImageDraw
    import io

    os.makedirs(out_dir, exist_ok=True)
    written = []
    by_cat: Dict[str, List["cat.Row"]] = {}
    for r in rows:
        by_cat.setdefault(r.category, []).append(r)
    cols, label_h, pad = 8, 26, 6
    for category, items in sorted(by_cat.items()):
        items.sort(key=lambda r: r.key)
        n = min(per_category, len(items))
        pick = [items[int(i * len(items) / n)] for i in range(n)] if n else []
        rows_n = (len(pick) + cols - 1) // cols
        cell_w, cell_h = thumb + pad * 2, thumb + label_h + pad * 2
        sheet = Image.new("RGBA", (cols * cell_w, rows_n * cell_h + 30), (40, 40, 40, 255))
        d = ImageDraw.Draw(sheet)
        d.text((8, 8), f"{category}: {len(items)} rows (showing {len(pick)})", fill=(255, 255, 255, 255))
        for i, r in enumerate(pick):
            x, y = (i % cols) * cell_w + pad, (i // cols) * cell_h + pad + 30
            for cy in range(0, thumb, 14):
                for cx in range(0, thumb, 14):
                    shade = 150 if (cx // 14 + cy // 14) % 2 else 120
                    d.rectangle([x + cx, y + cy, x + min(cx + 13, thumb - 1), y + min(cy + 13, thumb - 1)], fill=(shade, shade, shade, 255))
            try:
                with Image.open(io.BytesIO(r.read())) as im:
                    im = im.convert("RGBA")
                    im.thumbnail((thumb, thumb))
                    sheet.alpha_composite(im, (x + (thumb - im.width) // 2, y + (thumb - im.height) // 2))
            except Exception:  # noqa: BLE001
                d.text((x + 4, y + 4), "unreadable", fill=(255, 80, 80, 255))
            fp = f"{r.footprint[0]}x{r.footprint[1]}" if r.footprint else "?"
            d.text((x, y + thumb + 1), (r.sub or "-")[:14] + " " + fp, fill=(255, 230, 150, 255))
            d.text((x, y + thumb + 13), r.name[:19], fill=(200, 200, 200, 255))
        path = os.path.join(out_dir, f"contact_{category}.png")
        sheet.convert("RGB").save(path, optimize=True)
        written.append(path)
    return written


# ------------------------------------------------------------------------------ database

COLS = ("kind", "pack", "set_name", "category", "name", "tags", "asset_id", "width", "height", "anchor_x",
        "anchor_y", "paintable", "custom_colours", "raw_data")
CASTS = {"tags": "::text[]", "raw_data": "::jsonb", "anchor_x": "::real", "anchor_y": "::real", "asset_id": "::uuid",
         "width": "::int", "height": "::int", "custom_colours": "::int", "paintable": "::boolean"}


def storage_for(row: "cat.Row", assets_dir: str) -> Tuple[str, bool]:
    """(storage_path relative to the assets dir, needs_copy)."""
    if row.abspath:
        rel = os.path.relpath(os.path.abspath(row.abspath), os.path.abspath(assets_dir))
        if not rel.startswith("..") and not os.path.isabs(rel):
            return rel.replace(os.sep, "/"), False
    return f"{STORE_DIR}/{row.sha256}{row.ext}", True


def ensure_image(cur, assets_dir: str, row: "cat.Row", cache: dict) -> str:
    if row.sha256 in cache:
        return cache[row.sha256]
    cur.execute("SELECT id FROM assets WHERE sha256 = %s", (row.sha256,))
    hit = cur.fetchone()
    if hit:
        cache[row.sha256] = hit[0]
        return hit[0]
    storage_path, copy = storage_for(row, assets_dir)
    if copy:
        full = os.path.join(assets_dir, *storage_path.split("/"))
        os.makedirs(os.path.dirname(full), exist_ok=True)
        if not os.path.isfile(full):
            tmp = full + ".tmp"
            with open(tmp, "wb") as fh:
                fh.write(row.read())
            os.replace(tmp, full)
    mime = {".png": "image/png", ".webp": "image/webp"}.get(row.ext, "image/jpeg")
    cur.execute(
        """INSERT INTO assets (filename, storage_path, asset_type, mime_type, width, height, file_size,
                               sha256, source, source_path, raw_data)
           VALUES (%s, %s, 'editor_asset', %s, %s, %s, %s, %s, %s, %s, %s::jsonb) RETURNING id""",
        (os.path.basename(row.rel), storage_path, mime, row.width, row.height, row.size, row.sha256,
         ASSET_SOURCE, row.key, json.dumps({"pack_key": row.key, "copied": copy})),
    )
    cache[row.sha256] = cur.fetchone()[0]
    return cache[row.sha256]


def values(r: "cat.Row", asset_id, storage_rel: str) -> tuple:
    return (r.kind, r.pack.profile.key, r.set_name, r.category, r.name, r.tags, str(asset_id), r.width, r.height,
            r.anchor_x, r.anchor_y, False, r.custom_colours, json.dumps(r.raw(storage_rel), sort_keys=True))


def write_db(packs_rows, assets_dir: str, prune: bool, root_ok: bool, summary: dict) -> None:
    import psycopg2
    from seed_editor_assets import db_settings, table_ready

    conn = psycopg2.connect(**db_settings())
    try:
        cur = conn.cursor()
        missing = table_ready(cur)
        if missing:
            summary.update(ok=False)
            summary["problems"].append("not ready: " + ", ".join(missing))
            return
        cur.execute("SELECT raw_data->>'pack_key', id FROM editor_assets WHERE (source LIKE %s OR source LIKE %s) "
                    "AND raw_data ? 'pack_key'", ("art-pack:%", "dd-pack:%"))
        existing = dict(cur.fetchall())
        # Plan/09 §5.2: rows seeded with the old 140 / pxPerSquare stopgap scale go back to 1.0 (the
        # editor now scales by project pxPerSquare / raw_data.pxPerSquare). Any other value is the
        # user's own and stays.
        for pack, _rows in packs_rows:
            px = pack.profile.px_per_square
            if px:
                cur.execute("UPDATE editor_assets SET default_scale = %s::real WHERE source = %s "
                            "AND abs(default_scale - %s) < 1e-4",
                            (DEFAULT_SCALE, pack.profile.source, round(STOPGAP_BATTLEMAP_PX / px, 4)))
                summary["rescaled"] += cur.rowcount
        cache: dict = {}
        seen = set()
        ph = ", ".join(f"%s{CASTS.get(c, '')}" for c in COLS)
        n = 0
        for pack, rows in packs_rows:
            for r in rows:
                seen.add(r.key)
                asset_id = ensure_image(cur, assets_dir, r, cache)
                storage_rel, _ = storage_for(r, assets_dir)
                vals = values(r, asset_id, storage_rel)
                ea = existing.get(r.key)
                if ea is None:
                    cur.execute(f"INSERT INTO editor_assets (source, default_scale, {', '.join(COLS)}) "
                                f"VALUES (%s, %s::real, {ph})", (r.source, DEFAULT_SCALE) + vals)
                    summary["inserted"] += 1
                else:
                    cur.execute(
                        f"UPDATE editor_assets SET (source, {', '.join(COLS)}) = (%s, {ph}) "
                        f"WHERE id = %s AND (source, {', '.join(COLS)}) IS DISTINCT FROM (%s, {ph})",
                        (r.source,) + vals + (ea,) + (r.source,) + vals)
                    summary["updated" if cur.rowcount else "unchanged"] += 1
                n += 1
                if n % 5000 == 0:
                    conn.commit()  # long seeds: keep progress, the run is idempotent anyway
                    print(f"  ... {n} rows", flush=True)
        if prune and root_ok:
            stale = [str(i) for k, i in existing.items() if k not in seen]
            if stale:
                cur.execute("DELETE FROM editor_assets WHERE id = ANY(%s::uuid[])", (stale,))
                summary["pruned"] = cur.rowcount
            cur.execute("""DELETE FROM assets a WHERE a.asset_type = 'editor_asset' AND a.source = %s
                           AND NOT EXISTS (SELECT 1 FROM editor_assets e WHERE e.asset_id = a.id OR e.colour_mask_asset_id = a.id)
                           RETURNING storage_path""", (ASSET_SOURCE,))
            gone = [p for (p,) in cur.fetchall()]
        else:
            gone = []
        conn.commit()
        for p in gone:  # only copies in _store are ours to delete; in-place files belong to the pack
            if p.startswith(STORE_DIR + "/"):
                full = os.path.join(assets_dir, *p.split("/"))
                if os.path.isfile(full):
                    os.remove(full)
    finally:
        conn.close()


# ------------------------------------------------------------------------------ main

def run(root: str, assets_dir: str, write: bool, base_only: bool, max_per_set: int, prune: bool, with_hash: bool,
        only: Optional[List[str]], sheets: Optional[str]) -> dict:
    t0 = time.time()
    root_ok = bool(root) and os.path.isdir(root)
    summary: dict = {"ok": True, "mode": "write" if write else "dry-run", "root": root if root_ok else None,
                     "base_variants_only": base_only, "max_per_set": max_per_set, "packs": [], "inserted": 0,
                     "updated": 0, "unchanged": 0, "pruned": 0, "rescaled": 0, "problems": []}
    packs_rows = []
    all_rows: List["cat.Row"] = []
    for pack, rows in cat.scan(root, base_only, max_per_set, only):
        good = []
        for r in rows:
            problem = cat.measure(r, with_hash or write)
            if problem:
                summary["problems"].append(problem)
            else:
                good.append(r)
        packs_rows.append((pack, good))
        all_rows.extend(good)
        summary["packs"].append({"key": pack.profile.key, "source": pack.profile.source, "kind": pack.kind,
                                 "files": len(pack.files), "rows": len(good), "skipped": pack.skipped})
    summary["report"] = summarise(all_rows)
    if sheets:
        summary["contact_sheets"] = contact_sheets(all_rows, sheets)
    if write:
        write_db(packs_rows, assets_dir, prune, root_ok, summary)
    summary["seconds"] = round(time.time() - t0, 1)
    return summary


def print_summary(s: dict) -> None:
    print(f"root: {s['root'] or '(missing)'}   mode: {s['mode']}   base variants only: {s['base_variants_only']}"
          + (f"   max per set: {s['max_per_set']}" if s["max_per_set"] else ""))
    for p in s["packs"]:
        print(f"  {p['key']:28} {p['kind']:12} {p['files']:7} files -> {p['rows']:6} stamps")
        for reason, n in sorted(p["skipped"].items(), key=lambda kv: -kv[1]):
            print(f"      skipped {n:7}  {reason}")
    rep = s["report"]
    print(f"stamps: {rep['rows']} in {rep['sets']} sets, {rep['bytes'] / 1e6:.0f} MB, {rep['no_footprint']} without a footprint"
          f" ({rep['footprint_from_image']} footprints from the image size), {rep['gore']} tagged {GORE_TAG}")
    print("vs Plan/09 §4 battlemap targets:")
    for t in rep["targets"]:
        print(f"  {t['category']:18} {t['have']:7} / {t['target']:4}  {'ok' if t['ok'] else 'SHORT'}")
    other = {k: v for k, v in rep["categories"].items() if k not in {t['category'] for t in rep['targets']}}
    if other:
        print("  other categories:  " + ", ".join(f"{k} {v}" for k, v in other.items()))
    print("biomes: " + ", ".join(f"{k} {v}" for k, v in rep["biomes"].items()))
    print("top sub tags: " + ", ".join(f"{k} {v}" for k, v in list(rep["subs"].items())[:80]))
    for path in s.get("contact_sheets", []):
        print(f"contact sheet: {path}")
    if s["mode"] == "write":
        print(f"editor_assets: {s['inserted']} inserted, {s['updated']} updated, {s['unchanged']} unchanged, {s['pruned']} pruned"
              f", {s['rescaled']} reset from the 0.7 stopgap scale")
    for msg in s["problems"][:30]:
        print("  ! " + msg)
    if len(s["problems"]) > 30:
        print(f"  ! ... {len(s['problems']) - 30} more")
    print(f"{s['seconds']} s")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", default=None, help="art-packs folder (default WW_ART_PACKS or Database/Maintainance/assets/editor/art-packs)")
    ap.add_argument("--assets-dir", default=None, help="WorldWatcher assets dir (default WW_ASSETS_DIR or Database/Maintainance/assets)")
    ap.add_argument("--pack", action="append", default=None, help="only this pack (key or folder name); repeatable")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="scan and report only, no database (the default)")
    mode.add_argument("--write", action="store_true", help="really seed assets + editor_assets")
    ap.add_argument("--all-variants", action="store_true", help="import every look/colour, not one per object set")
    ap.add_argument("--max-per-set", type=int, default=0, help="cap the stamps kept per set (0 = no cap)")
    ap.add_argument("--prune", action="store_true", help="with --write: delete this importer's rows whose file is gone")
    ap.add_argument("--hash", action="store_true", help="sha256 every file in a dry run too (slower)")
    ap.add_argument("--contact-sheets", default=None, metavar="DIR", help="write one contact-sheet PNG per category here")
    ap.add_argument("--json", action="store_true", help="print the summary as one JSON line (last line)")
    a = ap.parse_args(argv)
    result = run(a.root or cat.default_root(), a.assets_dir or default_assets_dir(), a.write, not a.all_variants,
                 a.max_per_set, a.prune, a.hash, a.pack, a.contact_sheets)
    if a.json:
        print(json.dumps(result))
    else:
        print_summary(result)
    return 0 if result["ok"] else 2


if __name__ == "__main__":
    sys.exit(main())
