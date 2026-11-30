"""Give pre-style editor_assets stamps their art style (Plan/09 §5.1, ART1).

Sets ``raw_data.style`` and the tag ``style:<id>`` on every stamp that has no style yet and whose
style can be named (``importer/asset_styles.py``):

* Wonderdraft built-in sets by set name (inked -> wd-inked, playful -> wd-playful, penciled /
  penned -> wd-penciled, brushed -> wd-brushed, colored / paintable -> wd-colour, paper ->
  wd-paper, toon -> wd-toon, hatch -> wd-hatch, ...),
* the community packs: Tang Dynasty -> tang, Arabia -> arabia, Gothic Horror -> gothic,
* ``bank:game-icons`` -> icon.

A row whose raw_data already names a style keeps it; only the missing ``style:`` tag is added.
Generated materials are not stamps and are left alone, as are the importers' own rows (art packs,
the symbol bank), which carry their style from the start.

Idempotent: a second run changes nothing. Touches only ``editor_assets.raw_data`` / ``tags`` of
stamp rows; deletes nothing. The seeders that rewrite these rows apply the same mapping, so a
re-seed keeps the style.

Connection: WW_DB_HOST / WW_DB_PORT / WW_DB_NAME / WW_DB_USER / WW_DB_PASSWORD, as the other
seed scripts; any that are unset are read from Server/.env.

    Database/Maintainance/.venv/Scripts/python.exe Database/Maintainance/scripts/backfill_asset_styles.py [--dry-run]
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)  # Database/Maintainance
sys.path.insert(0, ROOT)
sys.path.insert(0, HERE)

from importer import asset_styles  # noqa: E402


def plan(rows):
    """[(id, tags, raw)] for rows that need a change, plus Counters (styled, unmapped sets)."""
    changes = []
    styled: Counter = Counter()
    unmapped: Counter = Counter()
    for id_, source, pack, set_name, tags, raw in rows:
        raw = raw if isinstance(raw, dict) else (json.loads(raw) if raw else {})
        style = raw.get("style") or asset_styles.style_for(source, pack, set_name)
        if not style:
            unmapped[f"{source} / {pack} / {set_name}"] += 1
            continue
        new_tags, new_raw = asset_styles.with_style(tags, raw, style)
        styled[style] += 1
        if new_tags != list(tags or []) or new_raw != raw:
            changes.append((id_, new_tags, new_raw))
    return changes, styled, unmapped


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dry-run", action="store_true", help="report only, write nothing")
    a = ap.parse_args(argv)

    import psycopg2
    from seed_editor_assets import db_settings

    conn = psycopg2.connect(**db_settings())
    try:
        cur = conn.cursor()
        cur.execute("SELECT id, source, pack, set_name, tags, raw_data FROM editor_assets WHERE kind = 'stamp' "
                    "AND (source = 'wonderdraft' OR source LIKE 'wd-pack:%%' OR source = %s)",
                    (asset_styles.GAME_ICONS_SOURCE,))
        rows = cur.fetchall()
        changes, styled, unmapped = plan(rows)
        print(f"{len(rows)} candidate stamps; {len(changes)} to change" + (" (dry run)" if a.dry_run else ""))
        print("== styled (after this run)")
        for s, n in styled.most_common():
            print(f"  {n:6d}  {s}")
        print("== unmapped (left without a style)")
        for s, n in sorted(unmapped.items()):
            print(f"  {n:6d}  {s}")
        if not a.dry_run and changes:
            for id_, tags, raw in changes:
                cur.execute("UPDATE editor_assets SET tags = %s::text[], raw_data = %s::jsonb WHERE id = %s",
                            (tags, json.dumps(raw, sort_keys=True), id_))
            conn.commit()
            print(f"updated {len(changes)} rows")
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
