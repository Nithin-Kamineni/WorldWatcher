"""Art style of an ``editor_assets`` stamp (Plan/09 §5.1, ART1).

A stamp's style is ``raw_data.style``, mirrored as the tag ``style:<id>`` so tag facets and text
search pick it up (no column, no migration). The imported sources (art packs, the symbol bank)
write their own; this module names the style of the rows that predate styles:

* Wonderdraft built-in sets, by set name (Plan/09 §1's style table),
* the Wonderdraft community packs (Tang Dynasty, Arabia, Gothic Horror), by pack name,
* the game-icons bank (``icon``).

Used by ``scripts/backfill_asset_styles.py`` and by the seeders that rewrite those rows
(``seed_editor_assets.py``, ``import_wd_packs.py``, ``seed_asset_bank.py``), so a re-seed keeps
the style instead of wiping it. Pure: no I/O.
"""
from __future__ import annotations

from typing import List, Optional, Sequence, Tuple

#: Wonderdraft built-in set name -> style. First match wins: a rule is (kind, text) where kind is
#: 'prefix' (the set name starts with it), 'word' (an ``_``-separated word of the set name) or
#: 'exact'. Order matters: 'inked_castles' is inked before anything else could claim it, and the
#: '*_paintable' / '*_colored' siblings of one drawing are both wd-colour (§1: "colored /
#: paintable / paper").
WD_SET_RULES: Tuple[Tuple[str, str, str], ...] = (
    ("prefix", "inked", "wd-inked"),
    ("prefix", "playful", "wd-playful"),
    ("prefix", "penciled", "wd-penciled"),
    ("prefix", "penned", "wd-penciled"),
    ("prefix", "brushed", "wd-brushed"),
    ("prefix", "toon", "wd-toon"),
    ("prefix", "hatch", "wd-hatch"),
    ("prefix", "paper", "wd-paper"),
    # Line art and the HD ink trees read as the inked set (black line, white sample_color body).
    ("prefix", "line", "wd-inked"),
    ("prefix", "_hd", "wd-inked"),
    ("exact", "leafy_tree", "wd-inked"),
    ("exact", "marshy_grass", "wd-inked"),
    ("exact", "cliffs", "wd-inked"),
    # Everything drawn in WD's colour family, and its paintable twin.
    ("word", "colored", "wd-colour"),
    ("word", "colors", "wd-colour"),
    ("word", "paintable", "wd-colour"),
    ("prefix", "wall", "wd-colour"),
)

#: Sets deliberately left without a style: they mix looks inside one set (compass roses), or
#: belong to no fantasy style at all (modern / sci-fi buildings, the cloud sets that sit on top
#: of any map). They show under "All styles".
WD_UNSTYLED_SETS = ("compass_roses", "modern_buildings", "sci-fi_buildings", "~clouds_*")

#: Community pack (Wonderdraft pack slug or name) -> style, matched on a word of the name.
COMMUNITY_PACK_RULES: Tuple[Tuple[str, str], ...] = (
    ("tang", "tang"),
    ("arabia", "arabia"),
    ("gothic", "gothic"),
)

GAME_ICONS_SOURCE = "bank:game-icons"
ICON_STYLE = "icon"


def _words(text: str) -> List[str]:
    return [w for w in text.lower().replace("-", "_").replace(" ", "_").split("_") if w]


def wd_set_style(set_name: Optional[str]) -> Optional[str]:
    """Style of a Wonderdraft built-in set ('inked_oak' -> 'wd-inked'), or None when unmapped."""
    if not set_name:
        return None
    s = set_name.lower()
    words = _words(s)
    for kind, text, style in WD_SET_RULES:
        if (kind == "prefix" and s.startswith(text)) or (kind == "exact" and s == text) or \
                (kind == "word" and text in words):
            return style
    return None


def community_pack_style(pack: Optional[str]) -> Optional[str]:
    """Style of a Wonderdraft community pack by its slug / name ('tang-dynasty-by-chan' -> 'tang')."""
    if not pack:
        return None
    words = _words(pack)
    for word, style in COMMUNITY_PACK_RULES:
        if word in words:
            return style
    return None


def style_for(source: Optional[str], pack: Optional[str], set_name: Optional[str]) -> Optional[str]:
    """The style a pre-style stamp row should carry, or None (unmapped, or a source that writes its
    own). Wonderdraft's built-in pack is 'default'; any other pack under source 'wonderdraft' (or
    'wd-pack:*') is a community pack."""
    src = (source or "").lower()
    if src == GAME_ICONS_SOURCE:
        return ICON_STYLE
    if src == "wonderdraft" or src.startswith("wd-pack:"):
        if src == "wonderdraft" and (pack or "default") == "default":
            return wd_set_style(set_name)
        return community_pack_style(pack) or community_pack_style(src.split(":", 1)[-1])
    return None


def with_style(tags: Optional[Sequence[str]], raw: Optional[dict], style: Optional[str]) -> Tuple[List[str], dict]:
    """(tags, raw_data) carrying ``style``: raw_data.style set when missing (an existing one wins),
    and ``style:<that style>`` in the tags. New lists / dicts; ``style`` None changes nothing."""
    tags = list(tags or [])
    raw = dict(raw or {})
    style = raw.get("style") or style
    if not style:
        return tags, raw
    raw["style"] = style
    tag = f"style:{style}"
    if tag not in tags:
        tags.append(tag)
    return tags, raw
