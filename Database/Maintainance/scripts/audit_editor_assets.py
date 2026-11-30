"""Gap audit for the placeable art (Plan/09-art-expansion.md, ART0). Read-only.

Counts `editor_assets` stamps per source, per category, per style, and per must-have concept for
each map mode, and compares the concept counts with the targets in Plan/09 §4. Re-run it after
each import to see what is still missing:

    Server/.venv/Scripts/python.exe Database/Maintainance/scripts/audit_editor_assets.py [--mode atlas|battlemap] [--style <id>]

`--style` counts only rows whose raw_data.style (or a `style:<id>` tag) matches, i.e. "is the house
style complete?". Without it every source counts, and game-icons are shown in their own column,
because a flat icon does not really fill a gap. DB credentials come from Server/.env.

Rows tagged with a hidden-by-default content tag (`content:gore`, Plan/09 §7) are left out of the
concept counts, as the browser leaves them out; `--include-hidden` counts them too.
"""
from __future__ import annotations

import argparse
import asyncio
import os
import re
from collections import Counter, defaultdict

import asyncpg

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))

# concept -> (keywords matched as word prefixes, target in the house style)
ATLAS = {
    "settlement: hamlet/village": (["village", "hamlet", "farm"], 24),
    "settlement: town": (["town"], 24),
    "settlement: city/capital": (["city", "capital", "metropolis"], 16),
    "port/harbour": (["port", "harbor", "harbour", "dock"], 8),
    "castle/keep/fort": (["castle", "keep", "fort", "citadel"], 20),
    "tower": (["tower", "watchtower"], 10),
    "temple/monastery/shrine": (["temple", "shrine", "church", "monastery", "cathedral", "abbey"], 6),
    "ruins": (["ruin"], 6),
    "lighthouse": (["lighthouse"], 3),
    "bridge": (["bridge"], 3),
    "mine/quarry": (["mine", "quarry"], 3),
    "mill/inn": (["mill", "windmill", "inn"], 3),
    "standing stones": (["menhir", "monolith", "standing", "cairn", "dolmen"], 3),
    "cave mouth": (["cave"], 3),
    "graveyard/tomb": (["grave", "tomb", "crypt", "barrow", "tumul"], 3),
    "battlefield/camp": (["battle", "camp", "tent"], 3),
    "mountains": (["mountain", "peak"], 60),
    "hills": (["hill"], 40),
    "forest trees": (["tree", "oak", "pine", "forest", "spruce", "conifer"], 60),
    "volcano": (["volcano"], 4),
    "canyon/mesa": (["canyon", "mesa", "butte"], 4),
    "glacier/ice": (["glacier", "ice"], 4),
    "swamp/marsh": (["swamp", "marsh", "bog"], 8),
    "jungle/palm": (["jungle", "palm"], 8),
    "desert/dunes": (["dune", "desert", "cactus"], 8),
    "ships": (["ship", "boat", "galley"], 8),
    "sea monsters": (["sea monster", "kraken", "serpent", "whale"], 6),
    "cartouche/rose": (["cartouche", "compass", "rose", "ribbon"], 10),
}
BATTLEMAP = {
    "table": (["table"], 20),
    "chair/stool/bench": (["chair", "stool", "bench"], 20),
    "bed": (["bed", "bunk"], 10),
    "shelf/bookcase": (["shelf", "shelv", "bookcase", "bookshelf"], 10),
    "barrel/crate/keg": (["barrel", "crate", "keg"], 20),
    "chest": (["chest"], 8),
    "sack/basket/urn": (["sack", "basket", "urn", "jar"], 10),
    "coffin/sarcophagus": (["coffin", "sarcophag"], 4),
    "door/gate": (["door", "gate", "portcullis"], 30),
    "stairs/ladder": (["stair", "ladder"], 8),
    "torch/sconce/candle/lantern": (["torch", "sconce", "candle", "lantern", "lamp"], 20),
    "brazier/campfire": (["brazier", "campfire", "fireplace", "hearth"], 10),
    "rubble/debris": (["rubble", "debris"], 20),
    "rock/boulder": (["rock", "boulder", "stalag"], 40),
    "bush/shrub": (["bush", "shrub", "fern"], 30),
    "tree canopy": (["tree", "canopy"], 40),
    "log/stump": (["log", "stump"], 10),
    "statue": (["statue"], 8),
    "altar": (["altar"], 4),
    "pillar/column": (["pillar", "column"], 10),
    "well/fountain": (["well", "fountain"], 4),
    "bones/skull": (["bone", "skull", "skeleton"], 10),
    "blood/stain": (["blood", "stain"], 6),
    "web": (["web", "cobweb"], 4),
    "rug/carpet": (["rug", "carpet"], 8),
    "cart/wagon": (["cart", "wagon"], 6),
    "market stall": (["stall", "market"], 6),
    "ship/dock": (["mast", "cannon", "anchor", "rowboat", "gangplank", "dock"], 20),
    "cauldron/alchemy": (["cauldron", "alchem", "workbench"], 6),
    "weapon rack": (["rack"], 4),
    "puddle/pond": (["puddle", "pond", "lily"], 8),
}


