"""Extract, decode, validate, classify and report every entry of Wonderdraft.pck (Phase 0A).

Steps 1-8 of Plan/05 §4.1. Atlas packing (9) and seeding (10) wait for the user's sign-off.
Re-runnable: raw/ is only rewritten when wrong; png/, quarantine/, contact_sheets/ are rebuilt.

    Database/Maintainance/.venv/Scripts/python.exe Database/Maintainance/scripts/extract_wonderdraft.py
        [--pck "C:\Program Files\Wonderdraft\Wonderdraft.pck"] [--out <dir>] [--no-thumbs]

Output (git-ignored): Database/Maintainance/assets/editor/wonderdraft/
    raw/ png/ quarantine/ contact_sheets/index.html report.md report.json manifest.json extract.log
"""
from __future__ import annotations

import argparse
import os
import sys

sys.path.insert(0, os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")))

from importer.wonderdraft import pipeline  # noqa: E402


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pck", default=pipeline.DEFAULT_PCK)
    ap.add_argument("--out", default=pipeline.DEFAULT_OUT)
    ap.add_argument("--no-thumbs", action="store_true", help="skip the contact sheets")
    a = ap.parse_args(argv)
    rep = pipeline.run(a.pck, a.out, thumbs=not a.no_thumbs)
    t = rep["totals"]
    print(f"indexed {t['indexed']} | md5 ok {t['md5_ok']} | decoded {t['decoded']} | "
          f"quarantined {t['quarantined']} | non-image {t['non_image']} | "
          f"sum {t['sum_decoded_quarantined_non_image']} ({'OK' if t['sums_to_indexed'] else 'MISMATCH'})")
    print("report:", os.path.join(a.out, "report.md"))
    print("contact sheets:", os.path.join(a.out, "contact_sheets", "index.html"))
    return 0 if t["sums_to_indexed"] and t["unexplained_image_entries"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
