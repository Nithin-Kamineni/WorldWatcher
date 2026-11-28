"""Sort the imported random tables out of "Sourced Tables (Unsorted)" (checklist WK3).

The 5etools import dropped every table it could not place into one catch-all
category: 2,086 of 2,622 tables, so the category tree - the primary way to
browse tables - was effectively one folder. This moves each one into the node
of the curated tree (seed_random_tables_taxonomy.CATEGORY_TREE) that says what
it is ABOUT, matched on its name.

Only `category_id` changes, and only for tables still in sourced-tables, so a
table the DM has since recategorised is never touched. Tables no rule
recognises stay where they are rather than being guessed at. Category is one of
three orthogonal dimensions (CLAUDE.md): environment and tier stay in tags,
and how a table rolls stays in its format - which is why a Reference-format
table can land in, say, Monster Lore.

It also adds a small "Reference" branch to the tree: a third of the imported
tables are rules and lore charts (DC tables, XP by CR, pantheons, feat lists)
that nothing else in the tree describes.

Idempotent and reversible:

    python scripts/categorize_sourced_tables.py --dry-run   # counts + samples, no writes
    python scripts/categorize_sourced_tables.py             # apply; writes a move log
    python scripts/categorize_sourced_tables.py --revert logs/categorize_sourced_tables-<stamp>.json

Connection settings come from the same WW_DB_* env vars as the other seed
scripts.
"""
from __future__ import annotations

import argparse
import asyncio
import collections
import datetime
import json
import os
import random
import re
import uuid
from pathlib import Path

import asyncpg

UNSORTED_SLUG = "sourced-tables"

# New nodes this script owns. Same shape as CATEGORY_TREE in seed_random_tables_taxonomy.py,
# which lists them too so a fresh seed has them before this script runs.
REFERENCE_BRANCH = ("reference", "Reference", [
    ("reference-rules", "Rules & Mechanics", []),
    ("reference-character-options", "Character Options", []),
    ("reference-religion", "Gods & Religion", []),
])