def _env() -> dict:
    out = {}
    with open(os.path.join(REPO, "Server", ".env"), encoding="utf-8") as fh:
        for line in fh:
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.strip().split("=", 1)
                out[k] = v.strip().strip('"')
    return out


def _style(row) -> str:
    raw = row["raw_data"] or {}
    if isinstance(raw, str):
        import json
        raw = json.loads(raw)
    s = raw.get("style") if isinstance(raw, dict) else None
    if s:
        return s
    for t in row["tags"] or []:
        if t.startswith("style:"):
            return t[6:]
    return "(none)"


#: Content tags the asset browser hides by default (Plan/09 §7).
HIDDEN_TAGS = ("content:gore",)


def _hidden(row) -> bool:
    return any(t in HIDDEN_TAGS for t in row["tags"] or [])


def _text(row) -> str:
    return " ".join([row["name"] or "", row["set_name"] or "", row["category"] or "", " ".join(row["tags"] or [])]).lower().replace("_", " ").replace("-", " ")


async def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--mode", choices=["atlas", "battlemap"], default=None)
    ap.add_argument("--style", default=None, help="count only this raw_data.style / style:<id>")
    ap.add_argument("--include-hidden", action="store_true", help="count content:gore rows in the concepts too")
    args = ap.parse_args()
    e = _env()
    conn = await asyncpg.connect(host=e.get("WW_DB_HOST", "localhost"), port=int(e.get("WW_DB_PORT", 5432)),
                                 user=e.get("WW_DB_USER", "postgres"), password=e.get("WW_DB_PASSWORD", ""),
                                 database=e.get("WW_DB_NAME", "WorldWatcher_DB"))
    try:
        rows = await conn.fetch("SELECT source, pack, set_name, category, name, tags, raw_data FROM editor_assets WHERE kind = 'stamp'")
    finally:
        await conn.close()

    print(f"{len(rows)} stamps\n")
    by_src = Counter(r["source"] for r in rows)
    by_style = Counter(_style(r) for r in rows)
    print("== per source");  [print(f"  {n:6d}  {s}") for s, n in by_src.most_common()]
    print("== per style");   [print(f"  {n:6d}  {s}") for s, n in by_style.most_common()]
    cats = defaultdict(Counter)
    for r in rows:
        cats[r["category"] or "(none)"][r["source"]] += 1
    print("== per category (sources)")
    for c in sorted(cats):
        print(f"  {sum(cats[c].values()):6d}  {c:14s} " + ", ".join(f"{s} {n}" for s, n in cats[c].most_common()))

    hidden = Counter(_style(r) for r in rows if _hidden(r))
    if hidden:
        print("== hidden by default (" + ", ".join(HIDDEN_TAGS) + "): " + ", ".join(f"{s} {n}" for s, n in hidden.most_common())
              + ("  [counted below: --include-hidden]" if args.include_hidden else "  [left out of the concepts below]"))
    texts = [(r, _text(r)) for r in rows if (not args.style or _style(r) == args.style)
             and (args.include_hidden or not _hidden(r))]
    if args.style:
        cat_counts = Counter(r["category"] or "(none)" for r, _t in texts)
        print(f"== style {args.style}: {len(texts)} stamps by category: "
              + ", ".join(f"{c} {n}" for c, n in cat_counts.most_common()))
    for title, table in (("ATLAS", ATLAS), ("BATTLEMAP", BATTLEMAP)):
        if args.mode and args.mode.upper() != title:
            continue
        print(f"\n== {title} concepts" + (f" (style {args.style})" if args.style else "") + "\n  concept                         art  icons  target")
        short = 0
        for concept, (keys, target) in table.items():
            pats = [re.compile(r"\b" + re.escape(k)) for k in keys]
            art = icons = 0
            for r, t in texts:
                if any(p.search(t) for p in pats):
                    if r["source"].startswith("bank:game-icons"):
                        icons += 1
                    else:
                        art += 1
            mark = "ok" if art >= target else "GAP"
            short += art < target
            print(f"  {concept:30s} {art:5d}  {icons:5d}  {target:5d}  {mark}")
        print(f"  -> {short} of {len(table)} concepts below target")


if __name__ == "__main__":
    asyncio.run(main())
