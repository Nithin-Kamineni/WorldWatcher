"""Tag random tables `names:<kind>` for the map editor's label name generator (Phase 6, ED6).

The label tool's "Generate name" button (Plan/03 §8, Plan/05 §5) offers the random tables tagged
`names:<kind>` in the shared `tag` / `random_table_tag` vocabulary - the same tags the Random
Tables page filters on - and rolls one of them, seeded, in the browser. Kinds match
Client/src/editor/core/document/labels.ts `NAME_KINDS`:

    country, region, settlement, building, tavern, dungeon, water, terrain, person

This script only ADDS: it upserts the nine tags and links a curated set of existing tables to
them (matched by name; a table that isn't in this database is skipped). The library had no
water, terrain or region name tables, so three small original ones are created (or repaired)
under the Names category - the only rows besides tags this script writes.

Re-runnable (ON CONFLICT DO NOTHING; the three original tables are matched on name + source and
rewritten in place). DB settings from WW_DB_* or, when unset, Server/.env.

    Server/.venv/Scripts/python.exe Database/Maintainance/scripts/seed_name_tags.py [--dry-run]
"""
from __future__ import annotations

import argparse
import asyncio
import os
import uuid

import asyncpg

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
SERVER_ENV = os.path.join(REPO, "Server", ".env")

KIND_LABELS = {
    "country": "Country names", "region": "Region names", "settlement": "Settlement names",
    "building": "Building names", "tavern": "Tavern names", "dungeon": "Dungeon names",
    "water": "Water names", "terrain": "Terrain names", "person": "Person names",
}

# kind -> exact table names (campaign-less library tables) and ILIKE patterns.
EXACT: dict[str, list[str]] = {
    "country": ["Country Name"],
    "region": ["Country Name", "Region Name"],
    "settlement": [
        "Settlement Name", "Country Capital", "Gate-Towns of the Outlands",
        "The Outlands and Sigil; Gate-Towns of the Outlands",
        "Backstory; Eastern Wynandir Settlements", "Backstory; Greying Wildlands Settlements",
        "Backstory; Marrow Valley Settlements", "Backstory; Menagerie Coast Settlements",
        "Backstory; Zemni Fields Settlements",
    ],
    "building": ["Building Name", "Random Buildings; Tavern Name Generator", "Settlement Tables and Tracker; Tavern Names"],
    "tavern": ["Random Buildings; Tavern Name Generator", "Settlement Tables and Tracker; Tavern Names"],
    "dungeon": ["Dungeon Name"],
    "water": ["Water Name"],
    "terrain": ["Terrain Name"],
    "person": [
        "NPC Name", "1: Common Names", "2: Guttural Names", "3: Lyrical Names", "4: Monosyllabic Names",
        "5: Sinister Names", "6: Whimsical Names", "Giants' Names", "Kobold Names", "Gnoll Names",
        "Hag Names", "Yuan-ti Names", "Duergar in the Clan; Duergar Clan Names",
    ],
}
PATTERNS: dict[str, list[str]] = {
    # The per-race person-name tables: "Human Names – English, Male", "Elf Names – Family", ...
    "person": [
        "Human Names %", "Dwarf Names %", "Elf Names %", "Gnome Names %", "Halfling Names %",
        "Half-Orc Names %", "Dragonborn Names %", "Tiefling Names %", "Gith Names %",
    ],
}

SOURCE = "WorldWatcher Map Names (Original)"
ORIGINAL_TABLES: dict[str, list[str]] = {
    "Water Name": [
        "The Glass Sea", "Mirrormere", "The Sundering Strait", "Saltwhisper Bay", "The Grey Reach",
        "Lake Emberlow", "The Weeping River", "Stormwrack Sound", "The Silverrun", "Coldwater Fjord",
        "The Sea of Lanterns", "Thornwash", "Bay of Broken Oars", "The Mistral Deep", "Gullhaven Cove",
        "The Amber Tarn", "Riverwyrm", "The Drowned Gulf", "Blackreed Mere", "The Long Water",
    ],
    "Terrain Name": [
        "The Ashen Peaks", "Wyrmspine Mountains", "The Whispering Wood", "Greymoor", "The Shattered Hills",
        "Thornwild", "The Sunken Fens", "Ironcrown Ridge", "The Pale Steppe", "Hollowmere Forest",
        "The Dragon's Teeth", "Brackenreach", "The Howling Barrens", "Mosswater Marsh", "The Elderwood",
        "Frostvale", "The Red Wastes", "Owlbark Thicket", "The Sleeping Giants", "Cinderdune",
    ],
    "Region Name": [
        "The Westmarch", "Duskhollow", "The Riverlands", "Highvale", "The Emberreach",
        "Northwold", "The Gilded Coast", "Stonemere", "The Hinterlands", "Ravensfold",
        "The Sunlit Downs", "Mirefall", "The Old Kingdoms", "Thistledown", "The Borderlands",
        "Crownwater", "The Marches of Ash", "Windhallow", "The Free Shires", "Lowmoor",
    ],
}


