"""Register the asset bank's map symbols as editor stamps (Plan/09 ART3/ART4): the atlas "Ink" house
style - K. M. Alexander's #NoBadMaps sets (CC0), the Sanson 1688 extraction (public domain) and
Kenney's cartography / scribble packs (CC0, their own "kenney-ink" style) - fetched by
``fetch_asset_bank.py --only symbols`` into ``assets/editor/bank/symbols/``.

Every image becomes **black ink on transparency**, like Wonderdraft's inked set, so it recolours
the same way (draw mode ``sample_color``, paintable, no custom-colour masks - what the WD inked
mountain rows carry in the DB):

* alpha = source alpha x ink, where ink = 255 - luminance through a small levels step (paper
  noise below ``INK["floor"]`` -> 0), so a black-on-transparent PNG keeps its alpha exactly, a
  black-on-white scan loses its paper, and nothing leaves a grey box behind;
* trimmed to the ink with a small even pad, long edge capped at ``INK["max_side"]``;
* anchored bottom-centre (x 0.5, y = the bottom of the ink), like WD's symbols;
* ``default_scale`` brings each kind to a WD-like size on the map (a town ~90 px, a castle ~95,
  a tree ~36) whatever resolution the source was drawn at.

Rows: an ``assets`` row per distinct PNG (asset_type 'editor_asset', source 'bank', file at
``<assets>/editor/bank-symbols/<sha256>.png``) and an ``editor_assets`` row per symbol: source
``bank:<source>`` (``bank:kma``, ``bank:sanson-1688``, ``bank:kenney``), kind ``stamp``, pack = the
source, set = the set id, category ``symbols`` / ``mountains`` / ``trees`` (WD's three atlas
categories, so they sit beside the inked set in the browser's facets), tags ``style:<id>``,
``sub:<noun>`` (village, castle, monastery, mine, hills, ...) and ``atlas:<group>`` (Plan/09 §4:
settlements, fortifications, landmarks, terrain, sea, decoration). raw_data carries style, licence,
source_url, credit ('' - CC0 / PD need none), licence_checked, bank_key and the ink settings.

Idempotent like seed_asset_bank.py: keyed on ``raw_data.bank_key``, unchanged rows are left alone,
user state (is_favorite, default_scale) is never overwritten on update.

``--dry-run`` is READ-ONLY: a read-only DB session (or none with ``--offline``), nothing inserted,
no files written except what ``--preview`` / ``--contact-sheet`` ask for. It prints the counts per
``atlas:`` group and ``sub:`` tag against the Plan/09 §4 targets.

    Database/Maintainance/.venv/Scripts/python.exe -I Database/Maintainance/scripts/seed_symbol_bank.py
        [--dry-run] [--offline] [--source kma|sanson-1688|kenney] [--exclude-set ID] [--limit N]
        [--contact-sheet out.png] [--preview DIR] [--prune] [--json]
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import random
import re
import sys
import time
from collections import Counter, defaultdict
from typing import Dict, Iterable, List, Optional, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)  # Database/Maintainance
REPO = os.path.dirname(os.path.dirname(ROOT))
sys.path.insert(0, HERE)

MANIFEST = os.path.join(ROOT, "asset_bank", "manifest.json")
BANK = os.path.join(ROOT, "assets", "editor", "bank")
ASSET_SOURCE = "bank"
ICON_DIR = "editor/bank-symbols"  # relative to the assets dir
#: Bump when the processing changes: every symbol re-renders on the next seed.
INK = {"version": 1, "floor": 22, "alpha_min": 10, "max_side": 1024, "pad_frac": 0.03, "pad_min": 2}
DRAW = {"draw_mode": "sample_color", "paintable": True, "custom_colours": 0}  # = WD inked mountains

#: Plan/09 §4 atlas targets (in the house style).
TARGETS = {"settlements": 80, "fortifications": 30, "landmarks": 60, "terrain": 300, "sea": 30, "decoration": 30}

# ------------------------------------------------------------------------------ classification

#: (sub, atlas group, keywords). The path's folders and file name are tokenised (singular, lower,
#: camelCase split); the FIRST rule with a matching keyword wins, so the order is the precedence:
#: decoration before sea before forts before landmarks before settlements before terrain
#: ("Cartouches/Trees" is decoration, "Settlements/Fort" a fort, "Landforms/Caves" a cave).
RULES: Tuple[Tuple[str, str, Tuple[str, ...]], ...] = (
    ("compass", "decoration", ("compass", "compassrose", "windrose")),
    ("wind-head", "decoration", ("wind", "winds")),
    ("cartouche", "decoration", ("cartouche", "frame", "title", "ribbon", "banner", "scroll", "flourish", "border")),
    ("scale-bar", "decoration", ("scale", "scalebar")),
    ("seal", "decoration", ("seal", "stamp", "chop")),
    ("figure", "decoration", ("people", "person", "figure", "putto", "cherub", "allegory")),
    ("number", "decoration", ("number", "numeral", "letter")),
    ("marker", "decoration", ("marker", "flag", "pin", "element", "shield", "diamond", "crown", "sign", "signs")),
    ("clouds", "decoration", ("cloud", "clouds", "weather", "rain")),
    ("fauna", "decoration", ("animal", "animals", "fauna", "horse", "rider", "bird", "birds", "deer", "elephant", "camel")),
    ("sea-monster", "sea", ("monster", "kraken", "serpent", "whale", "leviathan", "seamonster", "creature")),
    ("ship", "sea", ("ship", "navy", "galley", "galleon", "frigate", "boat", "sail", "vessel", "junk", "fleet", "canoe")),
    ("anchorage", "sea", ("anchorage", "anchor", "harbor", "harbour", "mooring")),
    ("waves", "sea", ("wave", "waves", "nautical", "sounding", "shallow", "shallows")),
    ("reef", "sea", ("reef", "shoal", "sandbank", "whirlpool", "maelstrom")),
    ("castle", "fortifications", ("castle", "chateau", "palace", "citadel", "fortresse")),
    ("fort", "fortifications", ("fort", "fortress", "fortification", "redoubt", "bastion", "battery", "stronghold", "starfort")),
    ("tower", "fortifications", ("tower", "watchtower", "keep", "towerwatch", "towertall", "towerlow")),
    ("wall", "fortifications", ("wall", "rampart", "palisade", "gate", "earthwork", "fence")),
    ("monastery", "landmarks", ("monastery", "abbey", "priory", "convent", "mission", "missionary")),
    ("church", "landmarks", ("church", "cathedral", "chapel", "diocese", "archdiocese", "ecclesiastical", "religious", "basilica", "parish", "bishopric", "miracle")),
    ("temple", "landmarks", ("temple", "shrine", "pagoda", "mosque", "torii", "stupa")),
    ("monument", "landmarks", ("monument", "obelisk", "statue", "cross", "pillar", "column", "memorial", "pyramid")),
    ("standing-stones", "landmarks", ("standingstone", "standingstones", "megalith", "dolmen", "cairn", "henge", "menhir")),
    ("gallows", "landmarks", ("gallow", "gallows", "gibbet", "execution")),
    ("mill", "landmarks", ("mill", "windmill", "watermill", "waterwheel")),
    ("mine", "landmarks", ("mine", "quarry", "mining", "pit", "furnace", "forge", "saltwork", "industry", "iron", "tin", "copper", "silver", "gold", "lead", "sulfur", "glasswork", "kiln")),
    ("inn", "landmarks", ("inn", "tavern", "post", "posthouse", "toll", "stable", "customs", "mail", "horn")),
    ("bridge", "landmarks", ("bridge", "crossing", "ford", "ferry", "bridgerope")),
    ("well", "landmarks", ("well", "fountain", "spring", "cistern", "bath", "mineral")),
    ("lighthouse", "landmarks", ("lighthouse", "beacon", "lantern")),
    ("ruins", "landmarks", ("ruin", "ruins", "destroyed", "runis", "abandoned", "ruined", "archaeological")),
    ("cave", "landmarks", ("cave", "cavern", "grotto")),
    ("graveyard", "landmarks", ("grave", "graveyard", "cemetery", "tomb", "burial", "skull")),
    ("battlefield", "landmarks", ("battle", "battlefield", "war", "siege", "army", "troop", "cavalry", "infantry", "artillery", "cannon", "regiment", "skirmish")),
    ("camp", "landmarks", ("camp", "tent", "encampment", "campfire", "tipi", "yurt")),
    ("leper-colony", "landmarks", ("leper", "hospital", "asylum")),
    ("manor", "settlements", ("manor", "mansion", "schloss", "schlosser", "hall", "lodge", "bastide", "estate")),
    ("capital", "settlements", ("capital", "imperial", "metropolis", "majorcity")),
    ("city", "settlements", ("city", "walled", "starred", "walledcity", "fortified")),
    ("village", "settlements", ("village", "smalltown", "nativevillage", "smallsettlement", "row", "rows", "cluster", "clusters", "grouped", "pair", "pairs")),
    ("town", "settlements", ("town", "borough", "market", "largetown", "elevatedsettlement")),
    ("hamlet", "settlements", ("hamlet", "habitation", "house", "houses", "farm", "homestead", "cottage", "hut", "dwelling", "block", "barn", "building", "roof", "structure", "school")),
    ("port", "settlements", ("port",)),
    ("settlement", "settlements", ("settlement",)),
    ("lake", "terrain", ("lake", "lakes", "pond", "ponds", "lakeround")),
    ("volcano", "terrain", ("volcano", "volcanoe", "vulcano", "volcanic")),
    ("glacier", "terrain", ("glacier", "ice", "iceberg", "snow")),
    ("mesa", "terrain", ("mesa", "canyon", "butte", "plateau", "badland", "badlands")),
    ("mountains", "terrain", ("mountain", "mountains", "range", "peak", "alp", "alps", "rocksmountain")),
    ("hills", "terrain", ("hill", "hills", "mound", "ridge", "hillock", "knoll", "hachure", "landform", "landforms", "elevated")),
    ("cliffs", "terrain", ("cliff", "crag", "rock", "rocks", "boulder", "outcrop")),
    ("dunes", "terrain", ("dune", "dunes", "desert", "sand", "cactus")),
    ("swamp", "terrain", ("swamp", "marsh", "bog", "fen", "wetland", "reed", "reeds", "mire")),
    ("forest", "terrain", ("forest", "wood", "woods", "woodland", "grove", "jungle", "group", "orchard", "vineyard", "plantation", "park")),
    ("trees", "terrain", ("tree", "trees", "palm", "pine", "oak", "conifer", "leafy", "individual", "flora", "bush", "shrub", "scrub", "treepine", "treetall")),
    ("grass", "terrain", ("grass", "grassland", "field", "fields", "meadow", "crop", "farmland")),
)
_KW: List[Tuple[str, str, str]] = [(kw, sub, grp) for sub, grp, kws in RULES for kw in kws]
#: Kenney cartography: names that are path pieces / UI markers, not stamps.
KENNEY_SKIP = re.compile(r"^(path|arrow|texture)", re.I)
#: Kenney scribble dungeons: tile art (floors, walls, corners) - not stamps.
SCRIBBLE_TILE = re.compile(r"(floor|wall|corner|tile|edge|side|door|stairs?|water|lava|pit|bridge)", re.I)

_CAMEL = re.compile(r"(?<=[a-z])(?=[A-Z])")


def _singular(tok: str) -> str:
    if len(tok) > 4 and tok.endswith("ies"):
        return tok[:-3] + "y"
    if len(tok) > 4 and tok.endswith("es") and tok[-3] in "sxz":
        return tok[:-2]
    if len(tok) > 3 and tok.endswith("s") and not tok.endswith("ss"):
        return tok[:-1]
    return tok


def path_tokens(rel: str) -> List[List[str]]:
    """Tokens per path component (folders then file stem), deepest last. 'Settlements/Small Towns/
    Small Town 008.png' -> [['settlement'], ['small', 'town'], ['small', 'town']]."""
    import unicodedata

    rel = "".join(ch for ch in unicodedata.normalize("NFKD", rel) if not unicodedata.combining(ch))
    parts = rel.replace("\\", "/").split("/")
    parts[-1] = os.path.splitext(parts[-1])[0]
    out = []
    for p in parts:
        p = re.sub(r"\(\d+\)", " ", p)
        toks = [t.lower() for t in re.split(r"[^A-Za-z0-9]+", _CAMEL.sub(" ", p)) if t and not t.isdigit()]
        out.append(toks)
    return out


