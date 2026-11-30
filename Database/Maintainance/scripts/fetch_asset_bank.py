"""Fetch the editor's free "asset bank" (Phase 8, the user's call 2026-11-29): a pre-chosen set of
openly licensed fonts, icons and textures, downloaded once, so the label tool, the asset browser and
the texture brush have more to offer and the Wonderdraft importer's auto-substitution has something
close to substitute with. Nobody has to choose anything: the lists below ARE the bank.

    fonts     ~40 Google Fonts suited to fantasy maps (google/fonts on GitHub, SIL OFL / Apache),
              classified serif | sans | script | blackletter | display | handwritten. Fonts already
              among Wonderdraft's 15 are skipped. Variable fonts are pinned to their regular
              instance (wght 400) with fontTools, because msdf-atlas-gen reads the default master.
    icons     every game-icons.net SVG (game-icons/icons on GitHub, CC BY 3.0; two authors CC0),
              with per-author attribution.
    textures  ~20 CC0 top-down textures from Poly Haven (2K diffuse) and ambientCG (2K colour map),
              albedo only, all tileable at the source.
    symbols   (Plan/09 ART3/ART4) the atlas "Ink" stamps: K. M. Alexander's #NoBadMaps sets (CC0,
              PNG packs, else the .abr via importer/abr.py), the Sanson 1688 extraction (public
              domain, itch.io), Kenney's cartography + scribble packs (CC0). Seeded by
              seed_symbol_bank.py. Paid sets (Wuggy) and sites that refuse scripts come only from
              files dropped into bank/symbols/_drop/.

Output (git-ignored):   Database/Maintainance/assets/editor/bank/{fonts,icons,textures,symbols}/...
Committed:              Database/Maintainance/asset_bank/manifest.json  (name, kind, source URL,
                        licence, attribution, sha256 of every file) and CREDITS.md.

Every source's licence is checked WHILE fetching - the OFL / LICENSE file shipped with each font and
its METADATA.pb licence field, game-icons' license.txt, the CC0 statement on the Poly Haven and
ambientCG licence pages - and anything without a clear free licence is skipped and recorded in the
manifest's "skipped" list.

Idempotent and resumable: a file already on disk with the recorded sha256 is not fetched again;
a run interrupted part-way picks up where it stopped. Downloads are untrusted data: they are only
ever read as bytes / fonts / images, never executed. Run with -I:

    Database/Maintainance/.venv/Scripts/python.exe -I Database/Maintainance/scripts/fetch_asset_bank.py
        [--only fonts|icons|textures|symbols] [--symbols-source kma|sanson-1688|kenney|wuggy]
        [--dry-run] [--self-test] [--force]

Requests carry a generic User-Agent and nothing about the user. GitHub content comes from
raw.githubusercontent.com / codeload (not the rate-limited REST API); listings are cached under
bank/_cache.
"""
from __future__ import annotations

import argparse
import datetime as _dt
import hashlib
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from typing import Dict, List, Optional, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)  # Database/Maintainance
REPO = os.path.dirname(os.path.dirname(ROOT))
ASSETS = os.path.join(ROOT, "assets", "editor")
BANK = os.path.join(ASSETS, "bank")
CACHE = os.path.join(BANK, "_cache")
MANIFEST_DIR = os.path.join(ROOT, "asset_bank")
MANIFEST = os.path.join(MANIFEST_DIR, "manifest.json")
CREDITS = os.path.join(MANIFEST_DIR, "CREDITS.md")
CLIENT_FONTS_TS = os.path.join(REPO, "Client", "src", "editor", "core", "labels", "bankFonts.ts")
CLIENT_MATERIALS_TS = os.path.join(REPO, "Client", "src", "editor", "core", "paint", "bankMaterials.ts")

USER_AGENT = "asset-bank-fetch/1.0 (python-urllib)"
STYLE_CLASSES = ("serif", "sans", "script", "blackletter", "display", "handwritten")
FREE_LICENCES = ("OFL-1.1", "Apache-2.0", "CC-BY-3.0", "CC0-1.0", "CC-BY-4.0", "PDM-1.0")

# ------------------------------------------------------------------------------ the bank

#: Wonderdraft's own 15 label fonts (Client/src/editor/core/labels/fonts.ts FONT_FAMILIES): never
#: duplicated in the bank.
WD_FONTS = (
    "IM Fell DW Pica", "IM Fell English Italic", "Aladin", "Barlow Condensed", "Bilbo", "Cinzel Decorative",
    "East Sea Dokdo", "Fredericka the Great", "Gentium Book Basic", "Katibeh", "Lancelot", "Marko One",
    "Merriweather", "Metamorphous", "Uncial Antiqua",
)

#: (family, style class). Order = the picker's order inside "More fonts".
FONTS: Tuple[Tuple[str, str], ...] = (
    # serif - book and engraved faces for countries, regions and body text
    ("Cinzel", "serif"),
    ("Cormorant Garamond", "serif"),
    ("EB Garamond", "serif"),
    ("Crimson Pro", "serif"),
    ("Libre Baskerville", "serif"),
    ("Spectral", "serif"),
    ("Alegreya", "serif"),
    ("Vollkorn", "serif"),
    ("Marcellus", "serif"),
    ("Cardo", "serif"),
    ("Sorts Mill Goudy", "serif"),
    ("IM Fell English SC", "serif"),
    ("IM Fell Great Primer", "serif"),
    # display / fantasy
    ("MedievalSharp", "display"),
    ("Almendra", "display"),
    ("Almendra Display", "display"),
    ("Eagle Lake", "display"),
    ("Fondamento", "display"),
    ("Macondo", "display"),
    ("Berkshire Swash", "display"),
    ("Germania One", "display"),
    ("Rye", "display"),
    # blackletter
    ("UnifrakturMaguntia", "blackletter"),
    ("UnifrakturCook", "blackletter"),
    ("New Rocker", "blackletter"),
    ("Grenze Gotisch", "blackletter"),
    ("Pirata One", "blackletter"),
    # script
    ("Tangerine", "script"),
    ("Great Vibes", "script"),
    ("Dancing Script", "script"),
    ("Parisienne", "script"),
    ("Mr De Haviland", "script"),
    ("Pinyon Script", "script"),
    # handwritten
    ("Kaushan Script", "handwritten"),
    ("Caveat", "handwritten"),
    ("Homemade Apple", "handwritten"),
    ("Amatic SC", "handwritten"),
    # sans
    ("Josefin Sans", "sans"),
    ("Raleway", "sans"),
    ("Lato", "sans"),
    ("Philosopher", "sans"),
)

#: (bank name, source, source asset id, display name, picker group). The bank name is the material
#: id after "bank:" and the file name under bank/textures/.
TEXTURES: Tuple[Tuple[str, str, str, str, str], ...] = (
    ("lush-grass", "polyhaven", "leafy_grass", "Meadow", "Ground"),
    ("grassy-rock", "polyhaven", "aerial_grass_rock", "Grassy rock", "Ground"),
    ("sparse-grass", "polyhaven", "sparse_grass", "Sparse grass", "Ground"),
    ("forest-ground", "polyhaven", "forrest_ground_01", "Forest ground", "Ground"),
    ("leaf-litter", "polyhaven", "forest_leaves_02", "Leaf litter", "Ground"),
    ("aerial-dirt", "polyhaven", "dirt_aerial_02", "Packed dirt", "Ground"),
    ("beach", "polyhaven", "aerial_beach_01", "Wet sand", "Ground"),
    ("desert-sand", "polyhaven", "aerial_sand", "Rippled sand", "Ground"),
    ("aerial-rocks", "polyhaven", "aerial_rocks_02", "Mossy rocks", "Stone"),
    ("rocky-ground", "polyhaven", "rock_ground", "Rocky ground", "Stone"),
    ("cobbles", "polyhaven", "cobblestone_floor_04", "Cobbles", "Stone"),
    ("flagstones", "polyhaven", "monastery_stone_floor", "Flagstones", "Stone"),
    ("snow-drifts", "polyhaven", "snow_02", "Snow drifts", "Cold"),
    ("snowfield", "polyhaven", "snow_field_aerial", "Snowfield", "Cold"),
    ("muddy-leaves", "polyhaven", "brown_mud_leaves_01", "Muddy leaves", "Wet"),
    ("cracked-earth", "polyhaven", "mud_cracked_dry_03", "Cracked earth", "Hot"),
    ("worn-planks", "polyhaven", "wood_floor_worn", "Worn planks", "Floors"),
    ("old-planks", "polyhaven", "old_planks_02", "Old planks", "Floors"),
    ("aged-paper", "ambientcg", "Paper006", "Aged paper", "Parchment"),
    ("creased-paper", "ambientcg", "Paper003", "Creased paper", "Parchment"),
    ("lake-ice", "ambientcg", "Ice002", "Lake ice", "Cold"),
    ("lava-flow", "ambientcg", "Lava004", "Lava flow", "Hot"),
)
#: Asked for but not in the bank, and why (recorded in the manifest's "skipped").
TEXTURES_NOT_AVAILABLE = (
    ("water / ocean surface", "texture", "neither Poly Haven nor ambientCG has a CC0 top-down water surface (ambientCG's "
     "'water' hits are stains / surface imperfections); the themes' own water textures and the generated 'Ice' cover it"),
)

POLYHAVEN_LICENCE_URL = "https://polyhaven.com/license"
AMBIENTCG_LICENCE_URL = "https://docs.ambientcg.com/license/"
GAME_ICONS_ZIP = "https://codeload.github.com/game-icons/icons/zip/refs/heads/master"
GOOGLE_FONTS_RAW = "https://raw.githubusercontent.com/google/fonts/main"