# Ordered: the first match wins, so specific rules sit above the broad ones they would
# otherwise lose to ("Adventuring Gear" must not read as an adventure hook).
RULES: list[tuple[str, str]] = [
    # --- Rules & character options first: their names collide with everything else.
    (r"\b(difficulty class|DCs?\b|challenge ratings?|experience points|proficiency bonus|hit dice|"
     r"armor class|object armor|donning|doffing|size and space|travel pace|average results|"
     r"improvising damage|lethality|awarded by level|starting equipment|ability (checks|scores)|"
     r"spell equivalent|determine numbers|\blight\b|cover\b|conditions?\b|exhaustion|"
     r"multiclass|encumbrance|carrying capacity|activity pages|creature size|\babilit(y|ies)\b|"
     r"\bskills?\b|attack rolls?|areas? of effect|obscured|initiative|initial attitudes?|"
     r"spell points|spell damage|\bcosts?\b|conversions?|height and weight|languages|firearms|"
     r"explosives|glossary|creature summaries|stat blocks?)", "reference-rules"),
    (r"(adventuring gear|\bweapons?\b|\barmor\b|\bgear\b|\btools?\b|\bpacks?\b|vehicles|mounts and|"
     r"food, drink|lodging|\bservices\b|cost of|prices?\b|menu items|comforts of civilization)", "reference-rules"),
    (r"(\bfeats?\b|feat list|\bspells?\b$|spell list|spellcasting services|choose a background|"
     r"^(barbarian|bard|cleric|druid|fighter|monk|paladin|ranger|rogue|sorcerer|warlock|wizard|artificer)$|"
     r"subclass|class features|^(path|circle|college|oath|way|school) of|\bspecies\b|\braces?\b$|supplemental tables; race|repeatable)", "reference-character-options"),
    (r"(pantheon|deities|\bgods?\b|divine schemes|religious order|clerical|faith|worship)", "reference-religion"),

    # --- Names before NPCs (a dwarf-name table is a names table).
    (r"(\bnames?\b|honorifics|pronunciation|nicknames?|epithets?)", "names"),

    # --- Encounters and monster lists.
    (r"(\bencounters?\b|random encounters)", "encounters-wandering"),
    (r"(monsters by|creatures by|bestiary|'s monsters$|\bmonsters$|creatures$|"
     r"outlands (beasts|monstrosities|\w+)$|monster lists?|by region|by habitat)", "monster-lists"),
    (r"(connected creatures|monsters' desires|monster lore|customization|physical variations|"
     r"nyxborn|half-dragon|wyrmlings?|giants by kind|the ordning|dragon spellcasting|"
     r"bag (contents|items)|^age;|lair|legendary|"
     r"dragon turtle|creating a \w+ dragon|soul's shape|darklord|daelkyr)", "monster-flavor"),

    # --- Treasure.
    (r"(gemstones?|art objects|\bgems?\b)", "gems-art-objects"),
    (r"(trinkets?|curios?|cargo|knick-?knacks)", "trinkets-curios"),
    (r"(artifact properties|sentient|special purpose|special features|item quirks|minor properties)", "item-quirks"),
    (r"(hoards?|caches?|\bloot\b|treasure)", "treasure-hoards"),
    (r"(magic items?|\b(arcana|armaments|implements|relics)\b ?-|scrolls|potions|\bitems$|wondrous)", "magic-items"),
    (r"(\bcoins?\b|currency|\bpay\b)", "coins-currency"),

    # --- Afflictions (before hooks: "Body Horror Plots" is a hook, but "Cosmic Horror Torments" is not).
    (r"(wild magic|mishaps?|surges?)", "wild-magic-mishaps"),
    (r"(madness|insanity|despair|\bfear\b|\bstress\b|torments?|corruption)", "madness-fear-stress"),
    (r"(\bcurses?\b|\bhex\b)", "curses"),
    (r"(diseases?|plagues?|afflictions?)", "diseases"),
    (r"(poisons?|venoms?|toxins?)", "poisons"),
    (r"(\btraps?\b)", "traps"),
    (r"(chase|escape factors|ending a chase)", "chase-complications"),
    (r"(hazards?|haunted effects|infested effects|psychic wind)", "environmental-hazards"),

    # --- Adventure & plot.
    (r"(villains?|\benemies\b|antagonists?|nemes(is|es)|\bcults?\b|fiendish)", "adventure-villains"),
    (r"(\ballies\b|\bpatrons?\b|\bcontacts?\b|mentors?|arcane masters|learning from the best)", "adventure-allies-patrons"),
    (r"(adventure hooks|\bhooks\b|adventures?\b|quests?\b|missions?\b|\bplots?\b|situations|"
     r"assignments|schemes|\bsettings\b|premises?|campaign|signature case|\bjobs?\b|"
     r"heroes of destiny|destin(y|ies)|why be a)", "adventure-hooks"),
    (r"(complications?|twists?|what happens next|domain drama|\bdrama\b)", "adventure-complications"),

    # --- Travel and rumours before places: "Becoming Lost; Wilderness Navigation", "Rumors - Precinct Two".
    (r"(travel|navigation|becoming lost|journeys?|obstacles|crashing|ship quirks|voyage|sailing)", "travel-events"),
    (r"(rumou?rs?|gossip|news)", "rumors-gossip"),

    # --- Places.
    (r"(dungeon|chambers?\b|\bdoors?\b|passages?|furnishings|crypts?|tombs?|lairs?)", "dungeons"),
    (r"(dressing|smells?|sounds|sights|ambien)", "sensory-dressing"),
    (r"(bastion|facilit)", "bastion-events"),
    (r"(locations?|\bsites?\b|noteworthy|precinct|quarter|district|estates?|wards?\b|"
     r"neighbou?rhoods?|taverns?|\bshops?\b|\binns?\b|markets?|streets?|city|town|village|settlements?|"
     r"guild halls?|temples?)", "settlements"),
    (r"(buildings?|structures?|\bhouses?\b|manors?|castles?|towers?|keeps?)", "buildings"),
    (r"(landmarks?|monuments?|idols?|totems?|features|wilderness|ruins|shrines?|pools|habitats|environments|islands?|"
     r"\bterrain\b|weird locales|exploration)", "wilderness-features"),
    (r"(regions?|countr(y|ies)|kingdoms?|geography|realms?|domains?\b|government|steadings)", "regions-geography"),

    # --- Environment, travel, planes.
    (r"(weather|\bwind\b|precipitation|temperature|storms?)", "weather"),
    (r"(calendar|seasons?|holidays?|festivals?|zodiac|time of day)", "time-calendar"),
    (r"(planar|planes?\b|layers of|manifest zone|far realm|shadowfell|feywild|astral|elemental|"
     r"portals?|phenomena|\beffects$|primal fruit|uncanny)", "planar-effects"),

    # --- NPCs and backgrounds.
    (r"(background|backstory|class training|life events|i became|secondary tables|"
     r"supplemental tables|relationships|party (formation|origin)|character objectives|"
     r"favorite foods|childhood|family|parents|siblings)", "life-events-backgrounds"),
    (r"(npcs?\b|personality|appearance|people on the street|inmates|exiles|fatal flaws|"
     r"vocations|quirks|mannerisms|ideals|bonds|flaws|traits|occupations|professions|"
     r"scholars|clerks|stances|affectations|describe|insults|regrets|\bgoals\b|aristocrat|roles\b|"
     r"origins?\b|secrets?\b|motivations?|desires)", "npc-generation"),
    (r"(renown|reputation|infamy|faction|guilds?\b|ranks?\b|hierarchy|house \w+|organizations|"
     r"\border\b|syndicate|crimes?\b|land grants)", "faction-events"),

    # --- Downtime.
    (r"(downtime|carousing|business|commercial|sale complications|research|training|crafting|"
     r"activit(y|ies)|ways to|routine)", "downtime-activity-outcomes"),

    # --- Flavour.
    (r"(dreams?|visions?|omens?|prophec|portents?)", "dreams-visions-omens"),
    (r"(overheard|conversations?)", "overheard-conversations"),
    (r"(events?\b|vignettes?|scenes?)", "scene-prompts"),
]
_COMPILED = [(re.compile(pattern, re.I), slug) for pattern, slug in RULES]


