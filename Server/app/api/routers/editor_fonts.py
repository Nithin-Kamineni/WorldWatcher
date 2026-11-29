"""Label fonts for the map editor (Phase 6): MTSDF atlases of Wonderdraft's 15 fonts + the default,
plus (Phase 8) the asset bank's ~40 open-licence fonts.

Built offline by ``Database/Maintainance/scripts/build_label_fonts.py`` (msdf-atlas-gen) into
``<assets>/editor/fonts/<fontId>.json|.png``, with ``index.json`` listing each font's family, group
(``wonderdraft`` | ``bank``), style class and source file. The fonts come from git-ignored folders
(the Wonderdraft extraction, ``scripts/fetch_asset_bank.py``), so they are served from disk on
demand and never bundled into the client.

``GET /editor-fonts/{fontId}.ttf`` serves the font file itself, so the font picker can show each
family in its own face (CSS ``FontFace``); only a source recorded in ``index.json`` and lying inside
``<assets>/editor`` is ever served.

No database. The requested name is matched against the directory listing (never joined
blindly), so nothing outside the fonts folder can be reached.
"""
import json
import os
import re
from typing import Any, Optional

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from app.core.config import settings

router = APIRouter(prefix="/editor-fonts", tags=["editor"])

_ID = re.compile(r"^[a-z0-9-]+$")
_MEDIA = {"json": "application/json", "png": "image/png"}
_FONT_MEDIA = {".ttf": "font/ttf", ".otf": "font/otf"}
STYLE_CLASSES = ("serif", "sans", "script", "blackletter", "display", "handwritten")


def _editor_dir() -> str:
    return os.path.join(os.path.abspath(settings.assets_dir), "editor")


def _font_dir() -> str:
    return os.path.join(_editor_dir(), "fonts")


def _ids() -> list[str]:
    """Font ids with BOTH a .json and a .png on disk."""
    folder = _font_dir()
    if not os.path.isdir(folder):
        return []
    files = set(os.listdir(folder))
    return sorted(f[:-5] for f in files if f.endswith(".json") and _ID.match(f[:-5]) and f"{f[:-5]}.png" in files)


def _index() -> dict[str, dict[str, Any]]:
    """index.json's entries by id ({} when it is missing or from before Phase 8)."""
    try:
        with open(os.path.join(_font_dir(), "index.json"), encoding="utf-8") as f:
            fonts = json.load(f).get("fonts", [])
    except (OSError, ValueError, AttributeError):
        return {}
    return {str(e["id"]): e for e in fonts if isinstance(e, dict) and isinstance(e.get("id"), str)}


def _detail(fid: str, entry: Optional[dict]) -> dict[str, Any]:
    entry = entry or {}
    # Before Phase 8 index.json had no groups: every font was a Wonderdraft one.
    group = "fallback" if fid == "default" else entry.get("group") if entry.get("group") in ("wonderdraft", "bank") else "wonderdraft"
    style = entry.get("styleClass") if entry.get("styleClass") in STYLE_CLASSES else None
    return {
        "id": fid,
        "family": entry.get("family") or fid,
        "group": group,
        "styleClass": style,
        "preview": _source(fid, entry) is not None,
    }


def _source(fid: str, entry: Optional[dict]) -> Optional[str]:
    """The font file behind an atlas, if index.json names one inside <assets>/editor."""
    src = (entry or {}).get("source")
    if not isinstance(src, str) or not src:
        return None
    root = os.path.realpath(_editor_dir())
    full = os.path.realpath(os.path.join(root, *src.replace("\\", "/").split("/")))
    if not full.startswith(root + os.sep) or os.path.splitext(full)[1].lower() not in _FONT_MEDIA:
        return None
    return full if os.path.isfile(full) else None


@router.get("")
async def list_fonts() -> dict[str, list]:
    """Every built label font on this machine (empty when build_label_fonts.py hasn't run).

    ``fonts`` is the id list (Phase 6); ``details`` adds family, group (``wonderdraft`` | ``bank`` |
    ``fallback``), style class and whether a preview face (``.ttf``) is available."""
    ids = _ids()
    index = _index()
    return {"fonts": ids, "details": [_detail(fid, index.get(fid)) for fid in ids]}


@router.get("/{filename}")
async def get_font_file(filename: str):
    stem, dot, ext = filename.rpartition(".")
    if dot and ext == "ttf" and stem in _ids():
        full = _source(stem, _index().get(stem))
        if full:
            return FileResponse(full, media_type=_FONT_MEDIA[os.path.splitext(full)[1].lower()],
                                headers={"Cache-Control": "public, max-age=86400"})
    if not dot or ext not in _MEDIA or stem not in _ids():
        raise HTTPException(status_code=404, detail=f"No label font file {filename!r} (has build_label_fonts.py run?)")
    full = os.path.join(_font_dir(), f"{stem}.{ext}")
    # A rebuild rewrites the files under the same name, so revalidate after an hour, not a day.
    return FileResponse(full, media_type=_MEDIA[ext], headers={"Cache-Control": "public, max-age=3600"})
