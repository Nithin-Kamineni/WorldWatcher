"""library encounters: real pillars and descriptive titles (checklist WK2)

Revision ID: b4e8d1f6a2c3
Revises: a7c3e9f1b5d2
Create Date: 2026-11-27 00:00:00.000000

Every encounter promoted from a random-table row (tags @> {random-table}) came
out of 3a7c9e1d5b42 as `primary_type = 'combat'`: that revision's own pillar
CASE only ran for rows it created, and its "classify the earlier one-off rows"
step used `coalesce(primary_type, 'combat')`, which keeps an existing 'combat'.
So the Encounters page read Social 0 / Exploration 0 across 1,934 encounters,
plenty of which are a merchant offering a deal or a whirlpool.

8b2f6d4a1c90 then titled them from a keyword list, and 1,349 of 1,934 fell
through to the fallback - "Danger at the Crossroads 1" ... "1349" - with most
of the rest numbered copies of a dozen other phrases. A table of identical
names cannot be scanned, so a generated title becomes the encounter's own first
clause instead ("Hill giant asking for food from a gang of 2d4 Bugbear").

Scope, so nothing a DM wrote is touched:
  - only library rows (campaign_id IS NULL) promoted from random tables;
  - a title is replaced only while it is still one of 8b2's generated names;
  - objective / category / tags / blocks change only while they still hold the
    generated default for the old pillar.

The pillar is a keyword heuristic over the prose plus one structural signal (a
row with no linked creature is not a fight). It is good, not perfect; any row
can be corrected in the encounter editor. The previous name and pillar are
stashed in raw_data so downgrade() restores them exactly.
"""
import json
import re
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "b4e8d1f6a2c3"
down_revision: Union[str, Sequence[str], None] = "a7c3e9f1b5d2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

STASH_KEY = "pre_wk2"

# 8b2f6d4a1c90's generated titles, optionally followed by its " <ordinal>".
_GENERATED_BASES = [
    "Raiders of the Open Sky", "The Black-Sail Ambush", "Wings on the Horizon", "The Restless Dead",
    "A Bargain in Brimstone", "Judgment from Above", "Footfalls Like Thunder", "Knives in the Brush",
    "The Roadside Reckoning", "Terms on the Road", "Under a Wrathful Sky", "Secrets Beneath the Stones",
    "Whispers Between the Trees", "Trouble on the Tide", "Echoes in the Deep", "An Unexpected Proposition",
    "The Hidden Way Forward", "Danger at the Crossroads",
]
_GENERATED_RE = re.compile(r"^(?:%s)(?: \d+)?$" % "|".join(re.escape(b) for b in _GENERATED_BASES))

# Hostility wins over everything: "1d4 ghoul feeding on corpses aboard a merchant ship" is a fight.
_COMBAT = re.compile(
    r"\b(hostile|attacks?|attacking|ambush\w*|feeding|hunting|stalking|lurking|prowling|raid\w*|"
    r"accosts?|charges?|pursu\w*|besieg\w*|waiting to|preparing to attack|on the hunt)\b",
    re.I,
)
_SOCIAL = re.compile(
    r"\b(asks?|asking|recruits?|bargain\w*|barters?|trad(?:e|es|ing)|offers?|offering|seeks?|seeking|"
    r"requests?|begs?|begging|invites?|hires?|hiring|negotiat\w*|parley\w*|diplomat\w*|conversation|"
    r"merchant|peddler|trader|vendor|haggl\w*|gossip\w*|explain\w*|sells?|selling|looking for|in need of|"
    r"gifts?|warns?|preach\w*|sermon|funeral|wedding|festival|celebrat\w*|riddles?|debat\w*|argu\w*|"
    r"fortune-teller|reads cards|exchange news|friendly|peaceful|approaches|tells the characters|"
    r"wants to (?:talk|speak|trade|buy|play)|pay(?:s|ing)? (?:a|the) price)\b",
    re.I,
)
_EXPLORATION = re.compile(
    r"\b(enters?|entering|shrine|whirlpool|vent|grove|ruins?|trap|hazard|storm|blizzard|fog|mist|portal|"
    r"terrain|battlefield|corpses?|bodies|abandoned|discover\w*|finds?|stumble\w*|comes? across|bridge|"
    r"chasm|rift|weather|earthquake|avalanche|sinkhole|quicksand|landslide|eruption|geyser|statue|"
    r"monument|obelisk|altar|tomb|crypt|cave|cavern|pool|spring|stakes|wreck\w*|remains|campsite|tracks|"
    r"footprints|trail|rune|glyph|blight|fungus|mushroom|rapids|iceberg|sandstorm|mirage|oasis|idol|hut)\b",
    re.I,
)
_LEADING_COUNT = re.compile(
    r"^\s*(?:\d+d\d+(?:\s*[+-]\s*\d+)?|\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten)\s+", re.I
)