# ------------------------------------------------------------------------------ helpers


def font_id(family: str) -> str:
    """Same rule as build_label_fonts.py / fonts.ts `fontId`."""
    return re.sub(r"^-|-$", "", re.sub(r"[^a-z0-9]+", "-", family.lower()))


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def rel(path: str) -> str:
    """Path relative to the bank root, forward slashes (what the manifest records)."""
    return os.path.relpath(path, BANK).replace("\\", "/")


def log(msg: str) -> None:
    print(msg, flush=True)


def http_get(url: str, *, retries: int = 3, timeout: int = 120) -> bytes:
    last: Optional[Exception] = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError as exc:
            if exc.code in (403, 404, 410):
                raise
            last = exc
        except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
            last = exc
        time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"GET {url} failed: {last}")


def http_download(url: str, dest: str, *, chunk: int = 1 << 20) -> None:
    """Stream to dest.part, then rename: an interrupted download never looks complete."""
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    tmp = dest + ".part"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=300) as r, open(tmp, "wb") as f:
        total = int(r.headers.get("Content-Length") or 0)
        got = 0
        last_print = time.time()
        while True:
            buf = r.read(chunk)
            if not buf:
                break
            f.write(buf)
            got += len(buf)
            if total and time.time() - last_print > 2:
                log(f"      {got / 1e6:6.1f} / {total / 1e6:.1f} MB")
                last_print = time.time()
    os.replace(tmp, dest)


def cached_text(url: str, name: str, *, max_age_h: float = 24 * 7) -> str:
    """GET with an on-disk cache (listings, licence pages, METADATA.pb)."""
    path = os.path.join(CACHE, name)
    if os.path.isfile(path) and time.time() - os.path.getmtime(path) < max_age_h * 3600:
        with open(path, encoding="utf-8") as f:
            return f.read()
    text = http_get(url).decode("utf-8", errors="replace")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    return text


def write_atomic(path: str, data: bytes) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".part"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)


