"""Battlemap categories for imported art packs (Plan/09 ART2).

Two layers:

* A faithful Python port of ``Client/src/editor/core/assets/packUpload.ts`` (``CATEGORY_KEYWORDS``,
  ``nameWords``, ``forms``, ``categoryOfName``, ``guessCategory``). The browser's folder drop and
  this importer must agree, so ``tests/test_categories.py`` repeats ``packUpload.test.ts`` case
  for case. Change one, change both.
* Pack-specific knowledge on top: Forgotten Adventures' folder names (``FA_FOLDER_CATEGORY``,
  tried deepest folder first, before any keyword guess) and the ``sub:<noun>`` facet
  (``sub_noun``) - "what thing is this" one level below the category (table, barrel, torch).

Pure: no I/O.
"""
from __future__ import annotations

import re
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

DEFAULT_UPLOAD_CATEGORY = "custom"

#: Category -> words that mean it (lower case, singular). Same order and words as packUpload.ts.
CATEGORY_KEYWORDS: Tuple[Tuple[str, Tuple[str, ...]], ...] = (
    ("floors", ("floor", "tile", "ground", "flagstone", "plank", "carpet", "rug", "texture")),
    ("walls", ("wall", "pillar", "column", "fence", "palisade")),
    ("doors", ("door", "gate", "portal", "window", "portcullis")),
    ("furniture", ("furniture", "table", "chair", "bed", "bench", "shelf", "shelve", "bookcase", "bookshelf", "cabinet",
                   "desk", "throne", "stool", "wardrobe", "dresser", "couch", "sofa")),
    ("containers", ("container", "barrel", "crate", "chest", "sack", "box", "urn", "jar", "basket", "keg", "coffin")),
    ("lighting", ("light", "lighting", "torch", "candle", "lamp", "lantern", "brazier", "campfire", "chandelier", "sconce")),
    ("nature", ("nature", "tree", "bush", "shrub", "plant", "flower", "grass", "fern", "mushroom", "vegetation", "foliage",
                "vine", "log", "stump")),
    ("rocks", ("rock", "stone", "boulder", "rubble", "debris", "cliff", "crystal")),
    ("water", ("water", "pond", "puddle", "river", "fountain", "lake")),
    ("structures", ("structure", "stair", "staircase", "ladder", "bridge", "statue", "altar", "well", "tent")),
    ("clutter", ("clutter", "book", "bottle", "food", "tool", "weapon", "armour", "armor", "bone", "skull", "scroll",
                 "potion", "coin", "treasure", "blood")),
    ("props", ("prop", "object", "decor", "decoration", "misc", "item")),
)
BATTLEMAP_CATEGORIES: Tuple[str, ...] = tuple(c for c, _ in CATEGORY_KEYWORDS)

_CAMEL = re.compile(r"([a-z])([A-Z])")
_NON_ALPHA = re.compile(r"[^a-z]+")


def name_words(name: str) -> List[str]:
    """Lower-case words of a name, split on anything not a letter and on camelCase (``nameWords``)."""
    return [w for w in _NON_ALPHA.split(_CAMEL.sub(r"\1 \2", name).lower()) if w]


def forms(w: str) -> List[str]:
    """A word and its likely singulars ("shelves" -> "shelve", "shelf"; "torches" -> "torch")."""
    out = [w]
    if len(w) > 4 and w.endswith("ies"):
        out.append(w[:-3] + "y")
    if len(w) > 4 and w.endswith("ves"):
        out.append(w[:-3] + "f")
    if len(w) > 3 and re.search(r"(ch|sh|x|ss)es$", w):
        out.append(w[:-2])
    if len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
        out.append(w[:-1])
    return out


def category_of_name(name: str) -> Optional[str]:
    """The category one name (a folder or a file stem) implies, or None. Categories are tried in
    CATEGORY_KEYWORDS order, so "stone floor tiles" is floors, not rocks."""
    words = {f for w in name_words(name) for f in forms(w)}
    for cat, keys in CATEGORY_KEYWORDS:
        if any(k in words for k in keys):
            return cat
    return None


def _stem(file_name: str) -> str:
    return re.sub(r"\.[^.]+$", "", file_name)


