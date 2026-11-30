"""Import community Wonderdraft-format asset packs into the editor catalogue (Phase 4, ED4).

Scans a Wonderdraft assets folder (default ``%APPDATA%\\Wonderdraft\\assets``, or
``WW_WONDERDRAFT_ASSETS``) for pack folders and pack ``.zip`` files, classifies every image with
the Phase 0A rules (importer/wonderdraft/community.py) and writes:

* an ``assets`` row per distinct image (asset_type 'editor_asset', source 'wd-pack'), the file
  copied to ``<assets>/editor/wd-packs/<sha256>.<ext>`` (git-ignored, like all editor art).
  Matched on sha256, so an image identical to a built-in one shares that row.
* an ``editor_assets`` row per image: source ``wd-pack:<pack name>``, keyed on
  ``raw_data.pack_key`` = "<pack name>/<path in the pack>". A tree with a distinct
  ``textures/trees`` mask gets ``colour_mask_asset_id``.

Idempotent: a second run inserts nothing. User state (is_favorite, default_scale) is never
overwritten. ``--prune`` deletes wd-pack rows whose pack or file is gone (and their unused
images). The backend's ``POST /api/editor-assets/rescan-packs`` runs this with ``--prune --json``.

    Database/Maintainance/.venv/Scripts/python.exe Database/Maintainance/scripts/import_wd_packs.py
        [--root DIR] [--assets-dir DIR] [--prune] [--dry-run] [--json]
"""
from __future__ import annotations

import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)  # Database/Maintainance
REPO = os.path.dirname(os.path.dirname(ROOT))
sys.path.insert(0, ROOT)
sys.path.insert(0, HERE)

import psycopg2  # noqa: E402

from importer import asset_styles  # noqa: E402
from importer.wonderdraft import community  # noqa: E402
from seed_editor_assets import db_settings, table_ready  # noqa: E402

ASSET_SOURCE = "wd-pack"
PACK_DIR = "editor/wd-packs"


def default_root() -> str:
    env = os.environ.get("WW_WONDERDRAFT_ASSETS")
    if env:
        return env
    appdata = os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Roaming")
    return os.path.join(appdata, "Wonderdraft", "assets")


def default_assets_dir() -> str:
    env = os.environ.get("WW_ASSETS_DIR")
    if env:  # relative values are relative to Server/, as in app/core/config.py
        return os.path.normpath(os.path.join(REPO, "Server", env)) if not os.path.isabs(env) else env
    return os.path.join(ROOT, "assets")


def ensure_image(cur, assets_dir: str, row: "community.Row", cache: dict, write: bool):
    """assets.id for this image, copying the file in when it is new. Returns (id, created)."""
    if row.sha256 in cache:
        return cache[row.sha256], False
    cur.execute("SELECT id FROM assets WHERE sha256 = %s", (row.sha256,))
    hit = cur.fetchone()
    if hit:
        cache[row.sha256] = hit[0]
        return hit[0], False
    storage_path = f"{PACK_DIR}/{row.sha256}{row.ext}"
    if write:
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
         ASSET_SOURCE, row.key, json.dumps({"pack_key": row.key})),
    )
    cache[row.sha256] = cur.fetchone()[0]
    return cache[row.sha256], True


COLS = ("kind", "pack", "set_name", "category", "name", "tags", "asset_id", "colour_mask_asset_id", "width",
        "height", "anchor_x", "anchor_y", "paintable", "custom_colours", "raw_data")
CASTS = {"tags": "::text[]", "raw_data": "::jsonb", "anchor_x": "::real", "anchor_y": "::real",
         "asset_id": "::uuid", "colour_mask_asset_id": "::uuid", "width": "::int", "height": "::int",
         "custom_colours": "::int", "paintable": "::boolean"}


def values(r: "community.Row", asset_id, mask_id) -> tuple:
    # Plan/09 ART1: Tang / Arabia / Gothic packs carry their style (backfill_asset_styles.py rules).
    tags, raw = asset_styles.with_style(r.tags, r.raw(), asset_styles.style_for(r.pack.source, r.pack.slug, r.set_name))
    return (r.kind, r.pack.slug, r.set_name, r.category, r.name, tags, str(asset_id),
            str(mask_id) if mask_id else None, r.width, r.height, r.anchor_x, r.anchor_y, r.paintable,
            r.custom_colours, json.dumps(raw, sort_keys=True))