def load_manifest() -> dict:
    try:
        with open(MANIFEST, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def file_ok(path: str, sha: Optional[str]) -> bool:
    return bool(sha) and os.path.isfile(path) and sha256_file(path) == sha


# ------------------------------------------------------------------------------ fonts

_FONT_BLOCK = re.compile(r"fonts\s*\{(.*?)\n\}", re.S)


def _pb_field(text: str, key: str) -> Optional[str]:
    m = re.search(rf'^\s*{key}:\s*"((?:[^"\\]|\\.)*)"', text, re.M)
    return m.group(1).encode().decode("unicode_escape") if m else None


def _pb_int(text: str, key: str) -> Optional[int]:
    m = re.search(rf"^\s*{key}:\s*(\d+)", text, re.M)
    return int(m.group(1)) if m else None


def parse_metadata(pb: str) -> dict:
    head = _FONT_BLOCK.split(pb)[0] if "fonts {" in pb else pb
    fonts = []
    for block in _FONT_BLOCK.findall(pb):
        fonts.append({
            "style": _pb_field(block, "style"),
            "weight": _pb_int(block, "weight"),
            "filename": _pb_field(block, "filename"),
            "copyright": _pb_field(block, "copyright"),
        })
    return {
        "name": _pb_field(head, "name"),
        "designer": _pb_field(head, "designer"),
        "license": _pb_field(head, "license"),
        "category": _pb_field(head, "category"),
        "fonts": fonts,
    }


LICENCE_FILES = {"ofl": ("OFL.txt", "OFL-1.1", "SIL Open Font License"), "apache": ("LICENSE.txt", "Apache-2.0", "Apache License")}


def locate_family(family: str) -> Optional[Tuple[str, dict, str]]:
    """(licence dir, parsed METADATA, metadata url) from google/fonts, OFL first, then Apache."""
    d = re.sub(r"[^a-z0-9]", "", family.lower())
    for lic_dir in ("ofl", "apache"):
        url = f"{GOOGLE_FONTS_RAW}/{lic_dir}/{d}/METADATA.pb"
        try:
            pb = cached_text(url, f"google-fonts/{lic_dir}-{d}-METADATA.pb")
        except urllib.error.HTTPError:
            continue
        meta = parse_metadata(pb)
        if meta["fonts"]:
            return lic_dir, meta, url
    return None


def pin_variable(src: str, dst: str) -> dict:
    """Instantiate a variable font at wght 400 (clamped to its range), every other axis at its
    default, and save a static TTF. Returns the pinned axis values."""
    from fontTools.ttLib import TTFont
    from fontTools.varLib import instancer

    font = TTFont(src)
    limits = {}
    for ax in font["fvar"].axes:
        v = ax.defaultValue
        if ax.axisTag == "wght":
            v = min(max(400.0, ax.minValue), ax.maxValue)
        limits[ax.axisTag] = v
    static = instancer.instantiateVariableFont(font, limits)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    static.save(dst + ".part")
    os.replace(dst + ".part", dst)
    return limits


def fetch_fonts(old: dict, dry: bool, force: bool, skipped: List[dict]) -> List[dict]:
    log(f"fonts: {len(FONTS)} families")
    wd = {font_id(f) for f in WD_FONTS}
    prev = {e["id"]: e for e in old.get("fonts", []) if isinstance(e, dict) and "id" in e}
    out: List[dict] = []
    for i, (family, style_class) in enumerate(FONTS, 1):
        fid = font_id(family)
        tag = f"  [{i:2d}/{len(FONTS)}] {family:24s}"
        if fid in wd:
            skipped.append({"name": family, "kind": "font", "reason": "already one of Wonderdraft's 15 label fonts"})
            log(f"{tag} skip (Wonderdraft has it)")
            continue
        assert style_class in STYLE_CLASSES, style_class
        p = prev.get(fid)
        folder = os.path.join(BANK, "fonts", fid)
        if p and not force and file_ok(os.path.join(BANK, p["file"]), p["sha256"]):
            out.append({**p, "styleClass": style_class})
            log(f"{tag} up to date")
            continue
        try:
            found = locate_family(family)
        except Exception as exc:  # network
            skipped.append({"name": family, "kind": "font", "reason": f"metadata fetch failed: {exc}"})
            log(f"{tag} SKIP metadata fetch failed: {exc}")
            continue
        if not found:
            skipped.append({"name": family, "kind": "font", "reason": "not found in google/fonts ofl/ or apache/"})
            log(f"{tag} SKIP not in google/fonts")
            continue
        lic_dir, meta, meta_url = found
        lic_file, spdx, needle = LICENCE_FILES[lic_dir]
        declared = (meta.get("license") or "").upper()
        if declared not in ("OFL", "APACHE2"):
            skipped.append({"name": family, "kind": "font", "reason": f"METADATA licence {declared!r} is not OFL / Apache 2.0"})
            log(f"{tag} SKIP licence {declared!r}")
            continue
        base = meta_url.rsplit("/", 1)[0]
        try:
            lic_text = http_get(f"{base}/{lic_file}").decode("utf-8", errors="replace")
        except Exception as exc:
            skipped.append({"name": family, "kind": "font", "reason": f"no {lic_file} shipped with the family ({exc})"})
            log(f"{tag} SKIP no licence file")
            continue
        if needle.lower() not in lic_text.lower():
            skipped.append({"name": family, "kind": "font", "reason": f"{lic_file} does not contain '{needle}'"})
            log(f"{tag} SKIP licence text unrecognised")
            continue
        normals = [f for f in meta["fonts"] if f["style"] == "normal" and f["filename"]]
        if not normals:
            skipped.append({"name": family, "kind": "font", "reason": "no upright (normal) style"})
            continue
        pick = min(normals, key=lambda f: (abs((f["weight"] or 400) - 400), "[" in (f["filename"] or "")))
        fname = pick["filename"]
        url = f"{base}/{urllib.parse.quote(fname)}"
        if dry:
            log(f"{tag} would fetch {fname} ({spdx})")
            continue
        raw_path = os.path.join(folder, fname)
        if force or not os.path.isfile(raw_path):
            http_download(url, raw_path)
        write_atomic(os.path.join(folder, lic_file), lic_text.encode("utf-8"))
        static_path = os.path.join(folder, f"{fid}-regular.ttf")
        pinned = None
        if "[" in fname:
            pinned = pin_variable(raw_path, static_path)
        else:
            write_atomic(static_path, open(raw_path, "rb").read())
        entry = {
            "id": fid,
            "name": family,
            "kind": "font",
            "styleClass": style_class,
            "googleCategory": meta.get("category"),
            "source_url": url,
            "licence": spdx,
            "licence_file": rel(os.path.join(folder, lic_file)),
            "licence_sha256": sha256_bytes(lic_text.encode("utf-8")),
            "attribution": "; ".join(x for x in (pick.get("copyright"), f"designed by {meta['designer']}" if meta.get("designer") else None) if x),
            "original": rel(raw_path),
            "original_sha256": sha256_file(raw_path),
            "file": rel(static_path),
            "sha256": sha256_file(static_path),
        }
        if pinned:
            entry["pinned_axes"] = pinned
        out.append(entry)
        log(f"{tag} ok {spdx:10s} {style_class:11s} {fname}" + (f" -> pinned {pinned}" if pinned else ""))
    return out


# ------------------------------------------------------------------------------ icons

#: Folder -> display name where license.txt's spelling doesn't slug to the folder name.
ICON_AUTHOR_OVERRIDES = {"lucasms": "Lucas", "heavenly-dog": "HeavenlyDog", "various-artists": "Various artists"}
#: Repo folders that aren't icon authors.
ICON_NON_AUTHOR = {"badges", ".github"}


def parse_icon_licence(text: str) -> Dict[str, dict]:
    """license.txt's contributor list: {slug: {name, url, licence}}. Slug = name, alnum only."""
    out: Dict[str, dict] = {}
    for line in text.splitlines():
        m = re.match(r"^\s*-\s+([^,]+?)(?:,\s*(\S+))?(?:\s+-\s+(CC0))?\s*$", line)
        if not m:
            continue
        name, url, cc0 = m.group(1).strip(), m.group(2), m.group(3)
        out[re.sub(r"[^a-z0-9]", "", name.lower())] = {"name": name, "url": url, "licence": "CC0-1.0" if cc0 else "CC-BY-3.0"}
    return out


def fetch_icons(old: dict, dry: bool, force: bool, skipped: List[dict]) -> Optional[dict]:
    log("icons: game-icons/icons (GitHub archive)")
    folder = os.path.join(BANK, "icons", "game-icons")
    zip_path = os.path.join(BANK, "_downloads", "game-icons-master.zip")
    if dry:
        log(f"  would download {GAME_ICONS_ZIP}")
        return old.get("icons")
    if force or not os.path.isfile(zip_path):
        log(f"  downloading {GAME_ICONS_ZIP}")
        http_download(GAME_ICONS_ZIP, zip_path)
    zf = zipfile.ZipFile(zip_path)
    names = zf.namelist()
    prefix = names[0].split("/")[0] + "/"
    try:
        lic_text = zf.read(prefix + "license.txt").decode("utf-8", errors="replace")
    except KeyError:
        skipped.append({"name": "game-icons", "kind": "icons", "reason": "archive has no license.txt"})
        log("  SKIP: no license.txt in the archive")
        return None
    if "creative commons 3.0 by" not in lic_text.lower():
        skipped.append({"name": "game-icons", "kind": "icons", "reason": "license.txt does not state Creative Commons 3.0 BY"})
        log("  SKIP: license.txt does not state CC BY 3.0")
        return None
    write_atomic(os.path.join(folder, "license.txt"), lic_text.encode("utf-8"))
    contributors = parse_icon_licence(lic_text)
    authors: Dict[str, dict] = {}
    icons: Dict[str, str] = {}
    written = 0
    for n in names:
        if not n.lower().endswith(".svg") or not n.startswith(prefix):
            continue
        parts = n[len(prefix):].split("/")
        if len(parts) != 2:
            continue
        author, file = parts
        if author in ICON_NON_AUTHOR or author.startswith("."):
            continue
        if author not in authors:
            slug = re.sub(r"[^a-z0-9]", "", author.lower())
            c = contributors.get(slug)
            name = ICON_AUTHOR_OVERRIDES.get(author) or (c["name"] if c else None)
            if c is None:
                c = next((v for k, v in contributors.items() if k.startswith(slug) or slug.startswith(k)), None)
                if c:
                    name = name or c["name"]
            if name is None:
                skipped.append({"name": f"game-icons/{author}", "kind": "icons", "reason": "author not listed in license.txt"})
                authors[author] = {"skip": True}
                continue
            authors[author] = {"name": name, "url": (c or {}).get("url"), "licence": (c or {}).get("licence", "CC-BY-3.0"), "count": 0}
        a = authors[author]
        if a.get("skip"):
            continue
        data = zf.read(n)
        if b"<script" in data.lower() or not data.lstrip().startswith(b"<svg"):
            skipped.append({"name": f"game-icons/{author}/{file}", "kind": "icons", "reason": "not a plain SVG"})
            continue
        dst = os.path.join(folder, author, file)
        sha = sha256_bytes(data)
        if force or not file_ok(dst, sha):
            write_atomic(dst, data)
            written += 1
        icons[f"{author}/{file[:-4]}"] = sha
        a["count"] += 1
    authors = {k: v for k, v in sorted(authors.items()) if not v.get("skip")}
    log(f"  {len(icons)} icons from {len(authors)} authors ({written} written, the rest already on disk)")
    return {
        "name": "game-icons.net",
        "kind": "icons",
        "source_url": "https://github.com/game-icons/icons",
        "archive_url": GAME_ICONS_ZIP,
        "licence": "CC-BY-3.0",
        "licence_note": "CC BY 3.0, except the authors marked CC0-1.0. Credit: 'Icons made by {author}, game-icons.net'.",
        "licence_file": rel(os.path.join(folder, "license.txt")),
        "licence_sha256": sha256_bytes(lic_text.encode("utf-8")),
        "attribution": "Icons made by the game-icons.net contributors (per author below), https://game-icons.net",
        "authors": authors,
        "icons": dict(sorted(icons.items())),
    }


# ------------------------------------------------------------------------------ textures


def verify_cc0_page(url: str, name: str) -> bool:
    try:
        text = cached_text(url, f"licence-{name}.html")
    except Exception as exc:
        log(f"  could not read {url}: {exc}")
        return False
    return "cc0" in text.lower()


def texture_stats(path: str, thumb: str) -> Tuple[int, int, str]:
    """(width, height, flat mean colour) and a 128 px preview."""
    from PIL import Image

    with Image.open(path) as im:
        im = im.convert("RGB")
        w, h = im.size
        small = im.resize((64, 64), Image.BOX)
        r, g, b = [int(round(sum(c) / len(c))) for c in zip(*small.getdata())]
        t = im.resize((128, 128), Image.LANCZOS)
        os.makedirs(os.path.dirname(thumb), exist_ok=True)
        t.save(thumb + ".part", "JPEG", quality=85)
        os.replace(thumb + ".part", thumb)
    return w, h, f"#{r:02x}{g:02x}{b:02x}"


def polyhaven_url(asset: str) -> Tuple[str, dict]:
    files = json.loads(cached_text(f"https://api.polyhaven.com/files/{asset}", f"polyhaven/{asset}-files.json"))
    info = json.loads(cached_text(f"https://api.polyhaven.com/info/{asset}", f"polyhaven/{asset}-info.json"))
    diff = files.get("Diffuse") or files.get("diffuse")
    if not diff:
        raise RuntimeError("no Diffuse map")
    for res in ("2k", "1k"):
        if res in diff and "jpg" in diff[res]:
            return diff[res]["jpg"]["url"], info
    raise RuntimeError("no 1k/2k jpg diffuse")


def ambientcg_url(asset: str) -> Tuple[str, dict]:
    data = json.loads(cached_text(
        f"https://ambientcg.com/api/v2/full_json?type=Material&id={asset}&include=downloadData",
        f"ambientcg/{asset}.json"))
    found = data.get("foundAssets") or []
    if not found:
        raise RuntimeError("not found")
    a = found[0]
    downloads = a["downloadFolders"]["default"]["downloadFiletypeCategories"]["zip"]["downloads"]
    for want in ("2K-JPG", "1K-JPG"):
        for d in downloads:
            if d.get("attribute") == want:
                return d["fullDownloadPath"], a
    raise RuntimeError("no 1K/2K JPG download")


def fetch_textures(old: dict, dry: bool, force: bool, skipped: List[dict]) -> List[dict]:
    log(f"textures: {len(TEXTURES)}")
    licence_ok = {}
    for src, url in (("polyhaven", POLYHAVEN_LICENCE_URL), ("ambientcg", AMBIENTCG_LICENCE_URL)):
        licence_ok[src] = verify_cc0_page(url, src)
        log(f"  {src}: licence page {url} {'states CC0' if licence_ok[src] else 'NOT VERIFIED'}")
    prev = {e["name"]: e for e in old.get("textures", []) if isinstance(e, dict) and "name" in e}
    out: List[dict] = []
    folder = os.path.join(BANK, "textures")
    for i, (name, src, asset, display, group) in enumerate(TEXTURES, 1):
        tag = f"  [{i:2d}/{len(TEXTURES)}] {name:16s}"
        dst = os.path.join(folder, f"{name}.jpg")
        thumb = os.path.join(folder, "_thumbs", f"{name}.jpg")
        p = prev.get(name)
        if p and not force and file_ok(dst, p.get("sha256")) and os.path.isfile(thumb):
            out.append({**p, "title": display, "group": group})
            log(f"{tag} up to date")
            continue
        if not licence_ok[src]:
            skipped.append({"name": name, "kind": "texture", "reason": f"{src} licence page could not be verified as CC0"})
            log(f"{tag} SKIP licence not verified")
            continue
        try:
            if src == "polyhaven":
                url, info = polyhaven_url(asset)
                authors = ", ".join((info.get("authors") or {}).keys()) or "Poly Haven"
                page = f"https://polyhaven.com/a/{asset}"
                attribution = f"{info.get('name', asset)} by {authors}, Poly Haven ({page})"
            else:
                url, info = ambientcg_url(asset)
                page = info.get("shortLink") or f"https://ambientcg.com/a/{asset}"
                attribution = f"{info.get('displayName', asset)} by ambientCG ({page})"
        except Exception as exc:
            skipped.append({"name": name, "kind": "texture", "reason": f"{src} {asset}: {exc}"})
            log(f"{tag} SKIP {exc}")
            continue
        if dry:
            log(f"{tag} would fetch {url}")
            continue
        if src == "polyhaven":
            http_download(url, dst)
        else:
            zip_path = os.path.join(BANK, "_downloads", f"{asset}.zip")
            if force or not os.path.isfile(zip_path):
                log(f"{tag} downloading {url}")
                http_download(url, zip_path)
            with zipfile.ZipFile(zip_path) as zf:
                member = next((m for m in zf.namelist() if re.search(r"_Color\.jpe?g$", m, re.I)), None)
                if not member:
                    skipped.append({"name": name, "kind": "texture", "reason": f"ambientCG {asset}: no *_Color.jpg in the zip"})
                    continue
                write_atomic(dst, zf.read(member))
            os.remove(zip_path)  # 30+ MB of maps we don't use; the extracted colour map is what's kept
        w, h, flat = texture_stats(dst, thumb)
        out.append({
            "name": name,
            "id": f"bank:{name}",
            "kind": "texture",
            "title": display,
            "group": group,
            "source": src,
            "source_asset": asset,
            "source_url": url,
            "page_url": page,
            "licence": "CC0-1.0",
            "licence_verified_at": POLYHAVEN_LICENCE_URL if src == "polyhaven" else AMBIENTCG_LICENCE_URL,
            "attribution": attribution + " - CC0, credit not required",
            "tileable": True,
            "file": rel(dst),
            "sha256": sha256_file(dst),
            "width": w,
            "height": h,
            "flat": flat,
        })
        log(f"{tag} ok {w}x{h} flat {flat}")
    for what, kind, why in TEXTURES_NOT_AVAILABLE:
        skipped.append({"name": what, "kind": kind, "reason": why})
    return out


# ------------------------------------------------------------------------------ symbols (Plan/09 ART3/ART4)
#
# Atlas "Ink" house style: K. M. Alexander's #NoBadMaps sets (CC0), the Sanson 1688 extraction
# (public domain) and Kenney's cartography / scribble packs (CC0, a separate "kenney-ink" style).
# Each set's download URL is RESOLVED from its page at fetch time (KMA bumps versions: 2.1 -> 2.2),
# preferring the PNG pack and falling back to the .abr (read by importer/abr.py). Files land in
# bank/symbols/<source>/<set>/ exactly as shipped (minus Mac junk); seed_symbol_bank.py turns them
# into ink stamps.
#
# Local drop folder: bank/symbols/_drop/. A file there named like the expected download (or
# "<set id>.zip") is used instead of downloading - for sets a site won't serve to a script, and for
# the paid ones (MANUAL_SYMBOL_SETS), which only ever come from a file the user bought.

SYMBOLS = os.path.join(BANK, "symbols")
SYMBOL_DROP = os.path.join(SYMBOLS, "_drop")
KMA = "https://kmalexander.com"
KMA_INDEX = f"{KMA}/free-stuff/fantasy-map-brushes/"
KMA_LICENCE_POST = f"{KMA}/2019/07/18/attribution-not-required/"

#: (set id, title, post path, download link pattern (regex on the zip URL), theme). The theme is a
#: hint for the seeder's categories ("settlement", "battlefield", "urban", "mountains", "sea",
#: "decoration", "east-asian", "road", "cartography", "sketch").
KMA_SETS: Tuple[Tuple[str, str, str, str, str], ...] = (
    ("lumbia", "Lumbia", "/2018/12/13/lumbia-a-free-sketchy-cartography-brush-set-for-fantasy-maps/", r"lumbia-cartography-brushes", "sketch"),
    ("walser", "Walser", "/2019/01/07/walser-a-free-18th-century-cartography-brush-set-for-fantasy-maps/", r"walser-cartography-brushes-\d", "cartography"),
    ("widman", "Widman", "/2019/02/07/widman-a-free-17th-century-cartography-brush-set-for-fantasy-maps/", r"widman-cartography-brushes-\d", "cartography"),
    ("lisle", "Lisle", "/2019/02/25/lisle-a-free-18th-century-battlefield-brush-set-for-fantasy-maps/", r"lisle-battlefield-brushes", "battlefield"),
    ("aubers", "Aubers", "/2019/03/19/aubers-a-free-18th-century-cartography-brush-set-for-fantasy-maps/", r"aubers-cartography-brushes", "cartography"),
    ("blaeu", "Blaeu", "/2019/04/18/blaeu-a-free-17th-century-cartography-brush-set-for-fantasy-maps/", r"blaeu-cartography-brushes", "cartography"),
    ("donia", "Donia", "/2019/05/15/donia-a-free-17th-century-cartography-brush-set-for-fantasy-maps/", r"donia-settlement-brushes", "settlement"),
    ("popple", "Popple", "/2019/06/17/popple-a-free-18th-century-cartography-brush-set-for-fantasy-maps/", r"popple-cartography-brushes", "cartography"),
    ("harrewyn", "Harrewyn", "/2019/07/29/harrewyn-a-free-18th-century-cartography-brush-set-for-fantasy-maps/", r"harrewyn-cartography-brushes", "cartography"),
    ("gomboust", "Gomboust", "/2019/08/20/gomboust-a-free-17th-century-urban-cartography-brush-set-for-fantasy-city-maps/", r"gomboust-urban-cartography-brushes", "urban"),
    ("van-der-aa", "Van der Aa", "/2019/09/17/van-der-aa-a-free-18th-century-cartography-brush-set-for-fantasy-maps/", r"van-der-aa-cartography-brushes", "cartography"),
    ("ogilby", "Ogilby", "/2019/10/15/ogilby-a-free-17th-century-road-atlas-brush-set-for-fantasy-maps/", r"ogilby-road-atlas-brushes", "road"),
    ("braun", "Braun", "/2019/11/19/braun-a-free-16th-century-urban-cartography-brush-set-for-fantasy-city-maps/", r"braun-urban-cartography-brushes", "urban"),
    ("vischer", "Vischer", "/2019/12/16/vischer-a-free-17th-century-cartography-brush-set-for-fantasy-maps/", r"vischer-cartography-brushes", "cartography"),
    ("janssonius", "Janssonius", "/2020/04/27/janssonius-a-free-17th-century-cartography-brush-set-for-fantasy-maps/", r"janssonius-cartography-brushes", "cartography"),
    ("zatta", "Zatta", "/2020/05/26/zatta-a-free-18th-century-cartography-brush-set-for-fantasy-maps/", r"zatta-cartography-brushes", "cartography"),
    ("homann", "Homann", "/2020/10/21/homann-a-free-18th-century-cartography-brush-set-for-fantasy-maps/", r"homann-cartography-brushes", "cartography"),
    ("ende", "Ende littoral edger", "/2020/11/17/ende-a-17th-18th-century-littoral-edger-for-your-fantasy-maps/", r"ende-littoral-edger", "cartography"),
    ("hyacinth", "Hyacinth", "/2021/01/28/hyacinth-a-19th-century-mountain-brush-set-for-fantasy-maps/", r"hyacinth-mountain-brushes", "mountains"),
    ("de-fer-settlement", "De Fer Settlement", "/2021/09/22/de-fer-settlement-a-free-18th-century-brush-set-for-fantasy-maps/", r"de-fer-settlement-brushes", "settlement"),
    ("de-fer-battlefield", "De Fer Battlefield", "/2022/03/09/de-fer-battlefield-a-free-18th-century-brush-set-for-fantasy-maps/", r"de-fer-battlefield-brushes", "battlefield"),
    ("de-fer-cartography", "De Fer Cartography", "/2022/06/28/de-fer-cartography-a-free-17th-century-brush-set-for-fantasy-maps/", r"de-fer-cartography-brushes", "cartography"),
    ("de-fer-bonus", "De Fer Cartography bonus", "/2022/06/28/de-fer-cartography-a-free-17th-century-brush-set-for-fantasy-maps/", r"de-fer-cartography-[\d.]+-bonus", "cartography"),
    ("ishikawa", "Ishikawa", "/2022/11/10/ishikawa-a-free-17th-century-brush-set-for-fantasy-maps/", r"ishikawa-cartography-brushes", "east-asian"),
    ("zuodong", "Zuodong", "/2023/01/19/zuodong-a-free-17th-century-brush-set-for-fantasy-maps/", r"zuodong-cartography-brushes", "east-asian"),
    ("zuodong-seals", "Zuodong seals and markers", "/2023/01/19/zuodong-a-free-17th-century-brush-set-for-fantasy-maps/", r"zuodong-bonus-seals", "east-asian"),
    ("kensett", "Kensett", "/2023/07/13/kensett-a-free-19th-century-urban-cartography-brush-set-for-fantasy-maps/", r"kensett-urban-cartography", "urban"),
    ("moronobu-gansai", "Moronobu Gansai", "/2023/09/19/moronobu-gansai-a-free-17th-century-cartography-brush-set-for-fantasy-maps/", r"moronobu-gansai-cartography", "east-asian"),
    ("moronobu-mokuhanga", "Moronobu Mokuhanga", "/2023/12/13/moronobu-mokuhanga-a-free-17th-century-cartography-brush-set-for-fantasy-maps/", r"moronobu-mokuhanga-cartography", "east-asian"),
    ("hogenburg", "Hogenburg", "/2024/08/27/hogenburg-a-free-16th-century-urban-cartography-brush-set-for-fantasy-city-maps/", r"hogenburg-urban-cartography", "urban"),
    ("myer", "Myer Settlement", "/2025/02/05/myer-a-free-18th-century-settlement-brush-set-for-fantasy-maps/", r"myer-settlement", "settlement"),
    ("muller", "Muller", "/2025/04/16/muller-a-free-18th-century-cartography-brush-set-for-fantasy-maps/", r"muller-cartography-brushes", "cartography"),
    ("qianlong", "Qianlong", "/2026/02/02/qianlong-a-free-18th-century-cartography-brush-set-for-fantasy-maps/", r"qi?anlong-cartography-brushes", "east-asian"),
    ("mercator-settlement", "Mercator Settlement", "/2026/06/30/mercator-settlement-a-free-16th-century-settlement-brush-set-for-fantasy-maps/", r"mercator-settlement", "settlement"),
    # Decorative assets page: one page, several sets.
    ("fancy-frames", "Fancy Frames", "/free-stuff/fantasy-map-brushes/decorative-assets/", r"fancy-frames", "decoration"),
    ("zannoni-navy", "Zannoni's Navy", "/free-stuff/fantasy-map-brushes/decorative-assets/", r"zannonis-navy", "sea"),
    ("here-there-be-monsters", "Here There Be Monsters", "/free-stuff/fantasy-map-brushes/decorative-assets/", r"here-there-be-monsters", "sea"),
    ("bellin-navy", "Bellin's Navy", "/free-stuff/fantasy-map-brushes/decorative-assets/", r"bellinsnavy", "sea"),
    ("gruninger-winds", "Gruninger compass winds", "/free-stuff/fantasy-map-brushes/decorative-assets/", r"gruninger-wind-brushes", "decoration"),
    ("coronelli-compass", "Coronelli compass roses", "/free-stuff/fantasy-map-brushes/decorative-assets/", r"coronellicompassroses", "decoration"),
)
#: On KMA's pages but not stamps (recorded in "skipped" so nobody wonders).
KMA_NOT_STAMPS = (
    ("KMA Myer Scratch / Kauffer Hand", "symbols", "typefaces (.otf), not stamps - candidates for the font bank"),
    ("KMA Ogilby Illustrator road brushes / scrolls background", "symbols", "Illustrator brushes and a background image, not stamps"),
    ("KMA Hogenburg water texture", "symbols", "a texture brush (water ripples), not stamps"),
)

ITCH_SANSON = "https://zarkonnen.itch.io/extracted-1688-map-images"
KENNEY_PACKS: Tuple[Tuple[str, str, str], ...] = (
    # (pack slug, title, member pattern = the largest PNG variant)
    ("cartography-pack", "Kenney Cartography Pack", r"^PNG/Retina/[^/]+\.png$"),
    ("scribble-dungeons", "Kenney Scribble Dungeons", r"^PNG/Double[^/]*/[^/]+\.png$"),
)
#: Paid / manual sets: never downloaded; used only when the user drops the file they bought.
MANUAL_SYMBOL_SETS = (
    # (source, set id, title, page, licence, drop name pattern, licence needles)
    ("wuggy", "wuggy-classic", "Wuggy's Classic fantasy map assets", "https://wuggy.itch.io/", "CC-BY-4.0",
     r"wuggy", ("creative commons attribution", "cc by", "cc-by")),
)
NOT_FETCHED_SYMBOLS = (
    ("CartographyAssets.com (Steadfast and others)", "symbols", "the site answers scripts with HTTP 403; download by hand into bank/symbols/_drop/ if wanted (check each pack's licence)"),
)

_MAC_JUNK = re.compile(r"(^|/)(__MACOSX|\.DS_Store|\._[^/]*|Thumbs\.db)(/|$)", re.I)
_NOT_A_STAMP = re.compile(r"(preview|sample|guide|readme|thumbnail|cover|promo|example)", re.I)
_LICENCE_FILE = re.compile(r"(read ?me|licen[cs]e|copying)[^/]*\.(txt|md)$", re.I)
_IMG_EXT = (".png", ".webp")
MAX_MEMBER_BYTES = 80 << 20


def _page_text(html_text: str) -> str:
    import html as _html

    t = re.sub(r"<script.*?</script>|<style.*?</style>", " ", html_text, flags=re.S | re.I)
    return re.sub(r"\s+", " ", _html.unescape(re.sub(r"<[^>]+>", " ", t)))


def _quote(text: str, needle: str, width: int = 220) -> Optional[str]:
    """The sentence around the first `needle` (case-insensitive) in `text`."""
    i = text.lower().find(needle.lower())
    if i < 0:
        return None
    # Sentence ends are ". " / "! " (a bare "." would cut "version 2.1" or "creativecommons.org").
    starts = [text.rfind(s, 0, i) for s in (". ", "! ", "- - ", "---")]
    a = max([x + 2 for x in starts if x >= 0] + [i - width, 0])
    ends = [x for x in (text.find(". ", i), text.find("! ", i), text.find("- - ", i), text.find("---", i)) if x >= 0]
    b = min(ends + [i + width, len(text) - 1])
    return text[a:b + 1].strip(" -")


def _quote_from_files(entry: dict, *needles: str) -> Optional[str]:
    """Re-read a set's saved licence files (offline) - keeps the quote current on up-to-date sets."""
    base = os.path.join(BANK, *entry.get("folder", "").split("/"), "_licence")
    if not os.path.isdir(base):
        return None
    for name in sorted(os.listdir(base)):
        text = _page_text(open(os.path.join(base, name), encoding="utf-8", errors="replace").read())
        for n in needles:
            q = _quote(text, n)
            if q:
                return q
    return None


def _safe_rel(name: str) -> Optional[str]:
    """A zip member name as a safe relative path below the set folder (no '..', no absolute)."""
    parts = [p for p in name.replace("\\", "/").split("/") if p not in ("", ".")]
    if not parts or any(p == ".." or ":" in p for p in parts):
        return None
    return "/".join(parts)


def _strip_top(names: List[str]) -> str:
    """The single top folder all members share ('' if none)."""
    tops = {n.split("/", 1)[0] for n in names if "/" in n}
    return (tops.pop() + "/") if len(tops) == 1 and all("/" in n for n in names) else ""


class _Session:
    """urllib with a cookie jar (itch.io's download flow needs one) and the generic User-Agent."""

    def __init__(self):
        import http.cookiejar

        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))

    def get(self, url: str, *, data: Optional[bytes] = None, headers: Optional[dict] = None, timeout: int = 120) -> bytes:
        h = {"User-Agent": USER_AGENT, "Accept": "*/*", **(headers or {})}
        req = urllib.request.Request(url, data=data, headers=h)
        with self.opener.open(req, timeout=timeout) as r:
            return r.read()