def _parts(path: str) -> List[str]:
    return [p for p in re.split(r"[\\/]+", path) if p]


def guess_category(path: str) -> str:
    """The deepest folder first, then the file name, then the shallower folders (``guessCategory``)."""
    parts = _parts(path)
    file = parts.pop() if parts else ""
    folders = parts
    deepest = category_of_name(folders[-1]) if folders else None
    if deepest:
        return deepest
    own = category_of_name(_stem(file))
    if own:
        return own
    for i in range(len(folders) - 2, -1, -1):
        c = category_of_name(folders[i])
        if c:
            return c
    return DEFAULT_UPLOAD_CATEGORY


# ------------------------------------------------------------------------------ Forgotten Adventures

def folder_key(name: str) -> str:
    """'!Arranged_Clutter' -> 'arranged clutter': FA folder names without the sort prefixes."""
    return " ".join(name_words(name))


#: FA folder name (``folder_key`` form) -> battlemap category. Tried from the deepest folder up;
#: the first hit wins, so 'Storage/Barrels/Broken' is containers via 'barrels'. Only names that
#: the keyword port gets wrong or misses need to be here, but listing the big ones explicitly
#: keeps a re-categorised keyword list from silently moving thousands of FA rows.
FA_FOLDER_CATEGORY: Dict[str, str] = {
    # furniture
    "furniture": "furniture", "arranged furniture": "furniture", "adornments": "furniture",
    "bathroom": "furniture", "bedding": "furniture", "book stands": "furniture",
    "cooking appliances": "furniture", "covered furniture": "furniture",
    "cupboards and wardrobes": "furniture", "display cases": "furniture", "mirrors": "furniture",
    "nursery": "furniture", "orreries": "furniture", "room dividers": "furniture", "seating": "furniture",
    "shelves": "furniture", "tables": "furniture", "office": "furniture", "radiators": "furniture",
    "clothing rails and hangers": "furniture", "mannequins": "furniture",
    # containers
    "storage": "containers", "arranged storage": "containers", "boxes and crates": "containers",
    "boxes": "containers", "crates": "containers", "luggage": "containers", "sacks": "containers",
    "baskets": "containers", "barrels": "containers", "covered storage": "containers", "buckets": "containers",
    "chests": "containers", "treasure chests": "containers", "safes": "containers", "parcels": "containers",
    "coffins": "containers", "sarcophagi": "containers", "strongboxes": "containers", "pottery": "containers",
    "mail and post boxes": "containers",
    # lighting
    "lightsources": "lighting", "braziers": "lighting", "campfires and firepits": "lighting",
    "candelabras": "lighting", "candles": "lighting", "chandeliers": "lighting", "coals and firewood": "lighting",
    "interior wall lights": "lighting", "lamps": "lighting", "lanterns": "lighting", "pyres": "lighting",
    "torches and sconces": "lighting", "wood debris burnt": "rocks",
    # nature
    "flora": "nature", "natural decor": "nature", "hay": "nature", "stick bundles": "nature", "sticks": "nature",
    "old crops": "nature", "crops": "nature", "tracks": "nature", "burrows": "nature", "nests": "nature", "eggs": "nature",
    # rocks
    "rubble": "rocks", "rocks": "rocks", "boulders": "rocks", "stalagmites": "rocks", "crystals": "rocks",
    "ore": "rocks", "rock ore": "rocks", "pebbles": "rocks", "stones": "rocks", "floor breaks": "rocks",
    # water
    "water": "water", "puddles": "water", "water structures": "structures", "fountains": "water",
    "birdbaths": "water", "basin parts": "water", "aqueducts": "structures", "water wheels": "structures",
    "wells": "structures",
    # walls / doors / floors
    "walls and curbs": "walls", "walls": "walls", "pillars": "walls", "railings and fences": "walls",
    "beams and supports": "walls", "doors": "doors", "windows": "doors", "gates": "doors",
    "wooden walkway tiles": "floors", "rugs and carpets": "floors", "floor inlays": "floors",
    "platforms": "structures",
    # structures
    "structures": "structures", "building": "structures", "stairs and ladders": "structures",
    "bridges": "structures", "statues": "structures", "altars": "structures", "shelters": "structures",
    "tents": "structures", "tarps": "structures", "aesthetics": "structures", "mechanical parts": "structures",
    "busts": "structures", "plinths": "structures", "cranes": "structures", "siege weapons": "structures",
    "barricades": "structures", "burial and graves": "structures", "graves": "structures",
    "tombstones": "structures", "magic circles": "structures",
    # clutter
    "clutter": "clutter", "arranged clutter": "clutter", "adventuring gear": "clutter",
    "baby accessories": "clutter", "canes and umbrellas": "clutter", "cloth": "clutter", "clothing": "clutter",
    "food": "clutter", "games and toys": "clutter", "glassware": "clutter", "kitchenware": "clutter",
    "magic items": "clutter", "paper goods": "clutter", "treasure": "clutter", "vanity": "clutter",
    "writing implements": "clutter", "armor": "clutter", "weapons": "clutter", "gore": "clutter",
    "bones": "clutter", "webs": "clutter", "cobwebs": "clutter", "spiderwebs": "clutter", "webbing": "clutter",
    "spider cocoons": "clutter", "teeth": "clutter", "smoke": "clutter", "spore clouds": "clutter",
    "blast marks": "clutter", "fire": "lighting", "lightning": "props", "magic": "props",
    # props (decor and work gear)
    "decor": "props", "arranged decor": "props", "holidays": "props", "musical instruments": "props",
    "outdoor cooking": "props", "pet accessories": "props", "plaques": "props",
    "restraints and torture": "props", "signs and boards": "props", "wall hangings": "props",
    "targets and dummies": "props", "workplace equipment": "props", "alchemy": "props", "art": "props",
    "book making": "props", "cleaning": "props", "farming": "props", "fishing": "props",
    "law enforcement": "props", "leatherworking": "props", "medical": "props", "mining": "props",
    "smithing": "props", "tailoring": "props", "toolboxes": "props", "wheelbarrows": "props",
    "woodworking": "props", "vehicles": "props", "boats": "props", "carts and wagons": "props", "combat": "props",
}
#: Folders that never hold stamps: tileable textures and path strips (later steps, not stamps).
FA_SKIP_FOLDERS = {"textures", "paths", "animations", "texture overlays", "misc paths", "shadow paths",
                   "cliff paths", "cliff top paths", "under cliff paths", "ridge and slope paths", "bank paths",
                   "elevation", "fire paths", "lightning spell templates", "templates"}

