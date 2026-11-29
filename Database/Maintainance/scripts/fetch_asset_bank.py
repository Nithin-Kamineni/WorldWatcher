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

Output (git-ignored):   Database/Maintainance/assets/editor/bank/{fonts,icons,textures}/...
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
        [--only fonts|icons|textures] [--dry-run] [--self-test] [--force]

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
FREE_LICENCES = ("OFL-1.1", "Apache-2.0", "CC-BY-3.0", "CC0-1.0")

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
    ap.add_argument("--only", choices=("fonts", "icons", "textures"), action="append", help="fetch only this kind (repeatable)")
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
              f"{len(m.get('textures', []))} textures - {'OK' if not problems else f'{len(problems)} problem(s)'}")
        return 0 if not problems else 1
    kinds = a.only or ["fonts", "icons", "textures"]
    old = load_manifest()
    m = dict(old) if old else {}
    m.setdefault("version", 1)
    # Keep the skipped records of kinds this run doesn't refetch.
    refetched = {{"fonts": "font", "icons": "icons", "textures": "texture"}[k] for k in kinds}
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
        f"{len(m.get('textures', []))} textures, {size / 1e6:.1f} MB on disk; {len(skipped)} skipped")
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