def _drop_file(*names: str) -> Optional[str]:
    for n in names:
        if not n:
            continue
        p = os.path.join(SYMBOL_DROP, n)
        if os.path.isfile(p):
            return p
    return None


def _ingest_zip(zip_path: str, folder: str, *, member_re: Optional[str] = None) -> Tuple[Dict[str, str], List[str], Dict[str, str], List[str]]:
    """Extract a set's stamps from a zip: images if it has any, else the .abr tips. Returns
    (files {rel: sha256}, licence texts, {rel: sha256} of licence files, notes)."""
    sys.path.insert(0, ROOT)
    from importer import abr  # Database/Maintainance/importer/abr.py

    files: Dict[str, str] = {}
    lic_files: Dict[str, str] = {}
    lic_texts: List[str] = []
    notes: List[str] = []
    with zipfile.ZipFile(zip_path) as zf:
        infos = [i for i in zf.infolist() if not i.is_dir() and not _MAC_JUNK.search(i.filename)]
        top = _strip_top([i.filename for i in infos])
        for i in infos:
            rel = _safe_rel(i.filename[len(top):] if top and i.filename.startswith(top) else i.filename)
            if rel and _LICENCE_FILE.search(rel) and i.file_size < 1 << 20:
                text = zf.read(i).decode("utf-8", errors="replace")
                lic_texts.append(text)
                dst = os.path.join(folder, "_licence", rel.replace("/", "_"))
                write_atomic(dst, text.encode("utf-8"))
                lic_files[rel] = sha256_file(dst)
        images = []
        for i in infos:
            full_rel = i.filename
            rel = _safe_rel(full_rel[len(top):] if top and full_rel.startswith(top) else full_rel)
            if not rel or not rel.lower().endswith(_IMG_EXT):
                continue
            if member_re and not re.search(member_re, full_rel):
                continue
            if _NOT_A_STAMP.search(rel.rsplit("/", 1)[-1]):
                notes.append(f"not a stamp (preview/guide): {rel}")
                continue
            if i.file_size > MAX_MEMBER_BYTES:
                notes.append(f"too big, skipped: {rel} ({i.file_size >> 20} MB)")
                continue
            images.append((i, rel))
        if images:
            from PIL import Image

            for i, rel in images:
                data = zf.read(i)
                try:
                    with Image.open(io.BytesIO(data)) as im:
                        im.verify()
                except Exception as exc:
                    notes.append(f"not a readable image, skipped: {rel} ({exc})")
                    continue
                dst = os.path.join(folder, *rel.split("/"))
                sha = sha256_bytes(data)
                if not file_ok(dst, sha):
                    write_atomic(dst, data)
                files[rel] = sha
            return files, lic_texts, lic_files, notes
        abrs = [i for i in infos if i.filename.lower().endswith(".abr")]
        for i in abrs:
            name = os.path.splitext(i.filename.rsplit("/", 1)[-1])[0]
            try:
                parsed = abr.parse(zf.read(i))
            except abr.AbrError as exc:
                notes.append(f"ABR not read: {i.filename}: {exc}")
                log(f"      ABR not read ({i.filename}): {exc}")
                continue
            notes += [f"{name}.abr: {s}" for s in parsed.skipped]
            log(f"      ABR v{parsed.version}.{parsed.subversion} {name}: {len(parsed.tips)} tips")
            for t in parsed.tips:
                rel = f"abr/{slug(name)}-{t.index + 1:03d}.png"
                png = abr.tip_to_png(t)
                dst = os.path.join(folder, *rel.split("/"))
                sha = sha256_bytes(png)
                if not file_ok(dst, sha):
                    write_atomic(dst, png)
                files[rel] = sha
    return files, lic_texts, lic_files, notes


