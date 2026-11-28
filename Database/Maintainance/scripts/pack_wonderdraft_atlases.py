"""Pack the extracted Wonderdraft stamps into per-set sprite atlases (Phase 0A, step 9).

Reads the output of extract_wonderdraft.py (steps 1-8) and writes, git-ignored:

    Database/Maintainance/assets/editor/atlases/<pack>/<set>.png [+ <set>-1.png ...]
    Database/Maintainance/assets/editor/atlases/<pack>/<set>.json   frames + set metadata
    Database/Maintainance/assets/editor/atlases/index.json          seed_editor_assets.py's input
    Database/Maintainance/assets/editor/atlases/report.md

Rebuilt from scratch each run. Exits non-zero if any frame fails the pixel round trip or any
image is unaccounted for. See importer/wonderdraft/atlas_build.py for the rules (anchors,
duplicates, what is packed / single / excluded).

    Database/Maintainance/.venv/Scripts/python.exe Database/Maintainance/scripts/pack_wonderdraft_atlases.py
"""
from __future__ import annotations

import argparse
import os
import sys

sys.path.insert(0, os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")))

from importer.wonderdraft import atlas_build  # noqa: E402


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--wd", default=atlas_build.WD_DIR, help="extract_wonderdraft.py output dir")
    ap.add_argument("--out", default=atlas_build.ATLAS_DIR)
    a = ap.parse_args(argv)
    index = atlas_build.run(a.wd, a.out)
    t = index["totals"]
    print(f"stamps {t['stamps']} -> {t['frames']} frames / {t['packed_rects']} rects in {t['sets']} sets, "
          f"{t['pages']} pages, fill {t['fill_overall']:.1%} | singles {t['singles']} | excluded {t['excluded']} "
          f"| {t['seconds']} s")
    for p in index["problems"]:
        print("PROBLEM:", p)
    print("report:", os.path.join(a.out, "report.md"))
    return 0 if not index["problems"] else 1


if __name__ == "__main__":
    sys.exit(main())