def classify(rel: str, theme: str = "") -> Tuple[str, str, List[str]]:
    """(sub, atlas group, extra sub tags) for a file path inside a set. Tries each keyword rule in
    order against every token of the path (raw and singular), so a precedence rule decides."""
    comps = path_tokens(rel)
    toks = {t for c in comps for t in c} | {_singular(t) for c in comps for t in c}
    joined = {"".join(c) for c in comps}  # 'Small Towns' -> 'smalltowns' -> 'smalltown'
    toks |= joined | {_singular(j) for j in joined}
    sub = grp = None
    for kw, s, g in _KW:
        if kw in toks:
            sub, grp = s, g
            break
    if sub is None:
        sub, grp = {"sea": ("ship", "sea"), "decoration": ("cartouche", "decoration"), "mountains": ("mountains", "terrain"),
                    "battlefield": ("battlefield", "landmarks"), "settlement": ("settlement", "settlements"),
                    "urban": ("hamlet", "settlements")}.get(theme, ("symbol", "other"))
    extra: List[str] = []
    if grp == "settlements":
        if "walled" in toks or "wall" in toks:
            extra.append("walled")
        if "port" in toks or "harbor" in toks or "harbour" in toks:
            extra.append("port")
    if "elevated" in toks:
        extra.append("elevated")
    return sub, grp, extra