def slug(s: str) -> str:
    return re.sub(r"^-|-$", "", re.sub(r"[^a-z0-9]+", "-", s.lower()))


def _set_entry(source: str, set_id: str, title: str, **kw) -> dict:
    return {"id": f"{source}/{set_id}", "source": source, "set": set_id, "name": title, "kind": "symbols", **kw}


def _resolve_kma(post_html: str, pattern: str) -> Tuple[Optional[str], Optional[str]]:
    """(PNG pack URL, brush .zip URL) on a KMA post matching the set's pattern."""
    links = sorted(set(re.findall(r'https?://(?:www\.)?kmalexander\.com/wp-content/uploads/[^"\'\s<>]+?\.zip', post_html)))
    mine = [u for u in links if re.search(pattern, u.rsplit("/", 1)[-1], re.I)]
    png = [u for u in mine if re.search(r"png", u.rsplit("/", 1)[-1], re.I)]
    brush = [u for u in mine if u not in png]
    # Newest upload folder first (KMA re-uploads new versions under a newer yyyy/mm).
    key = lambda u: u.split("/wp-content/uploads/")[1]
    return (max(png, key=key) if png else None), (max(brush, key=key) if brush else None)


def fetch_symbols(old: dict, dry: bool, force: bool, skipped: List[dict], sources: Optional[List[str]] = None) -> List[dict]:
    want = set(sources or ["kma", "sanson-1688", "kenney", "wuggy"])
    prev = {e["id"]: e for e in old.get("symbols", []) if isinstance(e, dict) and "id" in e}
    # Sets of sources this run doesn't touch are kept as they were.
    out: List[dict] = [e for e in prev.values() if e.get("source") not in want]
    today = _dt.date.today().isoformat()
    dl_dir = os.path.join(BANK, "_downloads", "symbols")

    def up_to_date(entry_id: str) -> Optional[dict]:
        p = prev.get(entry_id)
        if not p or force or not p.get("files"):
            return None
        base = os.path.join(BANK, *p["folder"].split("/"))
        if all(file_ok(os.path.join(base, *r.split("/")), s) for r, s in p["files"].items()):
            return p
        return None

    if "kma" in want:
        log(f"symbols: K. M. Alexander, {len(KMA_SETS)} sets")
        try:
            index_text = _page_text(cached_text(KMA_INDEX, "kma/index.html"))
            lic_post = _page_text(cached_text(KMA_LICENCE_POST, "kma/attribution-not-required.html"))
        except Exception as exc:
            index_text, lic_post = "", ""
            log(f"  could not read the KMA index / licence post: {exc}")
        site_quote = _quote(index_text, "released under a CC0 License")
        post_quote = _quote(lic_post, "All my sets are now CC0")
        for i, (sid, title, path, pattern, theme) in enumerate(KMA_SETS, 1):
            tag = f"  [{i:2d}/{len(KMA_SETS)}] {sid:24s}"
            eid = f"kma/{sid}"
            p = up_to_date(eid)
            if p:
                out.append({**p, "theme": theme, "licence_quote": _quote_from_files(p, "CC0") or p.get("licence_quote")})
                log(f"{tag} up to date ({len(p['files'])} files)")
                continue
            page_url = KMA + path
            try:
                post_html = cached_text(page_url, f"kma/{slug(path)[:80]}.html")
            except Exception as exc:
                skipped.append({"name": f"KMA {title}", "kind": "symbols", "reason": f"post not readable: {exc}"})
                log(f"{tag} SKIP post not readable: {exc}")
                continue
            post_text = _page_text(post_html)
            page_quote = _quote(post_text, "CC0")
            png_url, brush_url = _resolve_kma(post_html, pattern)
            url = png_url or brush_url
            if not url:
                skipped.append({"name": f"KMA {title}", "kind": "symbols", "reason": f"no download matching /{pattern}/ on {page_url}"})
                log(f"{tag} SKIP no download link")
                continue
            if not page_quote:
                skipped.append({"name": f"KMA {title}", "kind": "symbols", "reason": f"{page_url} does not state CC0"})
                log(f"{tag} SKIP page does not state CC0")
                continue
            if dry:
                log(f"{tag} would fetch {url.rsplit('/', 1)[-1]}")
                continue
            zname = url.rsplit("/", 1)[-1]
            zip_path = _drop_file(zname, f"{sid}.zip") or os.path.join(dl_dir, "kma", zname)
            if not os.path.isfile(zip_path) or force:
                log(f"{tag} downloading {zname}")
                http_download(url, zip_path)
            folder = os.path.join(SYMBOLS, "kma", sid)
            files, lic_texts, lic_files, notes = _ingest_zip(zip_path, folder)
            zip_quote = next((q for q in (_quote(_page_text(t), "CC0") for t in lic_texts) if q), None)
            if lic_texts and not zip_quote:
                skipped.append({"name": f"KMA {title}", "kind": "symbols", "reason": "the ReadMe in the zip does not state CC0"})
                log(f"{tag} SKIP zip ReadMe does not state CC0")
                continue
            if not files:
                skipped.append({"name": f"KMA {title}", "kind": "symbols", "reason": "no stamps in the download: " + ("; ".join(notes[-3:]) or "no images or sampled .abr tips")})
                log(f"{tag} SKIP no stamps ({'; '.join(notes[-2:])})")
                continue
            out.append(_set_entry(
                "kma", sid, title, theme=theme, style="kma-ink", page_url=page_url, source_url=url,
                format="abr" if all(r.startswith("abr/") for r in files) else "png", licence="CC0-1.0",
                licence_checked=today, licence_where=f"{page_url} + the ReadMe in the zip" if zip_quote else page_url,
                licence_quote=zip_quote or page_quote, licence_quote_site=site_quote, licence_quote_2019=post_quote,
                licence_post=KMA_LICENCE_POST, attribution="K. M. Alexander, #NoBadMaps (kmalexander.com) - CC0, credit not required",
                folder=rel(folder), licence_files=lic_files, files=dict(sorted(files.items())),
                notes=notes[:20] if notes else None, zip_sha256=sha256_file(zip_path)))
            log(f"{tag} ok {len(files)} files ({'ABR tips' if all(r.startswith('abr/') for r in files) else 'PNG pack' if url == png_url else 'PNGs in the brush zip'})")
        for name, kind, why in KMA_NOT_STAMPS:
            skipped.append({"name": name, "kind": kind, "reason": why})

    if "sanson-1688" in want:
        log("symbols: Sanson 1688 extraction (Zarkonnen, itch.io)")
        eid = "sanson-1688/sanson-1688"
        p = up_to_date(eid)
        if p:
            out.append(p)
            log(f"  up to date ({len(p['files'])} files)")
        else:
            entry = _fetch_sanson(dry, force, skipped, dl_dir, today)
            if entry:
                out.append(entry)

    if "kenney" in want:
        log(f"symbols: Kenney, {len(KENNEY_PACKS)} packs")
        for pack, title, member_re in KENNEY_PACKS:
            eid = f"kenney/{pack}"
            p = up_to_date(eid)
            if p:
                out.append({**p, "licence_quote": _quote_from_files(p, "Creative Commons Zero", "CC0") or p.get("licence_quote")})
                log(f"  {pack:20s} up to date ({len(p['files'])} files)")
                continue
            entry = _fetch_kenney(pack, title, member_re, dry, force, skipped, dl_dir, today)
            if entry:
                out.append(entry)

    if "wuggy" in want:
        for source, sid, title, page, licence, drop_re, needles in MANUAL_SYMBOL_SETS:
            drops = [f for f in (os.listdir(SYMBOL_DROP) if os.path.isdir(SYMBOL_DROP) else []) if re.search(drop_re, f, re.I) and f.lower().endswith(".zip")]
            if not drops:
                skipped.append({"name": title, "kind": "symbols", "reason": f"paid - buy it at {page} and drop the zip into "
                                f"Database/Maintainance/assets/editor/bank/symbols/_drop/ (name containing '{drop_re}'), then re-run"})
                log(f"symbols: {title} - not in the drop folder (paid, manual)")
                continue
            zip_path = os.path.join(SYMBOL_DROP, sorted(drops)[-1])
            if dry:
                log(f"symbols: {title} would ingest {zip_path}")
                continue
            folder = os.path.join(SYMBOLS, source, sid)
            files, lic_texts, lic_files, notes = _ingest_zip(zip_path, folder)
            quote = next((q for t in lic_texts for n in needles for q in [_quote(_page_text(t), n)] if q), None)
            if not quote:
                skipped.append({"name": title, "kind": "symbols", "reason": f"the dropped zip has no licence file stating {licence}"})
                continue
            out.append(_set_entry(source, sid, title, style="wuggy-ink", page_url=page, source_url="local drop: " + os.path.basename(zip_path),
                                  format="png", licence=licence, licence_checked=today, licence_where="licence file in the dropped zip",
                                  licence_quote=quote, attribution=f"{title} - credit required ({licence})", credit_required=True,
                                  folder=rel(folder), licence_files=lic_files, files=dict(sorted(files.items())), zip_sha256=sha256_file(zip_path)))
    for name, kind, why in NOT_FETCHED_SYMBOLS:
        skipped.append({"name": name, "kind": kind, "reason": why})
    return sorted(out, key=lambda e: e["id"])


