"""Seed the map editor's stamp / texture catalogue from the Wonderdraft atlases (Phase 0A, step 10).

Input: ``assets/editor/atlases/index.json`` and its ``<pack>/<set>.json`` files, written by
pack_wonderdraft_atlases.py (step 9). Each packed stamp and each single image (texture, path
style, region border, frame, box, coastline pattern, brush) becomes:

* an ``assets`` row - asset_type 'editor_asset', source 'wonderdraft', the extracted PNG at
  storage_path ``editor/wonderdraft/png/...`` (relative to the assets dir, like every other
  asset). Matched on sha256, which assets makes UNIQUE, so the 22 byte-identical groups share
  one assets row between every name that uses them.
* an ``editor_assets`` row - source 'wonderdraft', matched on raw_data.pck_path (the original
  res:// path in Wonderdraft.pck), the way seed_map_library.py matches raw_data.library.key.
  Packed stamps carry raw_data.atlas = {pack, set, page, frame}, pointing into
  ``assets/editor/atlases/<pack>/<set>.json``. colour_mask_asset_id stays NULL: the
  textures/trees "masks" are byte-identical to the sprites (Wonderdraft tints in a shader).

Re-runnable: a second run inserts nothing and updates only rows whose catalogue data changed.
User state on a row (is_favorite, campaign_id, default_scale) is never overwritten.
--prune deletes wonderdraft rows whose pck_path is no longer in the index.

Connection: WW_DB_HOST / WW_DB_PORT / WW_DB_NAME / WW_DB_USER / WW_DB_PASSWORD, as the other
seed scripts; any that are unset are read from Server/.env.

    Database/Maintainance/.venv/Scripts/python.exe Database/Maintainance/scripts/seed_editor_assets.py [--prune] [--dry-run]
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter

import psycopg2
import psycopg2.extras

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)  # Database/Maintainance
REPO = os.path.dirname(os.path.dirname(ROOT))
ASSETS = os.path.join(ROOT, "assets")
ATLAS_DIR = os.path.join(ASSETS, "editor", "atlases")
SERVER_ENV = os.path.join(REPO, "Server", ".env")
SOURCE = "wonderdraft"
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)
from importer import asset_styles  # noqa: E402


def db_settings() -> dict:
    env = {}
    if os.path.isfile(SERVER_ENV):
        for line in open(SERVER_ENV, encoding="utf-8"):
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, _, v = line.partition("=")
                env[k.strip()] = v.strip().strip('"').strip("'")

    def get(key, default):
        return os.environ.get(key) or env.get(key) or default

    return dict(host=get("WW_DB_HOST", "localhost"), port=int(get("WW_DB_PORT", "5432")),
                dbname=get("WW_DB_NAME", "WorldWatcher_DB"), user=get("WW_DB_USER", "postgres"),
                password=get("WW_DB_PASSWORD", ""))


# ----------------------------------------------------------------------------- catalogue rows

def catalogue(index: dict) -> list:
    """One dict per editor_assets row, from index.json + the per-set frame files."""
    wd = index["wonderdraft_dir"].rstrip("/")  # 'editor/wonderdraft', relative to ASSETS
    rows = []
    for s in index["sets"]:
        doc = json.load(open(os.path.join(ATLAS_DIR, *s["json"].split("/")), encoding="utf-8"))
        for f in doc["frames"]:
            draw_mode = f.get("draw_mode", doc["draw_mode"])
            raw = {
                "pck_path": f["pck_path"], "png": f["png"], "draw_mode": draw_mode,
                "display_name": doc.get("display_name"), "pack_name": doc["pack_name"],
                "anchor_source": f["anchor_source"],
                "atlas": {"pack": doc["pack"], "set": doc["set"], "page": f["page"], "frame": f["name"]},
            }
            if f.get("radius") is not None:
                raw["radius"] = f["radius"]
            if f.get("duplicate_of"):
                raw["duplicate_of"] = f["duplicate_of"]
            rows.append(dict(
                kind="stamp", pack=doc["pack"], set_name=doc["set_name"], category=doc["category"],
                name=f["name"], tags=list(dict.fromkeys(doc["tags"] + f.get("tags", []))),
                width=f["sourceW"], height=f["sourceH"], anchor_x=f["anchor_x"], anchor_y=f["anchor_y"],
                paintable=f.get("paintable", doc["paintable"]),
                custom_colours=f.get("custom_colours", doc["custom_colours"]),
                sha256=f["sha256"], storage_path=f"{wd}/{f['png']}", raw=raw,
            ))
    for g in index["singles"]:
        raw = {"pck_path": g["pck_path"], "png": g["png"], "draw_mode": g.get("draw_mode"), "wd_kind": g["wd_kind"]}
        if g.get("ninepatch_margin"):
            raw["ninepatch_margin"] = g["ninepatch_margin"]
        rows.append(dict(
            kind=g["kind"], pack="default", set_name=g["set"], category=g["category"], name=g["name"],
            tags=g["tags"], width=g["width"], height=g["height"], anchor_x=0.5, anchor_y=0.5,
            paintable=g["paintable"], custom_colours=g["custom_colours"],
            sha256=g["sha256"], storage_path=f"{wd}/{g['png']}", raw=raw,
        ))
    paths = Counter(r["raw"]["pck_path"] for r in rows)
    dupes = [p for p, n in paths.items() if n > 1]
    if dupes:
        raise SystemExit(f"pck_path appears more than once in the index: {dupes[:3]}")
    return rows


# ----------------------------------------------------------------------------- DB

def table_ready(cur) -> list:
    """What is missing for a seed: the editor_assets table, or 'editor_asset' in the CHECK."""
    missing = []
    cur.execute("SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='editor_assets'")
    if not cur.fetchone():
        missing.append("table editor_assets")
    cur.execute("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='assets_asset_type_check'")
    row = cur.fetchone()
    if row and "editor_asset" not in row[0]:
        missing.append("asset_type 'editor_asset' in assets_asset_type_check")
    return missing


def ensure_asset(cur, cache: dict, r: dict):
    sha = r["sha256"]
    if sha in cache:
        return cache[sha], False
    full = os.path.join(ASSETS, *r["storage_path"].split("/"))
    if not os.path.isfile(full):
        raise FileNotFoundError(full)
    cur.execute("SELECT id FROM assets WHERE sha256 = %s", (sha,))
    row = cur.fetchone()
    if row:
        cache[sha] = row[0]
        return row[0], False
    cur.execute(
        """INSERT INTO assets (filename, storage_path, asset_type, mime_type, width, height, file_size,
                               sha256, source, source_path, raw_data)
           VALUES (%s, %s, 'editor_asset', 'image/png', %s, %s, %s, %s, %s, %s, %s::jsonb) RETURNING id""",
        (os.path.basename(full), r["storage_path"], r["width"], r["height"], os.path.getsize(full), sha,
         SOURCE, r["raw"]["pck_path"], json.dumps({"pck_path": r["raw"]["pck_path"]})),
    )
    cache[sha] = cur.fetchone()[0]
    return cache[sha], True


COLS = ("kind", "pack", "set_name", "category", "name", "tags", "asset_id", "width", "height",
        "anchor_x", "anchor_y", "paintable", "custom_colours", "raw_data")
CASTS = {"tags": "::text[]", "raw_data": "::jsonb", "anchor_x": "::real", "anchor_y": "::real",
         "asset_id": "::uuid", "width": "::int", "height": "::int", "custom_colours": "::int",
         "paintable": "::boolean"}


def values(r: dict, asset_id) -> tuple:
    tags, raw = r["tags"], r["raw"]
    if r["kind"] == "stamp":  # Plan/09 ART1: keep the style backfill_asset_styles.py gives these rows
        tags, raw = asset_styles.with_style(tags, raw, asset_styles.style_for(SOURCE, r["pack"], r["set_name"]))
    return (r["kind"], r["pack"], r["set_name"], r["category"], r["name"], tags, str(asset_id),
            r["width"], r["height"], r["anchor_x"], r["anchor_y"], r["paintable"], r["custom_colours"],
            json.dumps(raw, sort_keys=True))


def seed(prune: bool, dry_run: bool) -> int:
    index_path = os.path.join(ATLAS_DIR, "index.json")
    if not os.path.isfile(index_path):
        sys.exit(f"{index_path} not found - run pack_wonderdraft_atlases.py first")
    index = json.load(open(index_path, encoding="utf-8"))
    if index.get("problems"):
        sys.exit(f"index.json lists {len(index['problems'])} packing problems; fix them before seeding")
    rows = catalogue(index)

    conn = psycopg2.connect(**db_settings())
    try:
        cur = conn.cursor()
        missing = table_ready(cur)
        if missing:
            print("not ready: " + ", ".join(missing) + " - run `alembic upgrade head` in Server/")
            return 2
        cur.execute("SELECT raw_data->>'pck_path', id FROM editor_assets WHERE source = %s AND raw_data ? 'pck_path'",
                    (SOURCE,))
        existing = dict(cur.fetchall())
        cache: dict = {}
        assets_new = inserted = updated = unchanged = 0
        placeholders = ", ".join(f"%s{CASTS.get(c, '')}" for c in COLS)
        for r in rows:
            asset_id, made = ensure_asset(cur, cache, r)
            assets_new += made
            vals = values(r, asset_id)
            ea_id = existing.get(r["raw"]["pck_path"])
            if ea_id is None:
                cur.execute(f"INSERT INTO editor_assets (source, {', '.join(COLS)}) VALUES (%s, {placeholders})",
                            (SOURCE,) + vals)
                inserted += 1
            else:
                cur.execute(
                    f"UPDATE editor_assets SET ({', '.join(COLS)}) = ({placeholders}) "
                    f"WHERE id = %s AND ({', '.join(COLS)}) IS DISTINCT FROM ({placeholders})",
                    vals + (ea_id,) + vals,
                )
                if cur.rowcount:
                    updated += 1
                else:
                    unchanged += 1
        pruned = 0
        if prune:
            keep = {r["raw"]["pck_path"] for r in rows}
            stale = [i for p, i in existing.items() if p not in keep]
            if stale:
                cur.execute("DELETE FROM editor_assets WHERE id = ANY(%s::uuid[])", ([str(s) for s in stale],))
                pruned = cur.rowcount
                # Their image rows too, unless something else still points at them.
                cur.execute(
                    """DELETE FROM assets a WHERE a.asset_type = 'editor_asset' AND a.source = %s
                       AND NOT EXISTS (SELECT 1 FROM editor_assets e
                                       WHERE e.asset_id = a.id OR e.colour_mask_asset_id = a.id)""",
                    (SOURCE,))
        if dry_run:
            conn.rollback()
        else:
            conn.commit()

        cur.execute("SELECT kind, pack, count(*) FROM editor_assets WHERE source = %s GROUP BY 1, 2 ORDER BY 1, 2",
                    (SOURCE,))
        by = cur.fetchall()
        cur.execute("SELECT count(*) FROM assets WHERE asset_type = 'editor_asset' AND source = %s", (SOURCE,))
        n_assets = cur.fetchone()[0]
        print(f"editor_assets: {inserted} inserted, {updated} updated, {unchanged} unchanged, {pruned} pruned; "
              f"assets: {assets_new} inserted ({len(cache)} distinct images)"
              + (" [dry run, rolled back]" if dry_run else ""))
        print(f"in the DB now: {sum(n for _, _, n in by)} wonderdraft editor_assets, {n_assets} editor_asset images")
        for kind, pack, n in by:
            print(f"  {kind:14} {pack:22} {n}")
        return 0
    finally:
        conn.close()


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--prune", action="store_true", help="delete wonderdraft rows missing from the index")
    ap.add_argument("--dry-run", action="store_true", help="do everything, then roll back")
    a = ap.parse_args()
    sys.exit(seed(a.prune, a.dry_run))
