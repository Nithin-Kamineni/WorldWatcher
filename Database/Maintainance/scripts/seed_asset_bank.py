"""Register the asset bank's icons as editor stamps (Phase 8): every game-icons.net SVG fetched by
fetch_asset_bank.py becomes a searchable stamp in the editor's asset browser.

Each icon is rasterised once (resvg, a pure wheel: ``resvg-py``) to a 512 px white glyph on
transparency with a soft dark outline, so it reads on parchment and on dark ground alike and takes
a tint cleanly (white x tint = tint). Writes:

* an ``assets`` row per distinct PNG (asset_type 'editor_asset', source 'bank'), the file at
  ``<assets>/editor/bank-icons/<sha256>.png`` (git-ignored, like all editor art). Matched on sha256.
* an ``editor_assets`` row per icon: source ``bank:game-icons``, kind ``stamp``, pack
  ``game-icons``, set = the author's folder, category from name heuristics (buildings, creatures,
  weapons, ...), tags from the name, keyed on ``raw_data.bank_key`` = "game-icons/<author>/<name>".
  raw_data also carries the author, licence and credit line (CC BY 3.0 needs the credit).

The asset browser ranks ``bank:*`` after every other source (Client assets/priority.ts, and
SOURCE_RANK_SQL on the server).

Idempotent: a second run renders nothing and inserts nothing - an icon whose SVG and render
settings are unchanged keeps its image. User state (is_favorite, default_scale) is never
overwritten. ``--prune`` removes bank rows whose icon is gone from the manifest.

    Database/Maintainance/.venv/Scripts/python.exe -I Database/Maintainance/scripts/seed_asset_bank.py
        [--prune] [--dry-run] [--limit N] [--json]
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import sys
import time
from typing import Callable, Dict, Iterable, List, Optional, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)  # Database/Maintainance
REPO = os.path.dirname(os.path.dirname(ROOT))
sys.path.insert(0, HERE)
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from importer import asset_styles  # noqa: E402

MANIFEST =os.path.join(ROOT, "asset_bank", "manifest.json")
SOURCE = "bank:game-icons"
ASSET_SOURCE = "bank"
PACK = "game-icons"
ICON_DIR = "editor/bank-icons"  # relative to the assets dir
#: Bump when the look changes: every icon re-renders on the next seed.
RENDER = {"version": 1, "size": 512, "pad": 24, "outline_px": 9, "outline": "#1d1912"}
DEFAULT_SCALE = 0.28  # 512 px -> ~144 px, the median Wonderdraft symbol

# ------------------------------------------------------------------------------ heuristics

#: category -> name tokens (singular; a trailing 's' is stripped before matching). First match wins,
#: in this order, so "dragon-shield" is armour and "castle-ruins" a building.
CATEGORIES: Tuple[Tuple[str, Tuple[str, ...]], ...] = (
    ("buildings", ("castle", "tower", "house", "church", "temple", "fort", "fortress", "keep", "village", "hut", "tent",
                   "barn", "mill", "windmill", "lighthouse", "gate", "bridge", "ruin", "tomb", "pyramid", "arch",
                   "chapel", "cathedral", "shrine", "inn", "tavern", "palace", "mansion", "cabin", "igloo", "pagoda",
                   "dome", "colosseum", "greek", "stockade", "watchtower", "well", "dungeon", "mine",
                   "city", "town", "factory", "shop", "market", "stall", "warehouse", "monastery", "abbey",
                   "obelisk", "statue", "monument", "gravestone", "tombstone", "graveyard", "mausoleum",
                   "dam", "aqueduct", "harbor", "harbour", "dock", "pier", "wall", "door", "portcullis", "stair",
                   "building", "home", "manor", "hall", "barracks", "forge", "smithy", "school", "bank", "prison")),
    ("vehicles", ("ship", "boat", "cart", "wagon", "carriage", "car", "plane", "airship", "sail", "sailboat", "galleon",
                  "canoe", "raft", "submarine", "rocket", "spaceship", "train", "tank", "truck", "bicycle", "zeppelin",
                  "balloon", "drakkar", "caravel", "longship", "helicopter", "jet", "anchor")),
    ("armour", ("shield", "helmet", "helm", "armor", "armour", "gauntlet", "breastplate", "chainmail", "mail", "visor",
                "pauldron", "greave", "cuirass", "boot")),
    ("weapons", ("sword", "axe", "bow", "arrow", "spear", "dagger", "mace", "hammer", "gun", "pistol", "rifle", "crossbow",
                 "flail", "halberd", "blade", "katana", "scimitar", "saber", "sabre", "trident", "lance", "pike", "club",
                 "whip", "sling", "shuriken", "knife", "bomb", "cannon", "grenade", "musket", "revolver", "scythe",
                 "sickle", "glaive", "rapier", "claymore", "javelin", "quiver", "catapult", "trebuchet", "ballista")),
    ("creatures", ("dragon", "wolf", "monster", "beast", "bird", "fish", "horse", "spider", "snake", "bear", "cat", "dog",
                   "demon", "ghost", "goblin", "orc", "troll", "griffin", "gryphon", "unicorn", "kraken", "octopus",
                   "squid", "whale", "shark", "eagle", "raven", "crow", "owl", "bat", "rat", "mouse", "lion", "tiger",
                   "boar", "pig", "cow", "bull", "goat", "sheep", "deer", "stag", "fox", "rabbit", "frog", "toad",
                   "turtle", "tortoise", "crab", "lizard", "scorpion", "insect", "bug", "beetle", "ant", "bee",
                   "wasp", "butterfly", "moth", "worm", "serpent", "hydra", "wyvern", "basilisk", "cyclops", "giant",
                   "ogre", "minotaur", "centaur", "mermaid", "harpy", "phoenix", "pegasus", "chimera", "zombie",
                   "skeleton", "vampire", "werewolf", "mummy", "lich", "imp", "elemental", "golem", "slime", "ooze",
                   "tentacle", "claw", "fang", "paw", "hoof", "dinosaur", "elephant", "monkey", "ape", "gorilla",
                   "camel", "chicken", "rooster", "duck", "swan", "parrot", "penguin", "dolphin", "seal", "jellyfish",
                   "snail", "slug", "mosquito", "fly", "dragonfly", "griffon", "behemoth", "leviathan", "wyrm")),
    ("people", ("person", "man", "woman", "king", "queen", "prince", "princess", "knight", "wizard", "witch", "mage",
                "warrior", "soldier", "archer", "monk", "priest", "nun", "pirate", "ninja", "samurai", "viking",
                "barbarian", "thief", "rogue", "assassin", "bard", "druid", "paladin", "ranger", "cleric", "merchant",
                "farmer", "peasant", "guard", "elf", "dwarf", "gnome", "halfling", "hobbit", "face", "head", "mask",
                "hood", "crowd", "family", "child", "baby", "player", "character", "hero", "sorcerer", "necromancer",
                "jester", "executioner", "cowboy", "hand", "fist", "eye", "skull", "heart", "brain", "foot", "leg")),
    ("nature", ("tree", "forest", "leaf", "flower", "mountain", "rock", "stone", "volcano", "wave", "water", "sun", "moon",
                "star", "cloud", "fire", "flame", "mushroom", "plant", "grass", "palm", "cactus", "island", "river",
                "lake", "sea", "ocean", "rain", "snow", "lightning", "storm", "tornado", "wind", "earth", "planet",
                "desert", "swamp", "jungle", "oak", "pine", "rose", "vine", "root", "seed", "fruit", "apple", "grapes",
                "wheat", "corn", "herb", "lotus", "clover", "bush", "log", "crystal", "ice", "glacier", "hill",
                "canyon", "cliff", "cave", "waterfall", "geyser", "comet", "meteor", "rainbow", "sunrise", "sunset", "night",
                "tide", "coral", "shell", "feather", "egg", "bone", "acorn", "berry", "pumpkin", "carrot")),
    ("magic", ("spell", "rune", "magic", "orb", "aura", "portal", "pentagram", "wand", "staff", "crystal-ball", "potion",
               "elixir", "cauldron", "tome", "grimoire", "sigil", "glyph", "enchant", "curse", "summon", "spark",
               "beam", "vortex", "lightning-trio", "magic-swirl", "fairy", "angel", "halo", "ankh", "totem", "idol",
               "relic", "artifact", "holy", "unholy", "divine", "arcane", "mystic", "occult", "eldritch", "rift")),
    ("items", ("scroll", "book", "chest", "coin", "key", "ring", "crown", "gem", "jewel", "diamond", "bag", "bottle", "map",
               "compass", "lantern", "torch", "candle", "lamp", "cup", "goblet", "chalice", "flag", "banner", "barrel",
               "crate", "box", "sack", "rope", "chain", "lock", "hourglass", "clock", "bell", "horn", "drum", "lute",
               "harp", "flute", "pipe", "dice", "card", "letter", "envelope", "quill", "ink", "paper", "pouch",
               "purse", "wallet", "money", "gold", "treasure", "trophy", "medal", "amulet", "necklace", "bracelet",
               "pendant", "tiara", "throne", "chair", "table", "bed", "anvil", "pickaxe", "shovel", "spade", "tool",
               "wrench", "saw", "nail", "needle", "thread", "mirror", "telescope", "spyglass", "magnifying-glass",
               "food", "bread", "meat", "cheese", "wine", "beer", "mug", "pot", "pan", "plate", "fork", "spoon",
               "basket", "bucket", "ladder", "trap", "cage", "net", "hook", "fishing", "tent-pole", "backpack",
               "cloak", "robe", "hat", "glove", "belt", "shirt", "dress", "shoe", "tunic")),
    ("signs", ("sign", "signpost", "arrow-sign", "checkpoint", "skull-crossed-bones", "biohazard", "radioactive", "danger",
               "warning", "target", "crosshair", "position", "marker", "pin", "flag", "pennant", "cross", "plus",
               "minus", "check", "question", "exclamation", "info", "number", "letter", "symbol", "emblem", "badge",
               "insignia", "crest", "seal", "stamp", "mark", "circle", "square", "triangle", "hexagon", "pentagon")),
)
_TOKEN_TO_CATEGORY: Dict[str, str] = {}
for _cat, _words in CATEGORIES:
    for _w in _words:
        _TOKEN_TO_CATEGORY.setdefault(_w, _cat)
FALLBACK_CATEGORY = "icons"
#: Body parts and the like describe WHICH bit of something: "dragon-head" is a creature, not a person.
WEAK_TOKENS = {"head", "face", "hand", "fist", "eye", "skull", "heart", "brain", "foot", "leg", "claw", "fang", "paw",
               "hoof", "mask", "hood", "wing", "tail", "bone", "egg", "feather", "shell"}
STOPWORDS = {"and", "of", "the", "a", "on", "in", "with", "to", "for", "at", "by", "up", "down", "front", "back",
             "side", "view", "small", "big", "large", "double", "triple", "single", "half", "full", "open",
             "closed", "broken", "old", "new", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0"}


def _singular(tok: str) -> str:
    if len(tok) > 4 and tok.endswith("ies"):
        return tok[:-3] + "y"
    if len(tok) > 3 and tok.endswith("s") and not tok.endswith("ss"):
        return tok[:-1]
    return tok


def icon_category(name: str) -> str:
    """Heuristic category of an icon from its slug ('castle-ruins' -> 'buildings'). Multi-word keys
    ('crystal-ball') beat single tokens; otherwise the LAST matching token wins - in English the head
    noun comes last ('dragon-shield' is a shield, 'sword-tower' a tower) - but body parts count only
    when nothing else matches ('dragon-head' is a creature)."""
    slug = name.lower()
    for cat, words in CATEGORIES:
        for w in words:
            if "-" in w and w in slug:
                return cat
    toks = [_singular(t) for t in slug.split("-") if t]
    for weak in (False, True):
        for tok in reversed(toks):
            cat = _TOKEN_TO_CATEGORY.get(tok)
            if cat and (tok in WEAK_TOKENS) == weak:
                return cat
    return FALLBACK_CATEGORY


def icon_tags(name: str, category: str) -> List[str]:
    """Tags: 'icon', the category and the meaningful name tokens (singular), at most 8."""
    out: List[str] = ["icon", category]
    for t in name.lower().split("-"):
        t = _singular(t)
        if len(t) >= 3 and t not in STOPWORDS and t not in out:
            out.append(t)
    return out[:8]


# ------------------------------------------------------------------------------ rendering

_BACKGROUND = re.compile(rb'<path\s+d="M0 0h512v512H0z"\s*/>')


def _rasterise(svg: bytes, size: int) -> bytes:
    import resvg_py  # Database/Maintainance/requirements.txt

    return bytes(resvg_py.svg_to_bytes(svg_string=svg.decode("utf-8"), width=size, height=size))


def render_icon(svg: bytes, rasterise: Optional[Callable[[bytes, int], bytes]] = None) -> bytes:
    """game-icons SVG (white glyph on a black 512² square) -> RGBA PNG: the white glyph on
    transparency with a soft dark outline, padded so the outline never clips."""
    from PIL import Image, ImageFilter

    rasterise = rasterise or _rasterise
    size, pad, ow = RENDER["size"], RENDER["pad"], RENDER["outline_px"]
    glyph_svg = _BACKGROUND.sub(b"", svg, count=1)
    inner = size - 2 * pad
    with Image.open(io.BytesIO(rasterise(glyph_svg, inner))) as im:
        alpha = im.convert("RGBA").getchannel("A")
    mask = Image.new("L", (size, size), 0)
    mask.paste(alpha, (pad, pad))
    # Outline = the glyph grown by ~ow px: a blur, then a steep curve (a soft-edged dilation).
    grown = mask.filter(ImageFilter.GaussianBlur(ow * 0.6)).point(lambda v: min(255, v * 6))
    grown = grown.filter(ImageFilter.GaussianBlur(1.2))
    r, g, b = (int(RENDER["outline"][i:i + 2], 16) for i in (1, 3, 5))
    out = Image.new("RGBA", (size, size), (r, g, b, 0))
    out.putalpha(grown)
    white = Image.new("RGBA", (size, size), (255, 255, 255, 0))
    white.putalpha(mask)
    out = Image.alpha_composite(out, white)
    buf = io.BytesIO()
    out.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


# ------------------------------------------------------------------------------ catalogue


def catalogue(manifest: dict, bank_root: str) -> List[dict]:
    """One dict per icon on disk listed by the manifest (no rendering, no DB)."""
    icons = manifest.get("icons") or {}
    authors = icons.get("authors") or {}
    rows = []
    for key, svg_sha in sorted((icons.get("icons") or {}).items()):
        author, _, name = key.partition("/")
        a = authors.get(author)
        if not a or not name:
            continue
        path = os.path.join(bank_root, "icons", "game-icons", author, f"{name}.svg")
        if not os.path.isfile(path):
            continue
        cat = icon_category(name)
        rows.append({
            "key": f"{PACK}/{key}",
            "path": path,
            "svg_sha256": svg_sha,
            "name": name,
            "set_name": author,
            "category": cat,
            "tags": icon_tags(name, cat),
            "raw": {
                "bank_key": f"{PACK}/{key}",
                "bank": PACK,
                "author": a["name"],
                "author_url": a.get("url"),
                "licence": a.get("licence", "CC-BY-3.0"),
                "credit": f"Icon made by {a['name']}, https://game-icons.net",
                "svg_sha256": svg_sha,
                "render": RENDER["version"],
                "draw_mode": "normal",
            },
        })
    return rows


# ------------------------------------------------------------------------------ DB

COLS = ("kind", "pack", "set_name", "category", "name", "tags", "asset_id", "width", "height", "anchor_x", "anchor_y",
        "paintable", "custom_colours", "raw_data")
CASTS = {"tags": "::text[]", "raw_data": "::jsonb", "anchor_x": "::real", "anchor_y": "::real", "asset_id": "::uuid",
         "width": "::int", "height": "::int", "custom_colours": "::int", "paintable": "::boolean"}


def default_assets_dir() -> str:
    env = os.environ.get("WW_ASSETS_DIR")
    if env:  # relative values are relative to Server/, as in app/core/config.py
        return os.path.normpath(os.path.join(REPO, "Server", env)) if not os.path.isabs(env) else env
    return os.path.join(ROOT, "assets")


def ensure_png(cur, assets_dir: str, png: bytes, key: str, cache: dict, write: bool):
    sha = hashlib.sha256(png).hexdigest()
    if sha in cache:
        return cache[sha]
    cur.execute("SELECT id FROM assets WHERE sha256 = %s", (sha,))
    hit = cur.fetchone()
    if hit:
        cache[sha] = hit[0]
        return hit[0]
    storage_path = f"{ICON_DIR}/{sha}.png"
    if write:
        full = os.path.join(assets_dir, *storage_path.split("/"))
        os.makedirs(os.path.dirname(full), exist_ok=True)
        if not os.path.isfile(full):
            with open(full + ".tmp", "wb") as fh:
                fh.write(png)
            os.replace(full + ".tmp", full)
    cur.execute(
        """INSERT INTO assets (filename, storage_path, asset_type, mime_type, width, height, file_size,
                               sha256, source, source_path, raw_data)
           VALUES (%s, %s, 'editor_asset', 'image/png', %s, %s, %s, %s, %s, %s, %s::jsonb) RETURNING id""",
        (key.rsplit("/", 1)[-1] + ".png", storage_path, RENDER["size"], RENDER["size"], len(png), sha, ASSET_SOURCE, key,
         json.dumps({"bank_key": key})),
    )
    cache[sha] = cur.fetchone()[0]
    return cache[sha]


def run(manifest: dict, bank_root: str, assets_dir: str, *, prune: bool = False, dry_run: bool = False,
        limit: Optional[int] = None, connect=None, render: Callable[[bytes], bytes] = render_icon, progress: bool = True) -> dict:
    import psycopg2

    from seed_editor_assets import db_settings, table_ready

    summary = {"ok": True, "icons": 0, "inserted": 0, "updated": 0, "unchanged": 0, "rendered": 0, "pruned": 0, "problems": []}
    rows = catalogue(manifest, bank_root)
    if limit:
        rows = rows[:limit]
    summary["icons"] = len(rows)
    conn = (connect or (lambda: psycopg2.connect(**db_settings())))()
    try:
        cur = conn.cursor()
        missing = table_ready(cur)
        if missing:
            summary.update(ok=False, problems=["not ready: " + ", ".join(missing)])
            return summary
        cur.execute("SELECT raw_data->>'bank_key', id, raw_data->>'svg_sha256', (raw_data->>'render')::int, asset_id "
                    "FROM editor_assets WHERE source = %s AND raw_data ? 'bank_key'", (SOURCE,))
        existing = {k: (i, s, rv, a) for k, i, s, rv, a in cur.fetchall()}
        cache: dict = {}
        placeholders = ", ".join(f"%s{CASTS.get(c, '')}" for c in COLS)
        started = last = time.time()
        for n, r in enumerate(rows, 1):
            ex = existing.get(r["key"])
            # ex = (editor_assets id, svg sha256, render version, asset id)
            if ex and ex[1] == r["svg_sha256"] and ex[2] == RENDER["version"]:
                asset_id = ex[3]
            else:
                with open(r["path"], "rb") as fh:
                    svg = fh.read()
                try:
                    png = render(svg)
                except Exception as exc:  # a malformed SVG must not stop the other 4,000
                    summary["problems"].append(f"{r['key']}: render failed ({exc})")
                    continue
                summary["rendered"] += 1
                asset_id = ensure_png(cur, assets_dir, png, r["key"], cache, not dry_run)
            tags, raw = asset_styles.with_style(r["tags"], r["raw"], asset_styles.ICON_STYLE)  # Plan/09 ART1
            vals = ("stamp", PACK, r["set_name"], r["category"], r["name"], tags, str(asset_id), RENDER["size"],
                    RENDER["size"], 0.5, 0.5, False, 0, json.dumps(raw, sort_keys=True))
            if ex is None:
                cur.execute(f"INSERT INTO editor_assets (source, default_scale, {', '.join(COLS)}) VALUES (%s, %s, {placeholders})",
                            (SOURCE, DEFAULT_SCALE) + vals)
                summary["inserted"] += 1
            else:
                cur.execute(
                    f"UPDATE editor_assets SET ({', '.join(COLS)}) = ({placeholders}) "
                    f"WHERE id = %s AND ({', '.join(COLS)}) IS DISTINCT FROM ({placeholders})",
                    vals + (ex[0],) + vals,
                )
                summary["updated" if cur.rowcount else "unchanged"] += 1
            if progress and time.time() - last > 3:
                last = time.time()
                print(f"  {n}/{len(rows)} icons ({summary['rendered']} rendered, {time.time() - started:.0f}s)", flush=True)
        gone: List[str] = []
        if prune and not limit:
            keep = {r["key"] for r in rows}
            stale = [str(v[0]) for k, v in existing.items() if k not in keep]
            if stale:
                cur.execute("DELETE FROM editor_assets WHERE id = ANY(%s::uuid[])", (stale,))
                summary["pruned"] = cur.rowcount
        if prune:
            cur.execute(
                """DELETE FROM assets a WHERE a.asset_type = 'editor_asset' AND a.source = %s
                   AND NOT EXISTS (SELECT 1 FROM editor_assets e WHERE e.asset_id = a.id OR e.colour_mask_asset_id = a.id)
                   RETURNING storage_path""", (ASSET_SOURCE,))
            gone = [p for (p,) in cur.fetchall()]
        if dry_run:
            conn.rollback()
        else:
            conn.commit()
            for p in gone:
                full = os.path.join(assets_dir, *p.split("/"))
                if os.path.isfile(full):
                    os.remove(full)
        cur.execute("SELECT category, count(*) FROM editor_assets WHERE source = %s GROUP BY 1 ORDER BY 2 DESC", (SOURCE,))
        summary["categories"] = dict(cur.fetchall())
        return summary
    finally:
        conn.close()


def load_manifest(path: str = MANIFEST) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--prune", action="store_true", help="delete bank rows whose icon left the manifest")
    ap.add_argument("--dry-run", action="store_true", help="do everything, then roll back (no files written)")
    ap.add_argument("--limit", type=int, default=None, help="only the first N icons (trying the look)")
    ap.add_argument("--assets-dir", default=None, help="WorldWatcher assets dir (default WW_ASSETS_DIR or Database/Maintainance/assets)")
    ap.add_argument("--json", action="store_true", help="print the summary as one JSON line")
    a = ap.parse_args()
    if not os.path.isfile(MANIFEST):
        sys.exit(f"{MANIFEST} not found - run fetch_asset_bank.py first")
    bank_root = os.path.join(ROOT, "assets", "editor", "bank")
    result = run(load_manifest(), bank_root, a.assets_dir or default_assets_dir(), prune=a.prune, dry_run=a.dry_run, limit=a.limit)
    if a.json:
        print(json.dumps(result, default=str))
    else:
        print(f"icons: {result['icons']}; editor_assets: {result['inserted']} inserted, {result['updated']} updated, "
              f"{result['unchanged']} unchanged, {result['pruned']} pruned; {result['rendered']} rendered"
              + (" [dry run, rolled back]" if a.dry_run else ""))
        for cat, n in (result.get("categories") or {}).items():
            print(f"  {cat:12} {n}")
        for msg in result["problems"][:30]:
            print("  ! " + msg)
    sys.exit(0 if result["ok"] else 2)