#: Folder words that only say "which region of the pack", never "what thing".
_GENERIC_FOLDER_WORDS = {"core", "settlements", "settlement", "wilderness", "base", "assets", "webp", "fa",
                         "modular", "misc", "mixed", "arranged", "filled", "broken", "empty", "large", "small",
                         "tiny", "medium", "fancy", "simple", "open", "closed", "lit", "unlit", "addons"}


#: (parent folder, folder) pairs whose meaning differs from the folder alone.
FA_PAIR_CATEGORY: Dict[Tuple[str, str], str] = {
    ("workplace equipment", "pottery"): "props",  # a potter's wheel and kiln, not pots to store things in
    ("decor", "storage"): "containers",
    ("clutter", "misc"): "clutter",
}


#: FA's top-level ``!Effects`` folder (fire, lightning, magic, smoke, spore clouds, blast marks):
#: spell and scene effects, their own browser category rather than lighting / props (Plan/09 §7).
#: Not one of packUpload.ts's categories, so it is not in CATEGORY_KEYWORDS (that is a port).
EFFECTS_CATEGORY = "effects"
FA_EFFECTS_TOP = "effects"
#: Sub-folders of !Effects that keep their ordinary category: webs are clutter (Plan/09 §4).
FA_EFFECTS_KEEP = {"webs", "cobwebs", "spiderwebs"}