def category_for(group: str, sub: str) -> str:
    """WD's three atlas stamp categories."""
    if group == "terrain" and sub in ("mountains", "hills", "volcano", "glacier", "mesa", "cliffs", "dunes"):
        return "mountains"
    if group == "terrain" and sub in ("forest", "trees", "grass", "swamp"):
        return "trees"
    return "symbols"


#: Long edge in map px at scale 1 per sub (WD inked: castles ~105, small mountains ~60, large ~150,
#: trees 20-40, hills ~35). default_scale = target / the processed image's long edge.
TARGET_PX = {
    "hamlet": 55, "village": 70, "town": 90, "city": 120, "capital": 150, "port": 90, "settlement": 90,
    "castle": 95, "fort": 90, "tower": 60, "wall": 90,
    "monastery": 75, "church": 65, "temple": 70, "monument": 50, "standing-stones": 50, "gallows": 45, "mill": 55,
    "mine": 50, "inn": 55, "bridge": 60, "well": 35, "lighthouse": 60, "ruins": 75, "cave": 55, "graveyard": 55,
    "battlefield": 90, "camp": 60, "leper-colony": 70,
    "mountains": 120, "hills": 55, "volcano": 110, "glacier": 110, "mesa": 110, "cliffs": 70, "dunes": 70,
    "swamp": 55, "forest": 120, "trees": 36, "grass": 25,
    "ship": 110, "sea-monster": 180, "anchorage": 40, "reef": 70,
    "compass": 320, "wind-head": 120, "cartouche": 480, "scale-bar": 300, "seal": 90, "figure": 160, "number": 40,
    "symbol": 80,
}
#: Ranges of mountains / forests drawn as one wide symbol want more room.
RANGE_WORDS = {"range", "chain", "ridge", "group", "forest", "wood", "woods"}


