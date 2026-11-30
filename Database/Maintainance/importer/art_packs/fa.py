"""Forgotten Adventures file names (Plan/09 ART2): footprint, variant, look, object.

FA names every asset ``<Object words>_<Look words>_<Variant>[_<more look words>]_<W>x<H>.webp``::

    Coffin_Wood_Walnut_Top_B2_1x2          object Coffin Wood Top, look Walnut, variant B2, 1x2 squares
    Strongbox_A4_Wood_Walnut_Blue_1x1      the variant may sit in the middle
    Wall_BrickWood_Sandstone_Dark_A_Corner_G_2x2   the LAST letter(+digits) token is the variant
    Flesh_Rotten_Wall_Straight_C1_Path     "_Path": a path strip, not a stamp

* footprint: the trailing ``\\d+x\\d+`` token, in 5-ft squares at 200 px/square.
* variant: the last token that is one capital letter with optional digits (``A``, ``B12``).
* look: colour / material / finish words (``LOOK_WORDS``): Walnut, Red, Mossy, Rusty...
* object: everything else, in order. Files with the same folder + object form one **set**, so the
  stamp tool's random pick cycles every variant and look of one thing.

``base_variants`` keeps one look per set (the most common one, ties alphabetical): every distinct
object and every shape variant stays, the 10 recolours of each go.

Pure: no I/O.
"""
from __future__ import annotations

import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

FOOTPRINT = re.compile(r"^(\d{1,2})x(\d{1,2})$", re.I)
VARIANT = re.compile(r"^[A-Z]\d{0,3}$")
#: Words that pick a colour, material or finish of the same object. Lower case.
LOOK_WORDS = frozenset("""
red blue green yellow purple violet black white grey gray brown tan gold golden silver bronze brass copper
orange pink teal cyan beige cream ivory crimson maroon navy turquoise magenta lime olive amber jade azure
dark light pale bright deep dull faded multicolor multicolour multicolor1 multicolor2 multicolor3
multicolor4 rainbow green2 red2 blue2 yellow2 brown2 grey2 white2 black2
ashen walnut oak mahogany birch cherry ebony pine cedar maple willow redwood teak driftwood
earthy redrock sandstone slate volcanic granite marble limestone basalt obsidian cobble mossy
rusty polished tarnished weathered worn clean dirty stained bloody burnt charred rotten frosted snowy
painted plain striped patterned dotted checkered floral ornate
""".split())
#: Words that look like a variant letter but are part of a name ("Dice_D10", "Humanoid_M3").
NOT_VARIANT_AFTER = {"dice": True}


@dataclass(frozen=True)
class FaName:
    stem: str
    tokens: Tuple[str, ...]
    object_words: Tuple[str, ...]
    look_words: Tuple[str, ...]
    variant: Optional[str]
    footprint: Optional[Tuple[int, int]]
    is_path: bool

    @property
    def object_name(self) -> str:
        return " ".join(self.object_words) or self.stem

    @property
    def look(self) -> str:
        return " ".join(self.look_words)


def parse_footprint(token: str) -> Optional[Tuple[int, int]]:
    m = FOOTPRINT.match(token)
    if not m:
        return None
    w, h = int(m.group(1)), int(m.group(2))
    return (w, h) if w > 0 and h > 0 else None


def parse_name(stem: str) -> FaName:
    tokens = tuple(t for t in re.split(r"[_\s]+", stem) if t)
    rest = list(tokens)
    footprint = None
    if rest and parse_footprint(rest[-1]):
        footprint = parse_footprint(rest[-1])
        rest.pop()
    is_path = bool(rest) and rest[-1].lower() in ("path", "paths")
    if is_path:
        rest.pop()
    variant = None
    vi = -1
    for i in range(len(rest) - 1, -1, -1):
        if VARIANT.match(rest[i]) and not (i > 0 and NOT_VARIANT_AFTER.get(rest[i - 1].lower())):
            variant, vi = rest[i], i
            break
    words = [t for i, t in enumerate(rest) if i != vi]
    look = tuple(w for w in words if w.lower() in LOOK_WORDS)
    obj = tuple(w for w in words if w.lower() not in LOOK_WORDS)
    return FaName(stem=stem, tokens=tokens, object_words=obj, look_words=look, variant=variant,
                  footprint=footprint, is_path=is_path)


def set_key(folders: Sequence[str], name: FaName) -> str:
    """Folder + object: what one set (the random-pick group) is keyed on. Folders that only name a
    look ('Crystals/Red', 'Pillars/Marble') are left out, so their files join one set."""
    kept = [f for f in folders if f.lower() not in LOOK_WORDS]
    return "/".join(kept + ["_".join(name.object_words) or name.stem])


def set_label(name: FaName) -> str:
    """The human set name shown in the browser ('Coffin Wood Top')."""
    return " ".join(name.object_words) or name.stem


@dataclass
class Candidate:
    """Anything with a folder list and a parsed name; the catalogue's rows satisfy it."""
    rel: str
    folders: Tuple[str, ...]
    name: FaName
    extra: dict = field(default_factory=dict)


def look_of(it: Candidate) -> str:
    """The file's look including look-only folders ('Crystals/Red/...' -> 'Red')."""
    folder_looks = [f for f in it.folders if f.lower() in LOOK_WORDS]
    return " ".join(dict.fromkeys(folder_looks + list(it.name.look_words)))


def base_variants(items: Iterable[Candidate]) -> List[Candidate]:
    """One look per set: the most common look in the set (ties: alphabetical), every variant of it.
    A set with a single look is kept whole."""
    groups: Dict[str, List[Candidate]] = defaultdict(list)
    for it in items:
        groups[set_key(it.folders, it.name)].append(it)
    out: List[Candidate] = []
    for key in sorted(groups):
        rows = groups[key]
        looks = Counter(look_of(r) for r in rows)
        best = sorted(looks.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
        out.extend(sorted((r for r in rows if look_of(r) == best), key=lambda r: r.rel))
    return out