def fa_category(folders: Sequence[str], stem: str) -> str:
    """Category of an FA file: the ``!Effects`` tree is 'effects' (bar its webs); otherwise FA
    folder names deepest-first, then the keyword port on the whole path (file name, then shallower
    folders), then 'props' (everything in FA is a prop of some kind; 'custom' is the browser's
    catch-all for unknown uploads)."""
    keys = [folder_key(f) for f in folders]
    if keys and keys[0] == FA_EFFECTS_TOP and not (set(keys[1:]) & FA_EFFECTS_KEEP):
        return EFFECTS_CATEGORY
    for i in range(len(keys) - 1, -1, -1):
        if i > 0 and (keys[i - 1], keys[i]) in FA_PAIR_CATEGORY:
            return FA_PAIR_CATEGORY[(keys[i - 1], keys[i])]
        cat = FA_FOLDER_CATEGORY.get(keys[i])
        if cat:
            return cat
    g = guess_category("/".join(list(folders) + [stem + ".png"]))
    return "props" if g == DEFAULT_UPLOAD_CATEGORY else g


#: Content tag the editor's asset browser hides by default (Plan/09 §7: the horror biome).
GORE_TAG = "content:gore"
#: Top (biome) folders whose every row is horror art: corpses, flesh, cysts, pustules, flesh walls.
FA_GORE_BIOMES = {"horror"}
#: Folders that are gore wherever they sit (Astral's Ceremorph 'Gore': brains, eaten skulls).
#: Ordinary bones, skulls, blood splatter, torture gear and bloody bandages elsewhere are not.
FA_GORE_FOLDERS = {"gore", "corpses", "flesh"}


def fa_is_gore(folders: Sequence[str]) -> bool:
    """Whether an FA file (folders after the container, biome first) is horror / gore art."""
    keys = [folder_key(f) for f in folders]
    if keys and keys[0] in FA_GORE_BIOMES:
        return True
    return any(k in FA_GORE_FOLDERS for k in keys)


def is_skipped_folder(folders: Iterable[str]) -> bool:
    return any(folder_key(f) in FA_SKIP_FOLDERS or folder_key(f).endswith(" paths") for f in folders)


# ------------------------------------------------------------------------------ sub:<noun>

