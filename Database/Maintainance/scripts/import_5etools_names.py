"""One-off seed script (not an Alembic migration - this is data, not schema) for
Bugs.txt's NPC-creation randomizer banks: random_names, random_professions,
random_motivations, random_pitfalls.

Names come from 5etools' names.json (https://github.com/5etools-mirror-3/5etools-src/
blob/main/data/names.json), per-race/culture reroll tables shaped like:
    {"name": [{"name": "Dwarf", "source": "XGE",
               "tables": [{"option": "Female", "table": [{"result": "..."}]}, ...]}]}
Only the plain name strings are kept - `option` is classified into 'first' or 'last'
(case-insensitive: male/female/child/general -> first; clan/family/surname -> last;
anything else, e.g. Tiefling's "Virtue" nickname table, is discarded) and everything
else in the file (race/source/dice-table structure) is dropped except a small
`raw_data` provenance tag ({race, option, source}) on each row.

Professions/motivations/pitfalls have no source file - hand-authored below. Reviewed and
expanded 2026-11-27 (checklist F5.1): 50 professions, 30 motivations, 30 pitfalls.

Re-runnable and additive: names/professions insert ON CONFLICT DO NOTHING against their
unique constraints; motivations/pitfalls (no unique constraint) insert only texts not
already present. Nothing is ever deleted, so a re-run after an edit adds just the new lines.
`--banks-only` applies the three hand-authored banks without refetching names.json.
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import sys
import urllib.request

import asyncpg

NAMES_JSON_URL = "https://raw.githubusercontent.com/5etools-mirror-3/5etools-src/main/data/names.json"

FIRST_NAME_HINTS = ("female", "male", "child", "general")
LAST_NAME_HINTS = ("clan", "family", "surname")

# Reviewed 2026-11-27 (checklist F5.1). The original 36 all fit a medieval-fantasy town and
# are kept verbatim; the additions round out the roles a DM actually needs an NPC for -
# court, temple, road, river and the magical trades - for 50 in total. Plain job names, no
# race- or setting-specific titles, so they drop into any world.
PROFESSIONS = [
    "Blacksmith", "Innkeeper", "Merchant", "Guard", "Farmer", "Sailor", "Scribe",
    "Alchemist", "Herbalist", "Cobbler", "Tailor", "Carpenter", "Mason", "Fisherman",
    "Hunter", "Trapper", "Miner", "Brewer", "Baker", "Butcher", "Weaver", "Cartographer",
    "Stablehand", "Wagoner", "Locksmith", "Jeweler", "Cooper", "Tanner", "Physician",
    "Priest", "Beggar", "Thief", "Mercenary", "Bard", "Moneylender", "Gravedigger",
    # added 2026-11-27
    "Midwife", "Ferryman", "Fletcher", "Potter", "Shepherd", "Miller", "Chandler",
    "Town Crier", "Tax Collector", "Acolyte", "Hedge Wizard", "Courier", "Rat Catcher",
    "Steward",
]

# Each line reads after an NPC's name ("<Name> ...") and stays setting-neutral: no named
# gods, places or factions, so the DM fills the specifics in. The first five are the
# original draft, kept so a re-run against an existing bank inserts only what is missing.
MOTIVATIONS = [
    "Seeks to restore their family's lost honor.",
    "Believes they are destined for greatness and will do anything to prove it.",
    "Wants to protect their community from a growing threat.",
    "Is searching for a lost loved one.",
    "Wants to accumulate enough wealth to never worry again.",
    # added 2026-11-27
    "Wants to pay off a debt before the lender loses patience.",
    "Hopes to earn a place in a guild that once turned them away.",
    "Wants to see the world beyond the next hill before they grow old.",
    "Is saving every coin to buy back the family farm.",
    "Wants revenge on the person who ruined them.",
    "Seeks forgiveness for something they did years ago.",
    "Wants to prove a rival wrong in front of everyone.",
    "Is trying to keep a younger sibling out of trouble.",
    "Wants to master their craft and be remembered for it.",
    "Hopes to marry above their station.",
    "Wants a quiet life and resents anything that threatens it.",
    "Is chasing a rumour of buried treasure.",
    "Wants to uncover the truth behind a death everyone calls an accident.",
    "Serves their faith and looks for signs of its will everywhere.",
    "Wants to win back the respect of their former comrades.",
    "Is desperate to find a cure for a sick relative.",
    "Wants to escape an arranged marriage.",
    "Seeks knowledge that most people think is better left alone.",
    "Wants to keep a promise made to someone now dead.",
    "Hopes to gain a title, land or office of their own.",
    "Wants to keep their business afloat through a hard season.",
    "Is loyal to a patron and works to advance their interests.",
    "Wants to see a corrupt official brought down.",
    "Is trying to start over somewhere nobody knows their past.",
    "Wants to protect a secret that would ruin someone they love.",
]

# Flaws and complications a party can discover and use - each one a hook, not a punchline.
# Same rules as MOTIVATIONS: neutral wording, no setting-specific names.
PITFALLS = [
    "Has a gambling debt to a dangerous creditor.",
    "Is secretly working for a rival faction.",
    "Drinks too much and talks when they shouldn't.",
    "Is terrified of a specific, otherwise mundane thing.",
    "Holds a grudge that clouds their judgment.",
    # added 2026-11-27
    "Cannot resist a wager, however bad the odds.",
    "Lies by habit, even when the truth would serve them better.",
    "Trusts anyone who flatters them.",
    "Is wanted under another name in a nearby town.",
    "Owes a favour to someone who will one day collect.",
    "Panics and freezes when violence breaks out.",
    "Is quick to anger and slow to apologise.",
    "Has a weakness for expensive things they cannot afford.",
    "Keeps a dangerous object they do not understand.",
    "Is being blackmailed and will do almost anything to keep it quiet.",
    "Looks down on anyone of lower birth and lets it show.",
    "Cannot keep a secret for long.",
    "Is fiercely jealous of a more successful sibling.",
    "Takes credit for other people's work.",
    "Has a sweetheart whose family would never approve.",
    "Is loyal to a fault, even to people who do not deserve it.",
    "Believes every omen and superstition they hear.",
    "Steals small things without quite meaning to.",
    "Is hiding an illness that is getting worse.",
    "Breaks promises when keeping them becomes inconvenient.",
    "Is deeply in love with someone who is using them.",
    "Will betray anyone if the price is right.",
    "Refuses to admit when they are wrong.",
    "Is haunted by nightmares of something they once saw.",
    "Has an enemy who wants them dead.",
]


async def seed_text_bank(conn: asyncpg.Connection, table: str, texts: list[str]) -> int:
    """Inserts each text not already present. These banks have no unique constraint (and no
    other table references their rows - a pick is copied into the NPC's own text), so this
    matches on the text itself; existing rows and their ids are left untouched."""
    inserted = 0
    for text in texts:
        result = await conn.execute(
            f"INSERT INTO {table} (text) SELECT $1::text "
            f"WHERE NOT EXISTS (SELECT 1 FROM {table} WHERE text = $1::text)",
            text,
        )
        if result.endswith(" 1"):
            inserted += 1
    return inserted


def classify_option(option: str) -> str | None:
    lowered = (option or "").lower()
    if any(hint in lowered for hint in FIRST_NAME_HINTS):
        return "first"
    if any(hint in lowered for hint in LAST_NAME_HINTS):
        return "last"
    return None


def fetch_names_json() -> dict:
    with urllib.request.urlopen(NAMES_JSON_URL, timeout=30) as resp:
        return json.load(resp)


def extract_names(data: dict) -> list[tuple[str, str, dict]]:
    """Returns (name, name_type, raw_data) tuples, deduped by (name, name_type)."""
    seen: set[tuple[str, str]] = set()
    rows: list[tuple[str, str, dict]] = []
    for entry in data.get("name", []):
        race = entry.get("name")
        source = entry.get("source")
        for table in entry.get("tables", []):
            option = table.get("option")
            name_type = classify_option(option)
            if not name_type:
                continue
            for row in table.get("table", []):
                result = row.get("result")
                if not result or not isinstance(result, str):
                    continue
                # Some entries are "Firstname Lastname" pairs even in a "first"/"last"
                # table (e.g. combined result strings) - keep only the first token to
                # avoid polluting the bank with multi-word joins; strip whitespace.
                name = re.split(r"\s+", result.strip())[0].strip(",")
                if not name:
                    continue
                key = (name, name_type)
                if key in seen:
                    continue
                seen.add(key)
                rows.append((name, name_type, {"race": race, "option": option, "source": source}))
    return rows


async def main(banks_only: bool = False) -> None:
    conn = await asyncpg.connect(
        host=os.environ.get("WW_DB_HOST", "localhost"),
        port=int(os.environ.get("WW_DB_PORT", "5432")),
        database=os.environ.get("WW_DB_NAME", "WorldWatcher_DB"),
        user=os.environ.get("WW_DB_USER", "postgres"),
        password=os.environ.get("WW_DB_PASSWORD", ""),
    )
    try:
        if not banks_only:
            print("Fetching 5etools names.json...")
            data = fetch_names_json()
            rows = extract_names(data)
            print(f"Extracted {len(rows)} distinct (name, type) pairs")

            inserted = 0
            for name, name_type, raw_data in rows:
                result = await conn.execute(
                    "INSERT INTO random_names (name, name_type, raw_data) VALUES ($1, $2, $3) "
                    "ON CONFLICT (name, name_type) DO NOTHING",
                    name, name_type, json.dumps(raw_data),
                )
                if result.endswith(" 1"):
                    inserted += 1
            print(f"random_names: inserted {inserted} new rows ({len(rows) - inserted} already present)")

        inserted = 0
        for name in PROFESSIONS:
            result = await conn.execute(
                "INSERT INTO random_professions (name) VALUES ($1) ON CONFLICT (name) DO NOTHING", name
            )
            if result.endswith(" 1"):
                inserted += 1
        print(f"random_professions: inserted {inserted} new of {len(PROFESSIONS)}")

        inserted = await seed_text_bank(conn, "random_motivations", MOTIVATIONS)
        print(f"random_motivations: inserted {inserted} new of {len(MOTIVATIONS)}")

        inserted = await seed_text_bank(conn, "random_pitfalls", PITFALLS)
        print(f"random_pitfalls: inserted {inserted} new of {len(PITFALLS)}")
    finally:
        await conn.close()


if __name__ == "__main__":
    asyncio.run(main(banks_only="--banks-only" in sys.argv[1:]))