def db_settings() -> dict:
    env: dict[str, str] = {}
    if os.path.isfile(SERVER_ENV):
        for line in open(SERVER_ENV, encoding="utf-8"):
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, _, v = line.partition("=")
                env[k.strip()] = v.strip().strip('"').strip("'")

    def get(key: str, default: str) -> str:
        return os.environ.get(key) or env.get(key) or default

    return dict(host=get("WW_DB_HOST", "localhost"), port=int(get("WW_DB_PORT", "5432")),
                database=get("WW_DB_NAME", "WorldWatcher_DB"), user=get("WW_DB_USER", "postgres"),
                password=get("WW_DB_PASSWORD", ""))


async def ensure_original_tables(conn: asyncpg.Connection) -> int:
    """The three original name tables (water, terrain, region), created or rewritten in place."""
    fmt = await conn.fetchval("SELECT id FROM table_formats WHERE slug='lookup'")
    cat = await conn.fetchval("SELECT id FROM category WHERE slug='names'")
    if not fmt:
        raise RuntimeError("table format 'lookup' is missing - run seed_random_tables_taxonomy.py first")
    for name, entries in ORIGINAL_TABLES.items():
        existing = await conn.fetchrow("SELECT id FROM random_tables WHERE name=$1 AND source_book=$2 AND campaign_id IS NULL", name, SOURCE)
        table_id = existing["id"] if existing else uuid.uuid4()
        description = "Original WorldWatcher place names for map labels (the editor's name generator)."
        if existing:
            await conn.execute("DELETE FROM table_columns WHERE table_id=$1", table_id)
            await conn.execute("UPDATE random_tables SET description=$2, category_id=$3, format_id=$4, is_system=true WHERE id=$1",
                               table_id, description, cat, fmt)
        else:
            await conn.execute(
                "INSERT INTO random_tables(id,name,description,category_id,format_id,source_book,is_system) VALUES($1,$2,$3,$4,$5,$6,true)",
                table_id, name, description, cat, fmt, SOURCE,
            )
        column_id = uuid.uuid4()
        await conn.execute("INSERT INTO table_columns(id,table_id,name,die_count,die_sides,sort_order) VALUES($1,$2,'Name',1,$3,0)",
                           column_id, table_id, len(entries))
        await conn.executemany(
            "INSERT INTO table_entries(id,column_id,min,max,kind,text,sort_order) VALUES($1,$2,$3,$3,'text',$4,$3)",
            [(uuid.uuid4(), column_id, i, text) for i, text in enumerate(entries, 1)],
        )
    return len(ORIGINAL_TABLES)


async def seed(conn: asyncpg.Connection, dry_run: bool) -> dict[str, int]:
    if not dry_run:
        await ensure_original_tables(conn)
    counts: dict[str, int] = {}
    for kind, label in KIND_LABELS.items():
        tag_id = None
        if not dry_run:
            tag_id = await conn.fetchval(
                """INSERT INTO tag (namespace, value, label, is_system) VALUES ('names', $1, $2, true)
                   ON CONFLICT (namespace, value) DO UPDATE SET label = tag.label RETURNING id""",
                kind, label,
            )
        ids = {r["id"] for r in await conn.fetch(
            "SELECT id FROM random_tables WHERE campaign_id IS NULL AND name = ANY($1::text[])", EXACT.get(kind, []))}
        for pat in PATTERNS.get(kind, []):
            ids |= {r["id"] for r in await conn.fetch("SELECT id FROM random_tables WHERE campaign_id IS NULL AND name ILIKE $1", pat)}
        if not dry_run:
            await conn.executemany("INSERT INTO random_table_tag (table_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
                                   [(tid, tag_id) for tid in ids])
        counts[kind] = len(ids)
    return counts


async def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--dry-run", action="store_true", help="count matching tables, write nothing")
    args = ap.parse_args()
    conn = await asyncpg.connect(**db_settings())
    try:
        async with conn.transaction():
            counts = await seed(conn, args.dry_run)
    finally:
        await conn.close()
    verb = "would tag" if args.dry_run else "tagged"
    for kind, n in counts.items():
        print(f"names:{kind:<10} {verb} {n} table(s)")


if __name__ == "__main__":
    asyncio.run(main())