def default_scale(sub: str, rel: str, w: int, h: int) -> float:
    target = TARGET_PX.get(sub, 80)
    if sub in ("mountains", "hills", "forest", "trees") and RANGE_WORDS & {t for c in path_tokens(rel) for t in c}:
        target *= 1.8
    return round(max(0.02, min(2.0, target / max(w, h, 1))), 4)


def _slug(s: str) -> str:
    return re.sub(r"^-|-$", "", re.sub(r"[^a-z0-9]+", "-", _CAMEL.sub("-", s).lower()))


#: The atlas house style "Ink" (Plan/09 §3) = these + Wonderdraft's inked set. Targets count only these.
HOUSE_STYLES = ("kma-ink", "pd-engraving")


def style_for(entry: dict) -> str:
    """KMA's Japanese / Chinese sets (woodblock, brush) and the sketchy Lumbia set don't sit with
    European engraving, so they get their own style ids - consistency over quantity (Plan/09 §2)."""
    style = entry.get("style") or "ink"
    if style == "kma-ink" and entry.get("theme") == "east-asian":
        return "kma-ink-east"
    if style == "kma-ink" and entry.get("theme") == "sketch":
        return "kma-sketch"
    return style


def catalogue(manifest: dict, bank_root: str = BANK, *, sources: Optional[Iterable[str]] = None,
              exclude_sets: Iterable[str] = ()) -> List[dict]:
    """One dict per symbol file listed by the manifest and present on disk (no rendering, no DB)."""
    want = set(sources) if sources else None
    skip_sets = set(exclude_sets)
    rows: List[dict] = []
    for e in manifest.get("symbols", []):
        src, set_id = e["source"], e["set"]
        if (want and src not in want) or set_id in skip_sets or e.get("id") in skip_sets:
            continue
        base = os.path.join(bank_root, *e["folder"].split("/"))
        names_seen: Counter = Counter()
        for rel, sha in sorted((e.get("files") or {}).items()):
            stem = os.path.splitext(rel.rsplit("/", 1)[-1])[0]
            if src == "kenney" and set_id == "cartography-pack" and KENNEY_SKIP.search(stem):
                continue
            if src == "kenney" and set_id == "scribble-dungeons" and SCRIBBLE_TILE.search(stem):
                continue
            path = os.path.join(base, *rel.split("/"))
            if not os.path.isfile(path):
                continue
            sub, grp, extra = classify(rel, e.get("theme", ""))
            mode = "battlemap" if set_id == "scribble-dungeons" else "atlas"
            folder_slug = _slug("-".join(rel.split("/")[:-1]))[:40]
            name = _slug(stem) or "symbol"
            if folder_slug and not name.startswith(folder_slug.split("-")[-1]):
                name = f"{folder_slug.split('-')[-1]}-{name}"
            names_seen[name] += 1
            if names_seen[name] > 1:
                name = f"{name}-{names_seen[name]}"
            style = style_for(e)
            tags = list(dict.fromkeys([f"style:{style}", f"sub:{sub}", f"atlas:{grp}" if mode == "atlas" else "battlemap",
                                       *[f"sub:{x}" for x in extra], *(["use:city-plan"] if e.get("theme") == "urban" else []),
                                       "ink", src, sub]))
            rows.append({
                "key": f"{src}/{set_id}/{rel}",
                "path": path,
                "src_sha256": sha,
                "source": f"bank:{src}",
                "pack": src,
                "set_name": set_id,
                "category": category_for(grp, sub) if mode == "atlas" else "props",
                "name": name,
                "sub": sub,
                "group": grp if mode == "atlas" else "battlemap",
                "rel": rel,
                "tags": tags,
                "raw": {
                    "bank_key": f"{src}/{set_id}/{rel}",
                    "bank": src,
                    "set_title": e.get("name"),
                    "style": style,
                    "mode": mode,
                    "licence": e.get("licence"),
                    "licence_checked": e.get("licence_checked"),
                    "source_url": e.get("source_url"),
                    "page_url": e.get("page_url"),
                    "credit": "" if e.get("licence") in ("CC0-1.0", "PDM-1.0") else (e.get("attribution") or ""),
                    "src_sha256": sha,
                    "src_path": rel,
                    "render": INK["version"],
                    "draw_mode": DRAW["draw_mode"],
                },
            })
    return rows


