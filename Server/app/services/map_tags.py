"""Map tags: read them in bulk and filter maps by them.

Tags live in the shared namespaced `tag` vocabulary (env:forest, site:tavern, ...)
joined through `map_tag`. Filtering is faceted the way the random-table browser
reads: tags in the SAME namespace are alternatives (OR), different namespaces
narrow (AND) - "env:forest OR env:swamp, AND light:night".
"""
import uuid
from collections import defaultdict
from typing import Iterable, Optional

from sqlalchemy import Select, delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Map, MapTag, Tag


def split_tag(raw: str) -> Optional[tuple[str, str]]:
    namespace, sep, value = raw.strip().partition(":")
    if not sep or not namespace or not value:
        return None
    return namespace.strip().lower(), value.strip().lower()


async def tags_by_map(db: AsyncSession, map_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, list[str]]:
    ids = list(map_ids)
    out: dict[uuid.UUID, list[str]] = defaultdict(list)
    if not ids:
        return out
    rows = (
        await db.execute(
            select(MapTag.map_id, Tag.namespace, Tag.value)
            .join(Tag, Tag.id == MapTag.tag_id)
            .where(MapTag.map_id.in_(ids))
            .order_by(Tag.namespace, Tag.value)
        )
    ).all()
    for map_id, namespace, value in rows:
        out[map_id].append(f"{namespace}:{value}")
    return out


def filter_by_tags(stmt: Select, tags: Iterable[str]) -> Select:
    by_namespace: dict[str, list[str]] = defaultdict(list)
    for raw in tags:
        parsed = split_tag(raw)
        if parsed:
            by_namespace[parsed[0]].append(parsed[1])
    for namespace, values in by_namespace.items():
        matching = (
            select(MapTag.map_id)
            .join(Tag, Tag.id == MapTag.tag_id)
            .where(Tag.namespace == namespace, Tag.value.in_(values))
        )
        stmt = stmt.where(Map.id.in_(matching))
    return stmt


async def set_map_tags(db: AsyncSession, map_id: uuid.UUID, tags: Iterable[str]) -> None:
    """Replaces a map's tags with `tags` ("namespace:value"), creating vocabulary rows that do
    not exist yet. Malformed strings are dropped."""
    wanted = sorted({p for p in (split_tag(t) for t in tags) if p})
    await db.execute(delete(MapTag).where(MapTag.map_id == map_id))
    for namespace, value in wanted:
        tag = (
            await db.execute(select(Tag).where(Tag.namespace == namespace, Tag.value == value))
        ).scalar_one_or_none()
        if tag is None:
            label = value.replace("-", " ").replace("_", " ").strip()
            tag = Tag(namespace=namespace, value=value, label=label[:1].upper() + label[1:], is_system=False)
            db.add(tag)
            await db.flush()
        db.add(MapTag(map_id=map_id, tag_id=tag.id))


# ---- Suggest a map (ML3) ---------------------------------------------------------------
#
# Ranks library maps against what an encounter says about where it happens. The encounter
# side is not in the map vocabulary: encounters carry `encounter_tag`s in their own
# namespaces (env:urban, env:hill, creature-type:fiend, pillar:combat), a primary_type, a
# free-text `theme` that is usually the random table's environment ("Forest",
# "Urban (Xanathar's Guide...)"), a location, and a combat block's lighting. encounter_signals
# translates all of that into map namespaces; rank_maps scores maps against the result.
# Both are pure so they can be tested without a database.

# How much a match in each namespace is worth. Where it happens (env, site) dominates; what
# kind of scene it is and how it is lit refine the order among maps that already fit.
SUGGEST_WEIGHTS: dict[str, float] = {"env": 3.0, "site": 3.0, "encounter": 1.5, "theme": 1.0, "light": 1.0, "feature": 0.5}
# Each extra match in a namespace adds this fraction of its weight - a forest-and-river map
# beats a forest map for a forest river ambush, but two env tags never outrank env + site.
EXTRA_MATCH_FRACTION = 0.25
PLACE_NAMESPACES = ("env", "site")