def _fetch_sanson(dry: bool, force: bool, skipped: List[dict], dl_dir: str, today: str) -> Optional[dict]:
    """itch.io free download: page -> csrf_token -> POST /file/<upload id> -> a 60 s signed URL."""
    title = "Extracted 1688 Map Images (Sanson)"
    s = _Session()
    drop = _drop_file("sanson-1688.zip", "extracted-1688-map-images.zip")
    try:
        page = s.get(ITCH_SANSON).decode("utf-8", errors="replace")
    except Exception as exc:
        if not drop:
            skipped.append({"name": title, "kind": "symbols", "reason": f"itch.io page not readable ({exc}); download 'Images (black on transparent)' "
                            f"from {ITCH_SANSON} into bank/symbols/_drop/sanson-1688.zip"})
            return None
        page = ""
    text = _page_text(page)
    quote = _quote(text, "public domain")
    if not quote:
        skipped.append({"name": title, "kind": "symbols", "reason": f"{ITCH_SANSON} does not state public domain"})
        log("  SKIP page does not state public domain")
        return None
    m = re.search(r'data-upload_id="(\d+)"[^>]*>.*?<strong title="([^"]*black on transparent[^"]*)"', page, re.S | re.I)
    upload_id = m.group(1) if m else None
    if not m:
        # Layout: the button precedes its name; find the name, then the nearest preceding upload id.
        n = re.search(r'title="Images \(black on transparent\)"', page)
        ids = list(re.finditer(r'data-upload_id="(\d+)"', page[:n.start()])) if n else []
        upload_id = ids[-1].group(1) if ids else None
    if dry:
        log(f"  would fetch upload {upload_id} (black on transparent); licence: {quote}")
        return None
    zip_path = drop or os.path.join(dl_dir, "sanson-1688", "sanson-1688-black.zip")
    if force or not os.path.isfile(zip_path):
        if not upload_id:
            skipped.append({"name": title, "kind": "symbols", "reason": "itch.io page layout changed (no 'black on transparent' upload)"})
            return None
        csrf = re.search(r'name="csrf_token" value="([^"]+)"|name="csrf_token"\s+content="([^"]+)"', page)
        token = (csrf.group(1) or csrf.group(2)) if csrf else ""
        body = urllib.parse.urlencode({"csrf_token": token}).encode()
        try:
            info = json.loads(s.get(f"{ITCH_SANSON}/file/{upload_id}?source=view_game&as_props=1&after_download_lightbox=true",
                                    data=body, headers={"Referer": ITCH_SANSON, "X-Requested-With": "XMLHttpRequest"}))
            url = info["url"]
        except Exception as exc:
            skipped.append({"name": title, "kind": "symbols", "reason": f"itch.io download flow failed ({exc}); download 'Images (black on "
                            f"transparent)' from {ITCH_SANSON} into bank/symbols/_drop/sanson-1688.zip"})
            return None
        log("  downloading upload %s" % upload_id)
        os.makedirs(os.path.dirname(zip_path), exist_ok=True)
        write_atomic(zip_path, s.get(url, timeout=300))
    folder = os.path.join(SYMBOLS, "sanson-1688", "sanson-1688")
    files, _lt, lic_files, notes = _ingest_zip(zip_path, folder)
    if not files:
        skipped.append({"name": title, "kind": "symbols", "reason": "no images in the download"})
        return None
    log(f"  ok {len(files)} files")
    return _set_entry("sanson-1688", "sanson-1688", title, theme="cartography", style="pd-engraving", page_url=ITCH_SANSON,
                      source_url=f"{ITCH_SANSON} (upload {upload_id}, 'Images (black on transparent)')", format="png",
                      licence="PDM-1.0", licence_checked=today, licence_where=ITCH_SANSON, licence_quote=quote,
                      attribution="Extracted by Zarkonnen from Nicolas Sanson's 1688 map of Germany - public domain, credit not required",
                      folder=rel(folder), licence_files=lic_files, files=dict(sorted(files.items())),
                      notes=notes[:20] if notes else None, zip_sha256=sha256_file(zip_path))