# ------------------------------------------------------------------------------ ink processing


def ink_image(data: bytes):
    """Source image bytes -> (RGBA black ink image, anchor_x, anchor_y). See the module docstring."""
    from PIL import Image, ImageChops

    with Image.open(io.BytesIO(data)) as im:
        im.load()
        rgba = im.convert("RGBA")
    a = rgba.getchannel("A")
    rgb = rgba.convert("RGB")
    # Ink is black / dark grey / sepia. A saturated colour (KMA's blue "Name.abr" label tiles in
    # the Moronobu packs) is not a symbol.
    small = rgba.resize((max(1, rgba.width // 4), max(1, rgba.height // 4)))
    solid = [p for p in small.getdata() if p[3] > 128]
    if solid:
        mean = [sum(p[i] for p in solid) / len(solid) for i in range(3)]
        if max(mean) - min(mean) > 70:
            raise ValueError(f"coloured (mean {tuple(round(v) for v in mean)}), not ink - a label?")
    lum = rgb.convert("L")
    lo = INK["floor"]
    # ink = levels(255 - L): paper / scan noise below `lo` -> 0, full black stays 255.
    ink = lum.point(lambda v: 0 if 255 - v <= lo else min(255, round((255 - v - lo) * 255 / (255 - lo))))
    alpha = ImageChops.multiply(a, ink)
    m = INK["alpha_min"]
    alpha = alpha.point(lambda v: 0 if v < m else v)
    bbox = alpha.getbbox()
    if not bbox:
        raise ValueError("no ink")
    alpha = alpha.crop(bbox)
    w, h = alpha.size
    long_side = max(w, h)
    if long_side > INK["max_side"]:
        k = INK["max_side"] / long_side
        alpha = alpha.resize((max(1, round(w * k)), max(1, round(h * k))), Image.LANCZOS)
        w, h = alpha.size
    pad = max(INK["pad_min"], round(max(w, h) * INK["pad_frac"]))
    out_alpha = Image.new("L", (w + 2 * pad, h + 2 * pad), 0)
    out_alpha.paste(alpha, (pad, pad))
    out = Image.new("RGBA", out_alpha.size, (0, 0, 0, 0))
    out.putalpha(out_alpha)
    return out, 0.5, round((pad + h) / (h + 2 * pad), 4)


def ink_png(data: bytes) -> Tuple[bytes, int, int, float, float]:
    im, ax, ay = ink_image(data)
    buf = io.BytesIO()
    im.save(buf, format="PNG", optimize=True)
    return buf.getvalue(), im.width, im.height, ax, ay


def check_rows(rows: List[dict]) -> Tuple[List[dict], dict]:
    """Process every image as the seed would; keep the ones that work. Nothing is written."""
    started = time.time()
    good, failed, sizes, total = [], [], [], 0
    for r in rows:
        try:
            with open(r["path"], "rb") as fh:
                png, w, h, _ax, _ay = ink_png(fh.read())
        except Exception as exc:
            failed.append(f"{r['key']}: {exc}")
            continue
        total += len(png)
        sizes.append(max(w, h))
        good.append(r)
    sizes.sort()
    return good, {"ok": len(good), "failed": failed, "mb": total / 1e6, "seconds": time.time() - started,
                  "median_side": sizes[len(sizes) // 2] if sizes else 0, "max_side": sizes[-1] if sizes else 0}


# ------------------------------------------------------------------------------ contact sheet


def contact_sheet(rows: List[dict], out_path: str, *, per_set: int = 14, cell: int = 120, seed: int = 7) -> dict:
    """A PNG grid: one band per set, a sample of its symbols processed as the seed would store them,
    drawn in black ink on parchment (and one on dark ground per set, to catch halos). Returns stats."""
    from PIL import Image, ImageDraw

    by_set: Dict[str, List[dict]] = defaultdict(list)
    for r in rows:
        by_set[f"{r['pack']}/{r['set_name']}"].append(r)
    rng = random.Random(seed)
    sets = sorted(by_set)
    label_w = 190
    cols = per_set
    sheet = Image.new("RGB", (label_w + cols * cell, len(sets) * (cell + 6) + 6), (233, 222, 196))
    draw = ImageDraw.Draw(sheet)
    stats = {"sets": len(sets), "drawn": 0, "failed": []}
    for si, key in enumerate(sets):
        items = by_set[key]
        sample = items if len(items) <= cols else rng.sample(items, cols)
        y0 = 6 + si * (cell + 6)
        draw.text((6, y0 + 4), key, fill=(60, 40, 20))
        draw.text((6, y0 + 20), f"{len(items)} symbols", fill=(110, 90, 60))
        subs = Counter(r["sub"] for r in items).most_common(4)
        for k, (s, n) in enumerate(subs):
            draw.text((6, y0 + 38 + 14 * k), f"{s} {n}", fill=(110, 90, 60))
        for ci, r in enumerate(sample):
            x0 = label_w + ci * cell
            dark = ci == len(sample) - 1
            if dark:
                sheet.paste((52, 58, 66), (x0, y0, x0 + cell, y0 + cell))
            try:
                with open(r["path"], "rb") as fh:
                    im, ax, ay = ink_image(fh.read())
            except Exception as exc:
                stats["failed"].append(f"{r['key']}: {exc}")
                continue
            k = min((cell - 16) / im.width, (cell - 22) / im.height, 4.0)
            im = im.resize((max(1, round(im.width * k)), max(1, round(im.height * k))), Image.LANCZOS)
            if dark:  # recoloured as the app would: sample colour (here parchment) x the ink alpha
                tinted = Image.new("RGBA", im.size, (240, 228, 200, 0))
                tinted.putalpha(im.getchannel("A"))
                im = tinted
            px, py = x0 + (cell - im.width) // 2, y0 + 4 + (cell - 22 - im.height) // 2
            sheet.paste(im, (px, py), im)
            # anchor marker
            axp, ayp = px + round(ax * im.width), py + round(ay * im.height)
            draw.line((axp - 3, ayp, axp + 3, ayp), fill=(200, 30, 30))
            draw.text((x0 + 3, y0 + cell - 16), r["sub"][:16], fill=(150, 60, 40) if not dark else (230, 200, 160))
            stats["drawn"] += 1
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    sheet.save(out_path)
    return stats


# ------------------------------------------------------------------------------ report


def report(rows: List[dict]) -> dict:
    house = [r for r in rows if r["raw"]["style"] in HOUSE_STYLES]
    groups = Counter(r["group"] for r in house)
    subs: Dict[str, Counter] = defaultdict(Counter)
    for r in house:
        subs[r["group"]][r["sub"]] += 1
    other_groups: Dict[str, Counter] = defaultdict(Counter)
    for r in rows:
        if r["raw"]["style"] not in HOUSE_STYLES:
            other_groups[r["raw"]["style"]][r["group"]] += 1
    per_set = Counter(f"{r['pack']}/{r['set_name']}" for r in rows)
    per_style = Counter(r["raw"]["style"] for r in rows)
    per_cat = Counter(r["category"] for r in rows)
    return {"total": len(rows), "groups": dict(groups), "subs": {g: dict(c.most_common()) for g, c in subs.items()},
            "targets": {g: {"target": t, "have": groups.get(g, 0), "met": groups.get(g, 0) >= t} for g, t in TARGETS.items()},
            "sets": dict(sorted(per_set.items())), "styles": dict(per_style), "categories": dict(per_cat),
            "house_total": len(house), "other_styles": {k: dict(v) for k, v in other_groups.items()}}


def print_report(rep: dict) -> None:
    print(f"symbols: {rep['total']}  styles: {rep['styles']}  categories: {rep['categories']}")
    print(f"Plan/09 §4 atlas targets, house style Ink ({' + '.join(HOUSE_STYLES)}: {rep['house_total']} symbols; WD inked not counted):")
    for g, t in rep["targets"].items():
        top = ", ".join(f"{s} {n}" for s, n in list(rep["subs"].get(g, {}).items())[:14])
        print(f"  {g:15s} {t['have']:5d} / {t['target']:<4d} {'OK ' if t['met'] else 'GAP'}  {top}")
    for g in sorted(set(rep["groups"]) - set(TARGETS)):
        print(f"  {g:15s} {rep['groups'][g]:5d}        {', '.join(f'{s} {n}' for s, n in list(rep['subs'][g].items())[:10])}")
    for style, groups in rep["other_styles"].items():
        print(f"  [{style}] {sum(groups.values())}: " + ", ".join(f"{g} {n}" for g, n in sorted(groups.items(), key=lambda x: -x[1])))


# ------------------------------------------------------------------------------ DB

COLS = ("kind", "pack", "set_name", "category", "name", "tags", "asset_id", "width", "height", "anchor_x", "anchor_y",
        "paintable", "custom_colours", "raw_data")
CASTS = {"tags": "::text[]", "raw_data": "::jsonb", "anchor_x": "::real", "anchor_y": "::real", "asset_id": "::uuid",
         "width": "::int", "height": "::int", "custom_colours": "::int", "paintable": "::boolean"}


def default_assets_dir() -> str:
    env = os.environ.get("WW_ASSETS_DIR")
    if env:
        return os.path.normpath(os.path.join(REPO, "Server", env)) if not os.path.isabs(env) else env
    return os.path.join(ROOT, "assets")


def run(rows: List[dict], assets_dir: str, *, dry_run: bool, prune: bool = False, connect=None,
        preview_dir: Optional[str] = None, progress: bool = True) -> dict:
    """Seed (or, with dry_run, only compare against) the DB. dry_run opens a READ-ONLY session and
    writes nothing anywhere except preview_dir."""
    import psycopg2

    from seed_editor_assets import db_settings, table_ready

    summary = {"ok": True, "symbols": len(rows), "inserted": 0, "updated": 0, "unchanged": 0, "rendered": 0, "pruned": 0,
               "would_insert": 0, "would_update": 0, "problems": []}
    conn = (connect or (lambda: psycopg2.connect(**db_settings())))()
    try:
        if dry_run:
            conn.set_session(readonly=True)
        cur = conn.cursor()
        missing = table_ready(cur)
        if missing:
            summary.update(ok=False, problems=["not ready: " + ", ".join(missing)])
            return summary
        sources = sorted({r["source"] for r in rows})
        cur.execute("SELECT raw_data->>'bank_key', id, raw_data->>'src_sha256', (raw_data->>'render')::int, asset_id "
                    "FROM editor_assets WHERE source = ANY(%s) AND raw_data ? 'bank_key'", (sources,))
        existing = {k: (i, s, rv, a) for k, i, s, rv, a in cur.fetchall()}
        cache: dict = {}
        placeholders = ", ".join(f"%s{CASTS.get(c, '')}" for c in COLS)
        started = last = time.time()
        for n, r in enumerate(rows, 1):
            ex = existing.get(r["key"])
            fresh = ex and ex[1] == r["src_sha256"] and ex[2] == INK["version"]
            if dry_run:
                summary["unchanged" if fresh else ("would_update" if ex else "would_insert")] += 1
                if preview_dir and not fresh:
                    with open(r["path"], "rb") as fh:
                        png, *_ = ink_png(fh.read())
                    dst = os.path.join(preview_dir, *r["key"].split("/"))
                    os.makedirs(os.path.dirname(dst), exist_ok=True)
                    with open(os.path.splitext(dst)[0] + ".png", "wb") as fh:
                        fh.write(png)
                continue
            with open(r["path"], "rb") as fh:
                try:
                    png, w, h, ax, ay = ink_png(fh.read())
                except Exception as exc:  # one bad image must not stop the others
                    summary["problems"].append(f"{r['key']}: {exc}")
                    continue
            summary["rendered"] += 1
            sha = hashlib.sha256(png).hexdigest()
            asset_id = cache.get(sha)
            if asset_id is None:
                cur.execute("SELECT id FROM assets WHERE sha256 = %s", (sha,))
                hit = cur.fetchone()
                if hit:
                    asset_id = hit[0]
                else:
                    storage_path = f"{ICON_DIR}/{sha}.png"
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
                        (r["name"] + ".png", storage_path, w, h, len(png), sha, ASSET_SOURCE, r["key"], json.dumps({"bank_key": r["key"]})))
                    asset_id = cur.fetchone()[0]
                cache[sha] = asset_id
            raw = {**r["raw"], "anchor": "ink-bottom"}
            vals = ("stamp", r["pack"], r["set_name"], r["category"], r["name"], r["tags"], str(asset_id), w, h, ax, ay,
                    DRAW["paintable"], DRAW["custom_colours"], json.dumps(raw, sort_keys=True))
            if ex is None:
                cur.execute(f"INSERT INTO editor_assets (source, default_scale, {', '.join(COLS)}) VALUES (%s, %s, {placeholders})",
                            (r["source"], default_scale(r["sub"], r["rel"], w, h)) + vals)
                summary["inserted"] += 1
            else:
                cur.execute(f"UPDATE editor_assets SET ({', '.join(COLS)}) = ({placeholders}) "
                            f"WHERE id = %s AND ({', '.join(COLS)}) IS DISTINCT FROM ({placeholders})", vals + (ex[0],) + vals)
                summary["updated" if cur.rowcount else "unchanged"] += 1
            if progress and time.time() - last > 3:
                last = time.time()
                print(f"  {n}/{len(rows)} symbols ({summary['rendered']} rendered, {time.time() - started:.0f}s)", flush=True)
        if prune and not dry_run:
            keep = {r["key"] for r in rows}
            stale = [str(v[0]) for k, v in existing.items() if k not in keep]
            if stale:
                cur.execute("DELETE FROM editor_assets WHERE id = ANY(%s::uuid[])", (stale,))
                summary["pruned"] = cur.rowcount
        if dry_run:
            conn.rollback()
        else:
            conn.commit()
        return summary
    finally:
        conn.close()


def load_manifest(path: str = MANIFEST) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dry-run", action="store_true", help="read-only: compare with the DB, report, write nothing")
    ap.add_argument("--offline", action="store_true", help="with --dry-run: don't connect to the DB at all")
    ap.add_argument("--source", action="append", choices=("kma", "sanson-1688", "kenney", "wuggy"), help="only these sources")
    ap.add_argument("--exclude-set", action="append", default=[], help="leave a set out (its id, e.g. gomboust)")
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--contact-sheet", default=None, help="write a contact sheet PNG of a sample per set")
    ap.add_argument("--preview", default=None, help="with --dry-run: write the processed PNGs here")
    ap.add_argument("--check", action="store_true", help="run the ink processing on every image; failures are listed and left out")
    ap.add_argument("--prune", action="store_true", help="delete bank symbol rows whose file left the manifest")
    ap.add_argument("--assets-dir", default=None)
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    if not os.path.isfile(MANIFEST):
        print(f"{MANIFEST} not found - run fetch_asset_bank.py --only symbols first")
        return 2
    rows = catalogue(load_manifest(), BANK, sources=a.source, exclude_sets=a.exclude_set)
    if a.limit:
        rows = rows[:a.limit]
    out: dict = {}
    if a.check:
        rows, out["check"] = check_rows(rows)
    rep = report(rows)
    out["report"] = rep
    if a.contact_sheet:
        out["contact_sheet"] = contact_sheet(rows, a.contact_sheet)
    if a.offline:
        if not a.dry_run:
            print("--offline needs --dry-run")
            return 2
    else:
        out["db"] = run(rows, a.assets_dir or default_assets_dir(), dry_run=a.dry_run, prune=a.prune, preview_dir=a.preview)
    if a.json:
        print(json.dumps(out, default=str))
    else:
        print_report(rep)
        if "db" in out:
            d = out["db"]
            if a.dry_run:
                print(f"DB (read-only): {d['would_insert']} would be inserted, {d['would_update']} updated, {d['unchanged']} unchanged [dry run]")
            else:
                print(f"DB: {d['inserted']} inserted, {d['updated']} updated, {d['unchanged']} unchanged, {d['pruned']} pruned; {d['rendered']} rendered")
            for msg in d["problems"][:30]:
                print("  ! " + msg)
        if "check" in out:
            c = out["check"]
            print(f"check: {c['ok']} processed, {len(c['failed'])} refused, {c['mb']:.1f} MB of stamp PNGs, "
                  f"long edge median {c['median_side']} px (max {c['max_side']}), {c['seconds']:.0f}s")
            for f in c["failed"][:20]:
                print("  - " + f)
        if "contact_sheet" in out:
            cs = out["contact_sheet"]
            print(f"contact sheet: {a.contact_sheet} ({cs['sets']} sets, {cs['drawn']} drawn, {len(cs['failed'])} failed)")
            for f in cs["failed"][:10]:
                print("  ! " + f)
    return 0 if out.get("db", {"ok": True})["ok"] else 2


if __name__ == "__main__":
    sys.exit(main())