_OBJECTIVES = {
    "combat": "Break the opposition's advantage and force it to retreat, surrender, or yield the objective.",
    "social": "Discover what the other party truly wants and secure an agreement without creating a new enemy.",
    "exploration": "Identify the danger, find a safe route through it, and preserve any useful clues.",
}
# The two combat objectives the earlier revisions wrote; anything else was edited by hand.
_GENERATED_COMBAT_OBJECTIVES = {
    _OBJECTIVES["combat"],
    "Resolve the threat, survive, or find another way past it.",
}


def classify(prose: str, has_creatures: bool) -> str:
    if _COMBAT.search(prose):
        return "combat"
    if _SOCIAL.search(prose):
        return "social"
    if not has_creatures:
        return "exploration"
    # A creature row reads as exploration only when it does not open with a head count -
    # "A large cave in which stands an idol", not "2d4 gargoyles in a ruined tower".
    if _EXPLORATION.search(prose) and not _LEADING_COUNT.match(prose):
        return "exploration"
    return "combat"


def title_from(prose: str) -> str:
    text = re.sub(r"\([^)]*\)", "", prose)          # "(attitude: 1d8)", "(see the DMG)"
    text = re.sub(r"[*†‡]", "", text)      # source-book footnote markers
    text = re.split(r"[.;:!?]\s|[.;:!?]$| - | — ", text, maxsplit=1)[0]
    text = _LEADING_COUNT.sub("", text)
    text = re.sub(r"\s+", " ", text).strip(" ,")
    if not text:
        return ""
    text = text[0].upper() + text[1:]
    if len(text) > 64:
        cut = text[:64].rsplit(" ", 1)[0].rstrip(" ,")
        text = cut + "…"
    return text