def classify(name: str) -> str | None:
    for regex, slug in _COMPILED:
        if regex.search(name):
            return slug
    return None


async def _connect() -> asyncpg.Connection:
    # Same settings as seed_random_tables_taxonomy.py.
    return await asyncpg.connect(
        host=os.environ.get("WW_DB_HOST", "localhost"),
        port=int(os.environ.get("WW_DB_PORT", "5432")),
        database=os.environ.get("WW_DB_NAME", "WorldWatcher_DB"),
        user=os.environ.get("WW_DB_USER", "postgres"),
        password=os.environ.get("WW_DB_PASSWORD", ""),
    )


async def ensure_reference_branch(conn: asyncpg.Connection) -> None:
    root_slug, root_name, children = REFERENCE_BRANCH
    root_id = await conn.fetchval("SELECT id FROM category WHERE slug = $1", root_slug)
    if root_id is None:
        # Takes Custom / Homebrew's slot and pushes it and the unsorted bin down one, so those two stay last.
        order = await conn.fetchval(
            "SELECT coalesce(min(sort_order), 100) FROM category WHERE parent_id IS NULL AND slug IN ('custom-homebrew', $1)",
            UNSORTED_SLUG,
        )
        await conn.execute(
            "UPDATE category SET sort_order = sort_order + 1 WHERE parent_id IS NULL AND slug IN ('custom-homebrew', $1)",
            UNSORTED_SLUG,
        )
        root_id = uuid.uuid4()
        await conn.execute(
            "INSERT INTO category (id, slug, name, parent_id, is_system, sort_order) VALUES ($1, $2, $3, NULL, true, $4)",
            root_id, root_slug, root_name, order,
        )
    for i, (slug, name, _grandchildren) in enumerate(children):
        await conn.execute(
            "INSERT INTO category (id, slug, name, parent_id, is_system, sort_order) VALUES ($1, $2, $3, $4, true, $5) "
            "ON CONFLICT (slug) DO NOTHING",
            uuid.uuid4(), slug, name, root_id, i,
        )


async def run(dry_run: bool) -> None:
    conn = await _connect()
    try:
        unsorted_id = await conn.fetchval("SELECT id FROM category WHERE slug = $1", UNSORTED_SLUG)
        if unsorted_id is None:
            print(f"No '{UNSORTED_SLUG}' category - nothing to sort.")
            return
        rows = await conn.fetch(
            "SELECT id, name FROM random_tables WHERE category_id = $1 ORDER BY name", unsorted_id
        )
        planned = [(r["id"], r["name"], classify(r["name"])) for r in rows]
        by_slug = collections.Counter(slug or "(stays unsorted)" for _, _, slug in planned)
        print(f"{len(rows)} tables in '{UNSORTED_SLUG}'.")
        for slug, n in by_slug.most_common():
            print(f"  {n:5}  {slug}")
        if dry_run:
            random.seed(0)
            for _id, name, slug in random.sample(planned, min(40, len(planned))):
                print(f"  {slug or '-':32} {name}")
            return

        async with conn.transaction():
            await ensure_reference_branch(conn)
            slugs = {slug for _, _, slug in planned if slug}
            ids = dict(await conn.fetch("SELECT slug, id FROM category WHERE slug = ANY($1::text[])", list(slugs)))
            missing = slugs - ids.keys()
            if missing:
                raise SystemExit(f"Categories missing from the tree (run seed_random_tables_taxonomy.py): {sorted(missing)}")
            moves = [(table_id, ids[slug]) for table_id, _name, slug in planned if slug]
            await conn.executemany(
                "UPDATE random_tables SET category_id = $2 WHERE id = $1 AND category_id = $3",
                [(table_id, category_id, unsorted_id) for table_id, category_id in moves],
            )

        log_dir = Path(__file__).resolve().parent.parent / "logs"
        log_dir.mkdir(exist_ok=True)
        log = log_dir / f"categorize_sourced_tables-{datetime.datetime.now():%Y%m%d-%H%M%S}.json"
        log.write_text(json.dumps({"from": str(unsorted_id), "moved": [str(t) for t, _ in moves]}, indent=1))
        print(f"Moved {len(moves)} tables; {len(rows) - len(moves)} stay unsorted. Revert log: {log}")
    finally:
        await conn.close()


async def revert(log_path: str) -> None:
    data = json.loads(Path(log_path).read_text())
    conn = await _connect()
    try:
        result = await conn.execute(
            "UPDATE random_tables SET category_id = $1 WHERE id = ANY($2::uuid[])",
            uuid.UUID(data["from"]), [uuid.UUID(t) for t in data["moved"]],
        )
        print(f"Reverted: {result}. The Reference category branch is left in place.")
    finally:
        await conn.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--revert", metavar="LOG")
    args = parser.parse_args()
    asyncio.run(revert(args.revert) if args.revert else run(args.dry_run))