# Encounter env values -> library env values (the library vocabulary is the seeded `tag`
# rows; utils/mapTags.ts orders them). Values not listed map to themselves.
_ENV_ALIASES: dict[str, tuple[str, ...]] = {
    "urban": ("city", "town"),
    "hill": ("hills",),
    "coastal": ("coast",),
    "open-water": ("sea",),
    "ocean": ("sea",),
    "aerial": ("sky",),
    "astral": ("planar",),
    "elemental-plane": ("planar",),
    "lower-planes": ("hell", "planar"),
    "nine-hells": ("hell",),
    "abyss": ("hell", "planar"),
    "sigil": ("planar", "city"),
    "tundra": ("arctic",),
    "polar": ("arctic",),
    "marsh": ("swamp",),
    "plains": ("grassland",),
    "badlands": ("wasteland",),
    "volcano": ("volcanic",),
}
# creature-type values -> library theme values.
_CREATURE_THEMES: dict[str, tuple[str, ...]] = {
    "fiend": ("infernal",),
    "undead": ("undead", "horror"),
    "celestial": ("divine",),
    "elemental": ("elemental-air", "elemental-earth", "elemental-fire", "elemental-water"),
}
# Words in an encounter's name/description/theme/location that imply a map tag beyond a
# literal vocabulary match.
_WORD_HINTS: dict[str, tuple[str, ...]] = {}
for _words_, _tags_ in (
    (("goblin", "goblins", "hobgoblin", "hobgoblins", "bugbear", "bugbears"), ("theme:goblinoid",)),
    (("vampire", "vampires", "zombie", "zombies", "skeleton", "skeletons", "ghoul", "ghouls", "ghost",
      "ghosts", "wight", "wights", "lich", "wraith", "specter"), ("theme:undead",)),
    (("demon", "demons", "devil", "devils", "fiend", "fiends"), ("theme:infernal",)),
    (("pirate", "pirates"), ("theme:pirate", "theme:nautical")),
    (("bandit", "bandits", "brigand", "brigands"), ("site:road", "site:camp", "site:hideout")),
    (("caravan", "travelers", "merchants"), ("site:road",)),
    (("ambush", "ambushed"), ("encounter:ambush",)),
    (("chase", "pursuit"), ("encounter:chase",)),
    (("heist", "robbery"), ("encounter:heist",)),
    (("boss",), ("encounter:boss",)),
    (("ravine", "gorge"), ("site:canyon", "feature:chasm")),
    (("urban",), ("env:city", "env:town")),
    (("underground",), ("env:underdark", "env:cave")),
    (("sewers",), ("site:sewer",)),
    (("docks", "wharf", "pier"), ("site:dock",)),
    (("skirmish", "warfront", "battle"), ("site:battlefield",)),
    (("night", "nighttime", "midnight"), ("light:night",)),
    (("dark", "darkness", "unlit"), ("light:dark",)),
):
    for _w in _words_:
        _WORD_HINTS[_w] = _tags_
_PRIMARY_TYPES = {"combat", "social", "exploration"}


def _words(text: str) -> list[str]:
    return "".join(c.lower() if c.isalnum() else " " for c in text).split()


def _text_matches(words: list[str], vocabulary: dict[str, set[str]]) -> set[str]:
    """Library tags whose value appears in the words, as a word or a hyphenated phrase
    ("throne-room" matches "throne room"); a trailing plural s is ignored."""
    found: set[str] = set()
    singular = [w[:-1] if len(w) > 3 and w.endswith("s") else w for w in words]
    joined = " " + " ".join(words) + " "
    joined_singular = " " + " ".join(singular) + " "
    for ns in ("env", "site", "theme", "feature"):
        for value in vocabulary.get(ns, ()):
            phrase = " " + value.replace("-", " ") + " "
            if phrase in joined or phrase in joined_singular:
                found.add(f"{ns}:{value}")
    for w in words:
        found.update(_WORD_HINTS.get(w, ()))
    return found