def _fetch_kenney(pack: str, title: str, member_re: str, dry: bool, force: bool, skipped: List[dict], dl_dir: str, today: str) -> Optional[dict]:
    """kenney.nl: page (states CC0) -> /download-link/<hex id> (needs the page as Referer) -> zip
    whose License.txt must state CC0."""
    page_url = f"https://kenney.nl/assets/{pack}"
    s = _Session()
    drop = _drop_file(f"kenney_{pack}.zip", f"kenney-{pack}.zip")
    try:
        page = s.get(page_url).decode("utf-8", errors="replace")
    except Exception as exc:
        skipped.append({"name": title, "kind": "symbols", "reason": f"page not readable: {exc}"})
        return None
    page_quote = _quote(_page_text(page), "License Creative Commons CC0", width=8)
    m = re.search(r"data-download-id='([0-9a-f]+)'", page)
    if dry:
        log(f"  {pack:20s} would fetch (download id {m.group(1) if m else '?'}); page: {page_quote}")
        return None
    zip_path = drop or os.path.join(dl_dir, "kenney", f"kenney_{pack}.zip")
    if force or not os.path.isfile(zip_path):
        if not m:
            skipped.append({"name": title, "kind": "symbols", "reason": f"no download id on {page_url}; download it by hand into bank/symbols/_drop/kenney_{pack}.zip"})
            return None
        try:
            info = json.loads(s.get(f"https://kenney.nl/download-link/{m.group(1)}", headers={"Referer": page_url}))
            url = info["url"]
        except Exception as exc:
            skipped.append({"name": title, "kind": "symbols", "reason": f"download link failed ({exc}); download it by hand into bank/symbols/_drop/kenney_{pack}.zip"})
            return None
        log(f"  {pack:20s} downloading")
        os.makedirs(os.path.dirname(zip_path), exist_ok=True)
        write_atomic(zip_path, s.get(url, timeout=300))
    folder = os.path.join(SYMBOLS, "kenney", pack)
    files, lic_texts, lic_files, notes = _ingest_zip(zip_path, folder, member_re=member_re)
    quote = next((q for t in lic_texts for q in [_quote(_page_text(t), "Creative Commons Zero") or _quote(_page_text(t), "CC0")] if q), None)
    if not quote:
        skipped.append({"name": title, "kind": "symbols", "reason": "License.txt in the zip does not state CC0"})
        log(f"  {pack:20s} SKIP License.txt does not state CC0")
        return None
    log(f"  {pack:20s} ok {len(files)} files")
    return _set_entry("kenney", pack, title, theme="kenney", style="kenney-ink", page_url=page_url,
                      source_url=page_url + " (download button)", format="png", licence="CC0-1.0", licence_checked=today,
                      licence_where="License.txt in the zip + " + page_url, licence_quote=quote, licence_quote_page=page_quote,
                      attribution="Kenney (www.kenney.nl) - CC0, credit not required", folder=rel(folder),
                      licence_files=lic_files, files=dict(sorted(files.items())), notes=notes[:20] if notes else None,
                      zip_sha256=sha256_file(zip_path))


# ------------------------------------------------------------------------------ manifest / credits


def write_credits(m: dict) -> None:
    lines = [
        "# Asset bank credits",
        "",
        "Fetched by `Database/Maintainance/scripts/fetch_asset_bank.py`; the files themselves are git-ignored",
        "(`Database/Maintainance/assets/editor/bank/`). Every entry's licence was checked while fetching;",
        "`manifest.json` has the source URL and sha256 of each file.",
        "",
        "## Fonts (SIL Open Font License 1.1 / Apache 2.0, via google/fonts)",
        "",
        "| Font | Class | Licence | Copyright |",
        "|---|---|---|---|",
    ]
    for f in m.get("fonts", []):
        lines.append(f"| {f['name']} | {f['styleClass']} | {f['licence']} | {f.get('attribution', '').replace('|', '/')} |")
    icons = m.get("icons")
    if icons:
        lines += ["", f"## Icons - {icons['name']} ({len(icons['icons'])} icons)", "",
                  "CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/) unless marked CC0.",
                  "Credit line for maps that use them: \"Icons made by {author}, https://game-icons.net\".", "",
                  "| Author | Icons | Licence | Link |", "|---|---|---|---|"]
        for a in icons["authors"].values():
            lines.append(f"| {a['name']} | {a['count']} | {a['licence']} | {a.get('url') or ''} |")
    if m.get("textures"):
        lines += ["", "## Textures (CC0 1.0 - no credit required, given anyway)", "", "| Texture | Source | Credit |", "|---|---|---|"]
        for t in m["textures"]:
            lines.append(f"| {t['title']} | {t['source']} | {t['attribution']} |")
    if m.get("symbols"):
        lines += ["", "## Map symbols (atlas Ink style: CC0 / public domain)", "",
                  "Seeded as stamps by `seed_symbol_bank.py`. CC0 and public-domain sets need no credit; it is given anyway.", "",
                  "| Set | Source | Style | Files | Licence | Credit | Link |", "|---|---|---|---|---|---|---|"]
        for e in m["symbols"]:
            lines.append(f"| {e['name']} | {e['source']} | {e.get('style', '')} | {len(e.get('files') or {})} | {e['licence']} | "
                         f"{(e.get('attribution') or '').replace('|', '/')} | {e.get('page_url', '')} |")
        quotes = {}
        for e in m["symbols"]:
            if e.get("licence_quote"):
                quotes.setdefault(e["source"], (e["licence_quote"], e.get("licence_where", ""), e.get("licence_checked", "")))
        if quotes:
            lines += ["", "Licence statements as read while fetching:", ""]
            for src, (q, where, when) in sorted(quotes.items()):
                lines.append(f"- **{src}** ({when}, {where}): \"{q}\"")
    if m.get("skipped"):
        lines += ["", "## Skipped", "", "| Item | Kind | Reason |", "|---|---|---|"]
        for s in m["skipped"]:
            lines.append(f"| {s['name']} | {s['kind']} | {s['reason']} |")
    os.makedirs(MANIFEST_DIR, exist_ok=True)
    with open(CREDITS, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines) + "\n")