#: Nouns worth a facet chip, singular. Multi-word ones are matched on adjacent words first.
SUB_NOUNS: Tuple[str, ...] = (
    # furniture
    "table", "chair", "stool", "bench", "bed", "bunk", "cot", "crib", "cradle", "hammock", "shelf", "bookshelf",
    "bookcase", "desk", "throne", "wardrobe", "cupboard", "cabinet", "dresser", "drawer", "counter", "bar", "couch",
    "sofa", "chaise", "pew", "armchair", "ottoman", "pillow", "blanket", "mattress", "mirror", "bath", "bathtub",
    "toilet", "sink", "screen", "divider", "lectern", "orrery", "mannequin", "stove", "oven", "fireplace",
    "display", "case", "rack",
    # containers
    "barrel", "keg", "cask", "crate", "box", "chest", "strongbox", "safe", "sack", "bag", "basket", "bucket", "urn",
    "jar", "pot", "vase", "amphora", "coffin", "sarcophagus", "luggage", "suitcase", "parcel", "trunk",
    # lighting
    "torch", "sconce", "candle", "candelabra", "brazier", "campfire", "firepit", "fire", "lantern", "lamp",
    "chandelier", "pyre", "coal", "firewood", "orb",
    # nature
    "tree", "canopy", "bush", "shrub", "fern", "flower", "plant", "grass", "weed", "mushroom", "fungus", "log",
    "stump", "branch", "twig", "stick", "root", "vine", "ivy", "moss", "leaf", "reed", "cactus", "hay", "crop",
    "track", "burrow", "nest", "egg", "lily", "seaweed", "coral", "kelp",
    # rocks
    "boulder", "rock", "stone", "pebble", "rubble", "stalagmite", "stalactite", "crystal", "ore", "cliff", "geode",
    # water
    "puddle", "pond", "fountain", "basin", "birdbath", "waterfall", "shore",
    # doors / walls / floors
    "door", "gate", "portcullis", "window", "trapdoor", "wall", "curb", "fence", "railing", "palisade", "pillar",
    "column", "beam", "brace", "support", "rug", "carpet", "walkway", "tile", "inlay", "plaque",
    # structures
    "stair", "stairs", "ladder", "bridge", "statue", "bust", "altar", "well", "tent", "tarp", "awning", "shelter",
    "platform", "plinth", "aqueduct", "wheel", "crane", "lever", "pipe", "gear", "grave", "tombstone", "gravestone",
    "headstone", "crypt", "circle", "obelisk", "shrine", "stall", "booth", "dock", "pier", "mast", "anchor",
    "cannon", "ballista", "catapult", "trebuchet", "barricade", "scaffold",
    # clutter
    "book", "tome", "scroll", "paper", "letter", "map", "bottle", "potion", "flask", "vial", "glass", "goblet",
    "cup", "mug", "plate", "bowl", "dish", "cutlery", "knife", "fork", "spoon", "pan", "kettle", "cauldron",
    "food", "bread", "cheese", "meat", "fish", "fruit", "vegetable", "pie", "cake", "coin", "gem", "jewel", "gold",
    "treasure", "crown", "ring", "necklace", "dice", "card", "toy", "doll", "game", "bone", "skull", "skeleton",
    "corpse", "body", "blood", "gore", "flesh", "web", "cobweb", "cocoon", "tooth", "cloth", "clothing", "hat",
    "boot", "belt", "cloak", "sock", "weapon", "sword", "axe", "spear", "bow", "arrow", "shield", "armor",
    "helmet", "quill", "ink", "candle", "rope", "chain", "cage", "shackle", "umbrella", "cane",
    # props / work gear
    "anvil", "forge", "workbench", "bench", "loom", "spinning", "wheelbarrow", "cart", "wagon", "carriage",
    "boat", "rowboat", "canoe", "ship", "net", "fishing", "trap", "target", "dummy", "sign", "signpost", "board",
    "banner", "flag", "tapestry", "painting", "instrument", "drum", "lute", "harp", "piano", "organ", "easel",
    "alembic", "still", "distillery", "beaker", "tool", "toolbox", "pickaxe", "shovel", "hammer", "saw",
    "broom", "mop", "scale", "smoke", "spore", "cloud", "mark", "lightning", "pumpkin", "wreath",
)
_SUB_SET = set(SUB_NOUNS)
#: Two-word nouns that read better than either half ("Spider_Cocoon" -> cocoon is fine, but
#: "Treasure_Chest" -> chest; "Wall_Light" -> sconce).
_SUB_PAIRS = {("wall", "light"): "sconce", ("treasure", "chest"): "chest", ("fire", "pit"): "firepit",
              ("book", "shelf"): "bookshelf", ("camp", "fire"): "campfire", ("trap", "door"): "trapdoor",
              ("grave", "stone"): "gravestone", ("tomb", "stone"): "tombstone", ("rowing", "boat"): "rowboat",
              ("tree", "branch"): "branch", ("water", "wheel"): "wheel", ("spider", "web"): "web"}
_SUB_ALIASES = {"stairs": "stair", "candelabrum": "candelabra", "armour": "armor", "bookcase": "bookshelf",
                "headstone": "gravestone", "cask": "barrel", "sofa": "couch", "bathtub": "bath",
                "gravestone": "gravestone", "cobweb": "web"}


def _singulars(word: str) -> List[str]:
    return forms(word)


def sub_noun(stem_words: Sequence[str], folders: Sequence[str]) -> Optional[str]:
    """The ``sub:`` facet: the first known noun among the file's object words (pairs first), else
    the deepest folder that names one. ``Coffin_Black_Top`` -> coffin; ``Wall_Light_Metal`` -> sconce."""
    words = [w.lower() for w in stem_words]
    for i in range(len(words) - 1):
        for a in _singulars(words[i]):
            for b in _singulars(words[i + 1]):
                if (a, b) in _SUB_PAIRS:
                    return _SUB_PAIRS[(a, b)]
    for w in words:
        for f in _singulars(w):
            if f in _SUB_SET:
                return _SUB_ALIASES.get(f, f)
    for folder in reversed(folders):
        ws = [w for w in name_words(folder) if w not in _GENERIC_FOLDER_WORDS]
        for w in reversed(ws):
            for f in _singulars(w):
                if f in _SUB_SET:
                    return _SUB_ALIASES.get(f, f)
    return None