def run(root: str, assets_dir: str, prune: bool, dry_run: bool) -> dict:
    summary = {"ok": True, "root": root if os.path.isdir(root or "") else None, "packs": [], "inserted": 0,
               "updated": 0, "unchanged": 0, "pruned": 0, "skipped": 0, "problems": []}
    conn = psycopg2.connect(**db_settings())
    try:
        cur = conn.cursor()
        missing = table_ready(cur)
        if missing:
            summary.update(ok=False, problems=["not ready: " + ", ".join(missing)])
            return summary
        cur.execute("SELECT raw_data->>'pack_key', id FROM editor_assets "
                    "WHERE source LIKE %s AND raw_data ? 'pack_key'", ("wd-pack:%",))
        existing = dict(cur.fetchall())
        cache: dict = {}
        seen = set()
        placeholders = ", ".join(f"%s{CASTS.get(c, '')}" for c in COLS)
        for pack, rows, skipped, problems in community.scan(root):
            counts = {"name": pack.name, "source": pack.source, "origin": pack.kind, "rows": len(rows),
                      "skipped": skipped, "problems": len(problems)}
            summary["packs"].append(counts)
            summary["skipped"] += skipped
            summary["problems"] += problems
            for r in rows:
                seen.add(r.key)
                asset_id, _ = ensure_image(cur, assets_dir, r, cache, not dry_run)
                mask_id = ensure_image(cur, assets_dir, r.mask, cache, not dry_run)[0] if r.mask else None
                vals = values(r, asset_id, mask_id)
                ea = existing.get(r.key)
                if ea is None:
                    cur.execute(f"INSERT INTO editor_assets (source, {', '.join(COLS)}) VALUES (%s, {placeholders})",
                                (pack.source,) + vals)
                    summary["inserted"] += 1
                else:
                    cur.execute(
                        f"UPDATE editor_assets SET (source, {', '.join(COLS)}) = (%s, {placeholders}) "
                        f"WHERE id = %s AND (source, {', '.join(COLS)}) IS DISTINCT FROM (%s, {placeholders})",
                        (pack.source,) + vals + (ea,) + (pack.source,) + vals,
                    )
                    summary["updated" if cur.rowcount else "unchanged"] += 1
        # A missing root would read as "every pack is gone": never prune on that.
        if prune and summary["root"]:
            stale = [str(i) for k, i in existing.items() if k not in seen]
            if stale:
                cur.execute("DELETE FROM editor_assets WHERE id = ANY(%s::uuid[])", (stale,))
                summary["pruned"] = cur.rowcount
            cur.execute(
                """DELETE FROM assets a WHERE a.asset_type = 'editor_asset' AND a.source = %s
                   AND NOT EXISTS (SELECT 1 FROM editor_assets e WHERE e.asset_id = a.id OR e.colour_mask_asset_id = a.id)
                   RETURNING storage_path""", (ASSET_SOURCE,))
            gone = [p for (p,) in cur.fetchall()]
        else:
            gone = []
        if dry_run:
            conn.rollback()
        else:
            conn.commit()
            for p in gone:
                full = os.path.join(assets_dir, *p.split("/"))
                if os.path.isfile(full):
                    os.remove(full)
                # Cached editor thumbs are keyed by editor_assets.id; stale ones are harmless.
        return summary
    finally:
        conn.close()


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", default=None, help="Wonderdraft assets folder (default %%APPDATA%%\\Wonderdraft\\assets)")
    ap.add_argument("--assets-dir", default=None, help="WorldWatcher assets dir (default WW_ASSETS_DIR or Database/Maintainance/assets)")
    ap.add_argument("--prune", action="store_true", help="delete rows of packs/files that are gone")
    ap.add_argument("--dry-run", action="store_true", help="do everything, then roll back (no files copied)")
    ap.add_argument("--json", action="store_true", help="print the summary as one JSON line (last line)")
    a = ap.parse_args()
    root = a.root or default_root()
    result = run(root, a.assets_dir or default_assets_dir(), a.prune, a.dry_run)
    if a.json:
        print(json.dumps(result))
    else:
        print(f"root: {result['root'] or root + ' (missing)'}")
        for p in result["packs"]:
            print(f"  {p['name']:30} {p['origin']:6} {p['rows']:6} rows, {p['skipped']} skipped, {p['problems']} problems")
        print(f"editor_assets: {result['inserted']} inserted, {result['updated']} updated, {result['unchanged']} unchanged, "
              f"{result['pruned']} pruned" + (" [dry run, rolled back]" if a.dry_run else ""))
        for msg in result["problems"][:50]:
            print("  ! " + msg)
    sys.exit(0 if result["ok"] else 2)