def save_manifest(m: dict) -> None:
    os.makedirs(MANIFEST_DIR, exist_ok=True)
    tmp = MANIFEST + ".part"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(m, f, indent=1, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, MANIFEST)


# ------------------------------------------------------------------------------ self-test


def self_test(manifest: Optional[dict] = None, *, bank_root: Optional[str] = None, check_client: bool = True) -> List[str]:
    """Problems with the manifest (empty = OK): every entry has a free licence, attribution, a source
    URL and a sha256; every file present on disk matches its sha256; the client's static lists agree
    with it. Offline - never touches the network."""
    m = manifest if manifest is not None else load_manifest()
    root = bank_root or BANK
    problems: List[str] = []
    if not m:
        return ["manifest.json missing or unreadable - run the fetch first"]

    def need(entry: dict, label: str, *keys: str) -> None:
        for k in keys:
            if not entry.get(k):
                problems.append(f"{label}: missing {k}")
        lic = entry.get("licence")
        if lic and lic not in FREE_LICENCES:
            problems.append(f"{label}: licence {lic!r} is not one of {FREE_LICENCES}")

    def check_file(label: str, relpath: Optional[str], sha: Optional[str]) -> None:
        if not relpath or not sha:
            return
        full = os.path.join(root, *relpath.split("/"))
        if not os.path.isfile(full):
            problems.append(f"{label}: {relpath} not on disk (run the fetch)")
        elif sha256_file(full) != sha:
            problems.append(f"{label}: {relpath} sha256 mismatch")

    for f in m.get("fonts", []):
        label = f"font {f.get('name')}"
        need(f, label, "id", "name", "source_url", "licence", "attribution", "file", "sha256", "styleClass")
        if f.get("styleClass") not in STYLE_CLASSES:
            problems.append(f"{label}: bad styleClass {f.get('styleClass')!r}")
        if f.get("id") in {font_id(w) for w in WD_FONTS}:
            problems.append(f"{label}: duplicates a Wonderdraft font")
        check_file(label, f.get("file"), f.get("sha256"))
        check_file(label + " licence", f.get("licence_file"), f.get("licence_sha256"))
    icons = m.get("icons")
    if icons:
        need(icons, "icons", "source_url", "licence", "attribution", "authors", "icons")
        for slug, a in (icons.get("authors") or {}).items():
            if not a.get("name"):
                problems.append(f"icons author {slug}: no attribution name")
            if a.get("licence") not in FREE_LICENCES:
                problems.append(f"icons author {slug}: licence {a.get('licence')!r}")
        authors = icons.get("authors") or {}
        for key, sha in (icons.get("icons") or {}).items():
            if key.split("/")[0] not in authors:
                problems.append(f"icon {key}: author has no attribution")
            if len(problems) < 200:
                check_file(f"icon {key}", f"icons/game-icons/{key}.svg", sha)
        check_file("icons licence", icons.get("licence_file"), icons.get("licence_sha256"))
    for t in m.get("textures", []):
        label = f"texture {t.get('name')}"
        need(t, label, "name", "source_url", "licence", "attribution", "file", "sha256", "flat")
        if t.get("licence") != "CC0-1.0":
            problems.append(f"{label}: textures must be CC0")
        check_file(label, t.get("file"), t.get("sha256"))
    for e in m.get("symbols", []):
        label = f"symbols {e.get('id')}"
        need(e, label, "id", "source", "name", "style", "page_url", "source_url", "licence", "licence_quote",
             "licence_checked", "attribution", "folder", "files")
        for r, sha in list((e.get("files") or {}).items()):
            if len(problems) < 200:
                check_file(f"{label} {r}", f"{e.get('folder')}/{r}", sha)
    if check_client:
        problems += client_consistency(m)
    return problems


def client_consistency(m: dict) -> List[str]:
    """The client keeps static copies of the bank's font and material lists (bankFonts.ts,
    bankMaterials.ts) so layout and material lookups stay synchronous; they must match."""
    problems: List[str] = []
    try:
        ts_fonts = open(CLIENT_FONTS_TS, encoding="utf-8").read()
        listed = dict(re.findall(r"family:\s*'([^']+)',\s*styleClass:\s*'([a-z]+)'", ts_fonts))
        for f in m.get("fonts", []):
            if listed.get(f["name"]) != f["styleClass"]:
                problems.append(f"bankFonts.ts: {f['name']} missing or class differs (manifest {f['styleClass']})")
        extra = set(listed) - {f["name"] for f in m.get("fonts", [])}
        for name in sorted(extra):
            problems.append(f"bankFonts.ts lists {name}, which the manifest doesn't have")
    except OSError:
        problems.append(f"{CLIENT_FONTS_TS} missing")
    try:
        ts_mats = open(CLIENT_MATERIALS_TS, encoding="utf-8").read()
        names = set(re.findall(r"bank\('([a-z0-9-]+)'", ts_mats))
        want = {t["name"] for t in m.get("textures", [])}
        for n in sorted(want - names):
            problems.append(f"bankMaterials.ts: texture {n} not listed")
        for n in sorted(names - want):
            problems.append(f"bankMaterials.ts lists {n}, which the manifest doesn't have")
    except OSError:
        problems.append(f"{CLIENT_MATERIALS_TS} missing")
    return problems


# ------------------------------------------------------------------------------ main


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", choices=("fonts", "icons", "textures", "symbols"), action="append", help="fetch only this kind (repeatable)")
    ap.add_argument("--symbols-source", choices=("kma", "sanson-1688", "kenney", "wuggy"), action="append",
                    help="with --only symbols: only these symbol sources (repeatable; the others' entries are kept)")
    ap.add_argument("--dry-run", action="store_true", help="resolve sources and licences, download nothing, write nothing")
    ap.add_argument("--force", action="store_true", help="re-download even what is already on disk")
    ap.add_argument("--self-test", action="store_true", help="validate manifest.json against the files on disk (offline)")
    a = ap.parse_args(argv)
    if a.self_test:
        problems = self_test()
        for p in problems[:100]:
            print("  ! " + p)
        m = load_manifest()
        print(f"self-test: {len(m.get('fonts', []))} fonts, {len((m.get('icons') or {}).get('icons', {}))} icons, "
              f"{len(m.get('textures', []))} textures, {sum(len(e.get('files') or {}) for e in m.get('symbols', []))} symbol files - "
              f"{'OK' if not problems else f'{len(problems)} problem(s)'}")
        return 0 if not problems else 1
    kinds = a.only or ["fonts", "icons", "textures", "symbols"]
    old = load_manifest()
    m = dict(old) if old else {}
    m.setdefault("version", 1)
    # Keep the skipped records of kinds this run doesn't refetch.
    refetched = {{"fonts": "font", "icons": "icons", "textures": "texture", "symbols": "symbols"}[k] for k in kinds}
    skipped = [s for s in old.get("skipped", []) if s.get("kind") not in refetched]
    started = time.time()
    if "fonts" in kinds:
        fonts = fetch_fonts(old, a.dry_run, a.force, skipped)
        if not a.dry_run:
            m["fonts"] = fonts
    if "icons" in kinds:
        icons = fetch_icons(old, a.dry_run, a.force, skipped)
        if not a.dry_run and icons is not None:
            m["icons"] = icons
    if "textures" in kinds:
        tex = fetch_textures(old, a.dry_run, a.force, skipped)
        if not a.dry_run:
            m["textures"] = tex
    if "symbols" in kinds:
        sym = fetch_symbols(old, a.dry_run, a.force, skipped, a.symbols_source)
        if not a.dry_run:
            m["symbols"] = sym
    m["skipped"] = skipped
    if a.dry_run:
        log(f"dry run: nothing written ({len(skipped)} skipped)")
        return 0
    m["updated"] = _dt.date.today().isoformat()
    save_manifest(m)
    write_credits(m)
    size = 0
    for dirpath, _d, files in os.walk(BANK):
        if "_cache" in dirpath or "_downloads" in dirpath:
            continue
        size += sum(os.path.getsize(os.path.join(dirpath, f)) for f in files)
    log(f"done in {time.time() - started:.0f}s: {len(m.get('fonts', []))} fonts, {len((m.get('icons') or {}).get('icons', {}))} icons, "
        f"{len(m.get('textures', []))} textures, {sum(len(e.get('files') or {}) for e in m.get('symbols', []))} symbol files "
        f"in {len(m.get('symbols', []))} sets, {size / 1e6:.1f} MB on disk; {len(skipped)} skipped")
    for s in skipped:
        log(f"  skipped {s['kind']}: {s['name']} - {s['reason']}")
    problems = self_test(m, check_client=False)
    if problems:
        log(f"self-test: {len(problems)} problem(s)")
        for p in problems[:30]:
            log("  ! " + p)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