def encounter_signals(
    tags: Iterable[str] = (),
    texts: Iterable[Optional[str]] = (),
    primary_type: Optional[str] = None,
    lighting: Optional[str] = None,
    vocabulary: Optional[dict[str, set[str]]] = None,
) -> dict[str, set[str]]:
    """What an encounter wants from a map, as {library namespace: {values}}.

    `tags` are the encounter's "namespace:value" tags (encounter_tag plus the plain-text
    `encounters.tags` array, where bare words like "combat" also count). `texts` are free
    text - name, theme, description, location name/type. `vocabulary` is the library's own
    {namespace: values}; when given, only signals some library map could match are kept."""
    vocab = vocabulary or {}
    wanted: dict[str, set[str]] = defaultdict(set)

    def want(tag: str) -> None:
        parsed = split_tag(tag)
        if not parsed:
            return
        ns, value = parsed
        if ns not in SUGGEST_WEIGHTS or (vocab and value not in vocab.get(ns, set())):
            return
        wanted[ns].add(value)

    for raw in tags:
        parsed = split_tag(raw)
        if not parsed:
            bare = raw.strip().lower()
            if bare in _PRIMARY_TYPES:
                want(f"encounter:{bare}")
            continue
        ns, value = parsed
        if ns == "env":
            for v in _ENV_ALIASES.get(value, (value,)):
                want(f"env:{v}")
        elif ns in ("creature-type", "creature_type", "creature"):
            for v in _CREATURE_THEMES.get(value, (value,)):
                want(f"theme:{v}")
        elif ns in ("pillar", "type") and value in _PRIMARY_TYPES:
            want(f"encounter:{value}")
        else:
            want(f"{ns}:{value}")

    if primary_type and primary_type.lower() in _PRIMARY_TYPES:
        want(f"encounter:{primary_type.lower()}")

    for text in texts:
        if not text:
            continue
        words = _words(text)
        # The random-table environment ("Forest", "Hill", "Open Water") is an env alias too.
        for key in ["-".join(words), *words]:
            for v in _ENV_ALIASES.get(key, ()):
                want(f"env:{v}")
        for tag in _text_matches(words, vocab):
            want(tag)

    if lighting:
        low = lighting.lower()
        for tag in _text_matches(_words(low), {}):
            if tag.startswith("light:"):
                want(tag)
        if "dim" in low:
            want("light:dark")
        if "bright" in low or "daylight" in low:
            want("light:day")

    return {ns: values for ns, values in wanted.items() if values}


def flatten_signals(wanted: dict[str, set[str]]) -> list[str]:
    order = list(SUGGEST_WEIGHTS)
    return [f"{ns}:{v}" for ns in sorted(wanted, key=order.index) for v in sorted(wanted[ns])]


def score_map(wanted: dict[str, set[str]], map_tags: Iterable[str]) -> tuple[float, list[str]]:
    """(score, matched tags) of one map. Zero when the encounter names a place (env/site) and
    the map matches none of it - a combat-tagged map in the wrong biome is not a suggestion."""
    have: dict[str, set[str]] = defaultdict(set)
    for raw in map_tags:
        parsed = split_tag(raw)
        if parsed:
            have[parsed[0]].add(parsed[1])
    score = 0.0
    matched: list[str] = []
    for ns, weight in SUGGEST_WEIGHTS.items():
        hits = sorted(wanted.get(ns, set()) & have.get(ns, set()))
        if hits:
            score += weight * (1 + EXTRA_MATCH_FRACTION * (len(hits) - 1))
            matched.extend(f"{ns}:{v}" for v in hits)
    wants_place = any(wanted.get(ns) for ns in PLACE_NAMESPACES)
    if wants_place and not any(m.split(":", 1)[0] in PLACE_NAMESPACES for m in matched):
        return 0.0, []
    return score, matched


def rank_maps(
    wanted: dict[str, set[str]], maps: dict[uuid.UUID, tuple[str, list[str]]], limit: int = 24
) -> list[tuple[uuid.UUID, float, list[str]]]:
    """The best `limit` maps for `wanted`, as (map id, score, matched tags), best first.
    `maps` is {id: (name, tags)}; ties break by name so the order is stable."""
    scored = []
    for map_id, (name, tags) in maps.items():
        score, matched = score_map(wanted, tags)
        if score > 0:
            scored.append((map_id, score, matched, name.lower()))
    scored.sort(key=lambda r: (-r[1], r[3], str(r[0])))
    return [(i, s, m) for i, s, m, _ in scored[:limit]]
