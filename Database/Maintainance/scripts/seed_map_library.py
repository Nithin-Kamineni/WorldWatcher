"""Seed the shared battle-map library from map_library/manifest.json.

A library map is a `maps` row with campaign_id NULL (alembic a1c4e7b9d2f5). Each manifest
entry becomes one map, one floor per image (floors of a building, day/night versions), and
its tags in the shared `tag` vocabulary via `map_tag`. "Add to campaign" in the client copies
a library map into a campaign, re-using the same assets.

Images live (git-ignored) in assets/maps/library/<sha256>.<ext>; the manifest names them
by file. Re-runnable: maps are matched on raw_data.library.key, assets on sha256, tags on
(namespace, value). A map's floors are rebuilt only when its image list changed - library
maps carry no tokens, so that loses nothing. --prune deletes library maps no longer listed.

    Server/.venv/Scripts/python.exe Database/Maintainance/scripts/seed_map_library.py [--prune]
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import mimetypes
import os
import sys

import asyncpg

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)  # Database/Maintainance
MANIFEST = os.path.join(ROOT, "map_library", "manifest.json")
ASSETS = os.path.join(ROOT, "assets")
LIB_DIR = "maps/library"  # relative to ASSETS - that is what assets.storage_path stores

NAMESPACE_LABELS = {"env": "Environment", "site": "Site", "theme": "Theme", "encounter": "Good for",
                    "light": "Light", "season": "Season", "feature": "Feature", "size": "Size", "floors": "Floors"}


def tag_label(value: str) -> str:
    text = value.replace("-", " ").replace("_", " ").strip()
    return text[:1].upper() + text[1:]


def sha256_of(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


async def ensure_tag(conn, cache: dict, tag: str):
    if tag in cache:
        return cache[tag]
    ns, _, value = tag.partition(":")
    row = await conn.fetchrow(
        """INSERT INTO tag (namespace, value, label, is_system) VALUES ($1, $2, $3, true)
           ON CONFLICT (namespace, value) DO UPDATE SET label = tag.label RETURNING id""",
        ns, value, tag_label(value),
    )
    cache[tag] = row["id"]
    return row["id"]


async def ensure_asset(conn, floor: dict):
    rel = f"{LIB_DIR}/{floor['file']}"
    full = os.path.join(ASSETS, *rel.split("/"))
    if not os.path.isfile(full):
        raise FileNotFoundError(full)
    sha = floor.get("sha256") or sha256_of(full)
    row = await conn.fetchrow("SELECT id FROM assets WHERE sha256 = $1", sha)
    if row:
        return row["id"]
    return (await conn.fetchrow(
        """INSERT INTO assets (filename, storage_path, asset_type, mime_type, width, height, file_size,
                               sha256, source, source_path, raw_data)
           VALUES ($1, $2, 'map', $3, $4, $5, $6, $7, 'map-library', $8, $9::jsonb) RETURNING id""",
        floor.get("filename") or floor["file"], rel, mimetypes.guess_type(full)[0], floor.get("width"),
        floor.get("height"), os.path.getsize(full), sha, floor.get("source_url"),
        json.dumps({"gridded": bool(floor.get("gridded"))}),
    ))["id"]


async def seed(prune: bool) -> None:
    manifest = json.load(open(MANIFEST, encoding="utf-8"))
    maps = manifest["maps"]
    conn = await asyncpg.connect(
        host=os.environ.get("WW_DB_HOST", "localhost"), port=int(os.environ.get("WW_DB_PORT", "5432")),
        database=os.environ.get("WW_DB_NAME", "WorldWatcher_DB"), user=os.environ.get("WW_DB_USER", "postgres"),
        password=os.environ.get("WW_DB_PASSWORD", ""),
    )
    created = updated = rebuilt = 0
    tag_cache: dict = {}
    try:
        existing = {
            r["key"]: r["id"]
            for r in await conn.fetch(
                "SELECT id, raw_data->'library'->>'key' AS key FROM maps WHERE campaign_id IS NULL AND raw_data ? 'library'"
            )
        }
        for m in maps:
            async with conn.transaction():
                library = {"key": m["key"], "creator": m.get("creator"), "sourceUrl": m.get("source_url"),
                           "source": m.get("source")}
                raw = json.dumps({"library": library})
                map_id = existing.get(m["key"])
                if map_id is None:
                    map_id = (await conn.fetchrow(
                        """INSERT INTO maps (campaign_id, name, description, map_kinds, setting, raw_data)
                           VALUES (NULL, $1, $2, ARRAY['battle'], $3, $4::jsonb) RETURNING id""",
                        m["name"], m.get("description"), m.get("setting"), raw,
                    ))["id"]
                    created += 1
                else:
                    await conn.execute(
                        "UPDATE maps SET name=$2, description=$3, setting=$4, raw_data=$5::jsonb, updated_at=now() WHERE id=$1",
                        map_id, m["name"], m.get("description"), m.get("setting"), raw,
                    )
                    updated += 1

                asset_ids = [await ensure_asset(conn, f) for f in m["floors"]]
                current = await conn.fetch(
                    "SELECT background_asset_id, name FROM map_floors WHERE map_id=$1 ORDER BY sort_order", map_id
                )
                wanted = [(a, f["name"]) for a, f in zip(asset_ids, m["floors"])]
                if [(r["background_asset_id"], r["name"]) for r in current] != wanted:
                    await conn.execute("UPDATE maps SET primary_floor_id=NULL WHERE id=$1", map_id)
                    await conn.execute("DELETE FROM map_floors WHERE map_id=$1", map_id)
                    first = None
                    for order, (asset_id, f) in enumerate(zip(asset_ids, m["floors"])):
                        fid = (await conn.fetchrow(
                            """INSERT INTO map_floors (map_id, name, sort_order, background_asset_id, width, height)
                               VALUES ($1, $2, $3, $4, $5, $6) RETURNING id""",
                            map_id, f["name"], order, asset_id, f.get("width"), f.get("height"),
                        ))["id"]
                        first = first or fid
                    await conn.execute("UPDATE maps SET primary_floor_id=$2 WHERE id=$1", map_id, first)
                    rebuilt += 1

                tag_ids = [await ensure_tag(conn, tag_cache, t) for t in sorted(set(m.get("tags", [])))]
                await conn.execute("DELETE FROM map_tag WHERE map_id=$1", map_id)
                await conn.executemany(
                    "INSERT INTO map_tag (map_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
                    [(map_id, t) for t in tag_ids],
                )

        pruned = 0
        if prune:
            keep = {m["key"] for m in maps}
            stale = [i for k, i in existing.items() if k not in keep]
            if stale:
                await conn.execute("UPDATE maps SET primary_floor_id=NULL WHERE id = ANY($1::uuid[])", stale)
                await conn.execute("DELETE FROM maps WHERE id = ANY($1::uuid[])", stale)
                pruned = len(stale)
        total = await conn.fetchval("SELECT count(*) FROM maps WHERE campaign_id IS NULL")
        print(f"library maps: {created} created, {updated} updated, {rebuilt} floor sets (re)built, "
              f"{pruned} pruned; {total} in the library; {len(tag_cache)} distinct tags")
    finally:
        await conn.close()


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--prune", action="store_true", help="delete library maps missing from the manifest")
    args = ap.parse_args()
    if not os.path.isfile(MANIFEST):
        sys.exit(f"manifest not found: {MANIFEST}")
    asyncio.run(seed(args.prune))
