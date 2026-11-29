"""Build the map editor's label font atlases (Phase 6, ED6): one MTSDF atlas per Wonderdraft font.

Input  (extracted by extract_wonderdraft.py, git-ignored):
    Database/Maintainance/assets/editor/wonderdraft/raw/fonts/*.ttf      the 15 label fonts
    Database/Maintainance/assets/editor/wonderdraft/raw/data/default_font.ttf
                                                                         the fallback ("default")
    Database/Maintainance/assets/editor/bank/fonts/<id>/<id>-regular.ttf  the asset bank's ~40 OFL fonts
                                                                         (fetch_asset_bank.py; listed by
                                                                         asset_bank/manifest.json)
Output (git-ignored, served by Server/app/api/routers/editor_fonts.py):
    Database/Maintainance/assets/editor/fonts/<fontId>.json   msdf-atlas-gen's JSON + a "worldwatcher" block
    Database/Maintainance/assets/editor/fonts/<fontId>.png    the MTSDF atlas (RGB = MSDF, A = true SDF)
    Database/Maintainance/assets/editor/fonts/index.json      the list: id, family, group ('wonderdraft' |
                                                              'bank'), styleClass, source (for previews)

The generator is Chlumsky's msdf-atlas-gen (a real MSDF generator, MSDFgen + Skia), a pinned
release downloaded once into assets/editor/_tools/ and checked against its SHA-256. Charset:
Basic Latin, Latin-1 Supplement, Latin Extended-A and common typographic punctuation; kerning on.
A glyph a font lacks is simply absent from its atlas - the client draws it from "default".

Idempotent: a font is rebuilt only when its source file, the charset, the parameters or the
generator changed (recorded in each JSON's "worldwatcher" block); --force rebuilds everything.
fontId matches Client/src/editor/core/labels/fonts.ts `fontId()` ('IM Fell DW Pica' -> 'im-fell-dw-pica').

    Database/Maintainance/.venv/Scripts/python.exe -I Database/Maintainance/scripts/build_label_fonts.py [--force] [--only wonderdraft|bank]
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import urllib.request
import zipfile

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
ASSETS = os.path.join(ROOT, "assets", "editor")
FONT_DIR = os.path.join(ASSETS, "wonderdraft", "raw", "fonts")
DEFAULT_FONT = os.path.join(ASSETS, "wonderdraft", "raw", "data", "default_font.ttf")
OUT_DIR = os.path.join(ASSETS, "fonts")
TOOLS_DIR = os.path.join(ASSETS, "_tools")

GENERATOR = {
    "name": "msdf-atlas-gen",
    "version": "1.4.0",
    "msdfgen": "1.13.0",
    "url": "https://github.com/Chlumsky/msdf-atlas-gen/releases/download/v1.4/msdf-atlas-gen-1.4-win64.zip",
    "sha256": "55ab2bef57b9c7bf305b610989fa8eeda812d85bc93e632b8c39ce05b6e64e9d",
}

# Basic Latin, Latin-1 Supplement, Latin Extended-A, then dashes, quotes, daggers, bullet,
# ellipsis, per mille, guillemets, euro, trade mark, prime / double prime.
CHARSET = (
    "[0x20, 0x7e], [0xa0, 0x17f], 0x2013, 0x2014, 0x2018, 0x2019, 0x201a, 0x201c, 0x201d, 0x201e, "
    "0x2020, 0x2021, 0x2022, 0x2026, 0x2030, 0x2032, 0x2033, 0x2039, 0x203a, 0x20ac, 0x2122"
)

# Atlas parameters. 48 px per em keeps corners sharp at 800 % zoom (MSDF); a 16 px range gives
# +-8 atlas px = +-0.167 em of distance for outlines, glow and soft shadows in the shader.
PARAMS = ["-type", "mtsdf", "-format", "png", "-size", "48", "-pxrange", "16", "-yorigin", "top", "-potr", "-seed", "1"]


def font_id(family: str) -> str:
    return re.sub(r"^-|-$", "", re.sub(r"[^a-z0-9]+", "-", family.lower()))


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def ensure_generator() -> str:
    exe = os.path.join(TOOLS_DIR, f"msdf-atlas-gen-{GENERATOR['version']}", "msdf-atlas-gen.exe")
    if os.path.isfile(exe):
        return exe
    if sys.platform != "win32":
        sys.exit("msdf-atlas-gen: only the Windows release is pinned here; put a build at " + exe)
    print("downloading", GENERATOR["url"])
    data = urllib.request.urlopen(GENERATOR["url"], timeout=120).read()
    got = hashlib.sha256(data).hexdigest()
    if got != GENERATOR["sha256"]:
        sys.exit(f"msdf-atlas-gen download hash mismatch: {got}")
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        member = next(n for n in z.namelist() if n.endswith("msdf-atlas-gen.exe"))
        os.makedirs(os.path.dirname(exe), exist_ok=True)
        with open(exe, "wb") as f:
            f.write(z.read(member))
    return exe


def sources() -> list[tuple[str, str, str]]:
    """(fontId, family, path) for every Wonderdraft font to build (+ the default)."""
    out = []
    if os.path.isdir(FONT_DIR):
        for f in sorted(os.listdir(FONT_DIR)):
            if f.lower().endswith((".ttf", ".otf")):
                family = os.path.splitext(f)[0]
                out.append((font_id(family), family, os.path.join(FONT_DIR, f)))
    if os.path.isfile(DEFAULT_FONT):
        out.append(("default", "default", DEFAULT_FONT))
    return out


#: Style class of each Wonderdraft font (the bank's carry their own, from its manifest). Mirrors
#: Client/src/editor/core/labels/bankFonts.ts WD_FONT_STYLES; the WD importer substitutes by class.
WD_STYLE_CLASSES = {
    "im-fell-dw-pica": "serif", "im-fell-english-italic": "serif", "aladin": "display", "barlow-condensed": "sans",
    "bilbo": "handwritten", "cinzel-decorative": "display", "east-sea-dokdo": "handwritten",
    "fredericka-the-great": "display", "gentium-book-basic": "serif", "katibeh": "display", "lancelot": "display",
    "marko-one": "serif", "merriweather": "serif", "metamorphous": "display", "uncial-antiqua": "display",
}
BANK_MANIFEST = os.path.join(ROOT, "asset_bank", "manifest.json")
BANK_DIR = os.path.join(ASSETS, "bank")


def bank_sources() -> list[tuple[str, str, str, str]]:
    """(fontId, family, path, styleClass) for every asset-bank font on disk
    (scripts/fetch_asset_bank.py; its manifest is committed, the files are not)."""
    try:
        with open(BANK_MANIFEST, encoding="utf-8") as f:
            fonts = json.load(f).get("fonts", [])
    except (OSError, ValueError):
        return []
    out = []
    for e in fonts:
        path = os.path.join(BANK_DIR, *str(e.get("file", "")).split("/"))
        if e.get("id") and os.path.isfile(path):
            out.append((e["id"], e["name"], path, e.get("styleClass", "serif")))
    return out


def gpos_kerning(src: str, codes: list[int]) -> dict[tuple[int, int], float]:
    """Pair kerning from the font's GPOS 'kern' feature (PairPos formats 1 and 2, incl. Extension
    lookups), in em, for the pairs among `codes`. msdf-atlas-gen only reads the legacy 'kern'
    table, which most of these fonts don't have - without this they would lay out unkerned.
    Lookups add; inside one lookup the first subtable that matches a pair wins (OpenType rule)."""
    from fontTools.ttLib import TTFont  # Database/Maintainance/requirements.txt

    font = TTFont(src, lazy=True)
    if "GPOS" not in font:
        return {}
    gpos = font["GPOS"].table
    if not gpos.FeatureList or not gpos.LookupList:
        return {}
    upem = font["head"].unitsPerEm
    cmap = font.getBestCmap() or {}
    names = {c: cmap[c] for c in codes if c in cmap}
    lookups = sorted({i for fr in gpos.FeatureList.FeatureRecord if fr.FeatureTag == "kern" for i in fr.Feature.LookupListIndex})
    out: dict[tuple[int, int], float] = {}
    for li in lookups:
        lookup = gpos.LookupList.Lookup[li]
        subs = []
        for st in lookup.SubTable:
            if lookup.LookupType == 9:
                if st.ExtensionLookupType != 2:
                    continue
                st = st.ExtSubTable
            elif lookup.LookupType != 2:
                continue
            subs.append(st)
        found: dict[tuple[int, int], float] = {}
        for a, ga in names.items():
            for st in subs:
                cov = st.Coverage.glyphs
                if ga not in cov:
                    continue
                if st.Format == 1:
                    ps = st.PairSet[cov.index(ga)]
                    for rec in ps.PairValueRecord:
                        v = getattr(rec.Value1, "XAdvance", 0) if rec.Value1 else 0
                        for b, gb in names.items():
                            if gb == rec.SecondGlyph and (a, b) not in found:
                                found[(a, b)] = v
                elif st.Format == 2:
                    c1 = st.ClassDef1.classDefs.get(ga, 0)
                    row = st.Class1Record[c1].Class2Record
                    for b, gb in names.items():
                        if (a, b) in found:
                            continue
                        c2 = st.ClassDef2.classDefs.get(gb, 0)
                        v1 = row[c2].Value1
                        found[(a, b)] = getattr(v1, "XAdvance", 0) if v1 else 0
        for k, v in found.items():
            if v:
                out[k] = out.get(k, 0.0) + v / upem
    return {k: v for k, v in out.items() if abs(v) > 1e-6}


def build_one(exe: str, fid: str, family: str, src: str, stamp: dict, force: bool) -> str:
    json_path = os.path.join(OUT_DIR, f"{fid}.json")
    png_path = os.path.join(OUT_DIR, f"{fid}.png")
    if not force and os.path.isfile(json_path) and os.path.isfile(png_path):
        try:
            with open(json_path, encoding="utf-8") as f:
                old = json.load(f).get("worldwatcher", {})
            if old.get("stamp") == stamp:
                return "up to date"
        except (OSError, ValueError):
            pass
    charset_path = os.path.join(TOOLS_DIR, "label_font_charset.txt")
    with open(charset_path, "w", encoding="ascii") as f:
        f.write(CHARSET)
    tmp_json = json_path + ".tmp"
    cmd = [exe, "-font", src, "-charset", charset_path, *PARAMS, "-imageout", png_path, "-json", tmp_json, "-threads", "0"]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0 or not os.path.isfile(tmp_json):
        raise RuntimeError(f"{family}: msdf-atlas-gen failed ({r.returncode}): {r.stderr or r.stdout}")
    with open(tmp_json, encoding="utf-8") as f:
        data = json.load(f)
    os.remove(tmp_json)
    missing = re.search(r"Missing \d+ codepoints?: ([^\r\n]*)", r.stdout + r.stderr)
    # GPOS pair kerning (msdf-atlas-gen's own output covers the legacy 'kern' table only).
    gpos = gpos_kerning(src, [g["unicode"] for g in data["glyphs"]])
    kern_source = "kern table" if data.get("kerning") else "none"
    if gpos:
        legacy = {(k["unicode1"], k["unicode2"]): k["advance"] for k in data.get("kerning", [])}
        legacy.update(gpos)
        data["kerning"] = [{"unicode1": a, "unicode2": b, "advance": round(v, 6)} for (a, b), v in sorted(legacy.items())]
        kern_source = "GPOS" if kern_source == "none" else "kern table + GPOS"
    data["worldwatcher"] = {
        "fontId": fid,
        "family": family,
        "source": os.path.relpath(src, ASSETS).replace("\\", "/"),
        "generator": {k: GENERATOR[k] for k in ("name", "version", "msdfgen")},
        "args": PARAMS,
        "charset": CHARSET,
        "kerning": kern_source,
        "missing": [s.strip() for s in missing.group(1).split(",")] if missing else [],
        "stamp": stamp,
    }
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(data, f, separators=(",", ":"))
    return f"built {data['atlas']['width']}x{data['atlas']['height']}, {len(data['glyphs'])} glyphs, {len(data.get('kerning', []))} kern pairs"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--force", action="store_true", help="rebuild every atlas")
    ap.add_argument("--only", choices=("wonderdraft", "bank"), help="build only one group (the index still lists both)")
    a = ap.parse_args(argv)
    # (fontId, family, path, group, styleClass): Wonderdraft's 15 + default, then the asset bank.
    fonts = [(fid, fam, src, "wonderdraft", WD_STYLE_CLASSES.get(fid)) for fid, fam, src in sources()]
    seen = {f[0] for f in fonts}
    fonts += [(fid, fam, src, "bank", cls) for fid, fam, src, cls in bank_sources() if fid not in seen]
    if not fonts:
        print("no fonts found under", FONT_DIR, "- run extract_wonderdraft.py (and fetch_asset_bank.py) first")
        return 1
    exe = ensure_generator()
    os.makedirs(OUT_DIR, exist_ok=True)
    index = []
    for i, (fid, family, src, group, style_class) in enumerate(fonts, 1):
        if not a.only or a.only == group:
            stamp = {"source_sha256": sha256_file(src), "generator": GENERATOR["version"], "args": PARAMS, "charset": CHARSET, "kerning": "gpos-1"}
            status = build_one(exe, fid, family, src, stamp, a.force)
            print(f"[{i:2d}/{len(fonts)}] {group:11s} {fid:24s} {status}", flush=True)
        entry = {"id": fid, "family": family, "group": group, "source": os.path.relpath(src, ASSETS).replace("\\", "/")}
        if style_class:
            entry["styleClass"] = style_class
        index.append(entry)
    with open(os.path.join(OUT_DIR, "index.json"), "w", encoding="utf-8") as f:
        json.dump({"generator": GENERATOR["name"] + " " + GENERATOR["version"], "fonts": index}, f, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