def upgrade() -> None:
    bind = op.get_bind()
    rows = bind.execute(sa.text("""
        SELECT e.id, e.name, e.source_id, e.theme, e.primary_type, e.objective, e.category_id,
               coalesce(nullif(e.description, ''), e.read_aloud, e.name) AS prose,
               (EXISTS (SELECT 1 FROM encounter_creatures ec WHERE ec.encounter_id = e.id)
                OR EXISTS (SELECT 1 FROM encounter_tables et
                           JOIN encounter_table_creatures etc ON etc.encounter_table_id = et.id
                           WHERE et.encounter_id = e.id)) AS has_creatures
        FROM encounters e
        WHERE e.campaign_id IS NULL
          AND e.tags @> ARRAY['random-table']::text[]
          AND NOT (coalesce(e.raw_data, '{}'::jsonb) ? :stash)
        ORDER BY e.id
    """), {"stash": STASH_KEY}).mappings().all()
    if not rows:
        return

    categories = dict(bind.execute(sa.text(
        "SELECT slug, id FROM category WHERE slug IN ('encounters-combat', 'encounters-social', 'encounters-exploration')"
    )).all())
    target_ids = {r["id"] for r in rows}
    # (name, source_id) is unique where source_id is set - reserve every name held by a row we are not retitling.
    taken: set[tuple] = {
        (name, source_id)
        for _id, name, source_id in bind.execute(sa.text("SELECT id, name, source_id FROM encounters")).all()
        if _id not in target_ids
    }

    planned = []
    for r in rows:
        prose = r["prose"] or ""
        pillar = classify(prose, bool(r["has_creatures"]))
        name = r["name"]
        if _GENERATED_RE.match(name or ""):
            name = title_from(prose) or name
        planned.append((r, pillar, name))

    # Same first clause from different tables ("1 owlbear" in Forest and in Hill): the table it came from tells them apart.
    counts: dict[tuple, int] = {}
    for r, _p, name in planned:
        counts[(name, r["source_id"])] = counts.get((name, r["source_id"]), 0) + 1

    for r, pillar, name in planned:
        if name != r["name"]:
            if counts[(name, r["source_id"])] > 1 and r["theme"]:
                name = f"{name} ({r['theme']})"
            candidate, n = name, 2
            while (candidate, r["source_id"]) in taken:
                candidate, n = f"{name} {n}", n + 1
            name = candidate[:160]
        taken.add((name, r["source_id"]))

        old_pillar = r["primary_type"] or "combat"
        stash = {"name": r["name"], "primary_type": r["primary_type"], "objective": r["objective"],
                 "category_id": str(r["category_id"]) if r["category_id"] else None}
        objective = r["objective"]
        category_id = r["category_id"]
        if pillar != old_pillar:
            if objective in _GENERATED_COMBAT_OBJECTIVES:
                objective = _OBJECTIVES[pillar]
            if category_id == categories.get("encounters-combat") and categories.get(f"encounters-{pillar}"):
                category_id = categories[f"encounters-{pillar}"]
        bind.execute(sa.text("""
            UPDATE encounters SET
              name = :name, primary_type = :pillar, objective = :objective, category_id = :category_id,
              tags = ARRAY(SELECT DISTINCT v FROM unnest(array_remove(coalesce(tags, ARRAY[]::text[]), :old) || ARRAY[:pillar]::text[]) v),
              raw_data = coalesce(raw_data, '{}'::jsonb) || jsonb_build_object(:stash_key, CAST(:stash AS jsonb))
            WHERE id = :id
        """), {"name": name, "pillar": pillar, "objective": objective, "category_id": category_id,
               "old": old_pillar, "stash_key": STASH_KEY, "stash": json.dumps(stash), "id": r["id"]})

    # Blocks: give each reclassified card the block its pillar runs from (same defaults 3a7c9e1d5b42
    # seeded), and drop the combat block only if it is still that revision's untouched default.
    op.execute(f"""
        INSERT INTO encounter_social_blocks (encounter_id, shape, tone, stakes, player_levers, key_checks, gated_info, complications)
        SELECT id, 'negotiation', 'mysterious', 'information',
               '["Offer help", "Share information", "Appeal to a bond"]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb
        FROM encounters WHERE primary_type = 'social' AND raw_data ? '{STASH_KEY}'
        ON CONFLICT (encounter_id) DO NOTHING
    """)
    op.execute(f"""
        INSERT INTO encounter_exploration_blocks (encounter_id, shape, obstacle_type, sensory_clues, points_of_interest, resource_cost, verticality, complications)
        SELECT id, 'investigation_discovery', 'natural_feature',
               jsonb_build_array(jsonb_build_object('sense', 'sight', 'detail', coalesce(read_aloud, description, name), 'perceiveDc', NULL)),
               '[]'::jsonb, '[]'::jsonb, false, '[]'::jsonb
        FROM encounters WHERE primary_type = 'exploration' AND raw_data ? '{STASH_KEY}'
        ON CONFLICT (encounter_id) DO NOTHING
    """)
    op.execute(f"""
        DELETE FROM encounter_combat_blocks b USING encounters e
        WHERE e.id = b.encounter_id AND e.primary_type <> 'combat' AND e.raw_data ? '{STASH_KEY}'
          AND b.terrain_features = '[]'::jsonb AND b.dynamic_events = '[]'::jsonb AND b.aftermath = '[]'::jsonb
    """)


def downgrade() -> None:
    # Social/exploration blocks added above are left in place: they are harmless beside a combat
    # pillar, and deleting them could take a block the DM has since filled in.
    op.execute(f"""
        INSERT INTO encounter_combat_blocks (encounter_id, shape, victory_condition, awareness, terrain_features, morale, dynamic_events, aftermath, has_lair_or_legendary)
        SELECT id, 'skirmish', 'defeat_all', 'mutual', '[]'::jsonb, 'flees_50pct', '[]'::jsonb, '[]'::jsonb, false
        FROM encounters WHERE raw_data ? '{STASH_KEY}' AND coalesce(raw_data->'{STASH_KEY}'->>'primary_type', 'combat') = 'combat'
        ON CONFLICT (encounter_id) DO NOTHING
    """)
    op.execute(f"""
        UPDATE encounters SET
          tags = ARRAY(SELECT DISTINCT v FROM unnest(array_remove(coalesce(tags, ARRAY[]::text[]), primary_type)
                       || ARRAY[coalesce(raw_data->'{STASH_KEY}'->>'primary_type', 'combat')]::text[]) v),
          name = raw_data->'{STASH_KEY}'->>'name',
          primary_type = raw_data->'{STASH_KEY}'->>'primary_type',
          objective = raw_data->'{STASH_KEY}'->>'objective',
          category_id = (raw_data->'{STASH_KEY}'->>'category_id')::uuid,
          raw_data = raw_data - '{STASH_KEY}'
        WHERE raw_data ? '{STASH_KEY}'
    """)
