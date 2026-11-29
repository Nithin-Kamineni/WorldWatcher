"""Label fonts for the map editor (Phase 6): MTSDF atlases of Wonderdraft's 15 fonts + the default.

Built offline by ``Database/Maintainance/scripts/build_label_fonts.py`` (msdf-atlas-gen) into
``<assets>/editor/fonts/<fontId>.json|.png``. The fonts come from the git-ignored Wonderdraft
extraction, so they are served from disk on demand and never bundled into the client.

No database. The requested name is matched against the directory listing (never joined
blindly), so nothing outside the fonts folder can be reached.
"""
import os
import re

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from app.core.config import settings

router = APIRouter(prefix="/editor-fonts", tags=["editor"])

_ID = re.compile(r"^[a-z0-9-]+$")
_MEDIA = {"json": "application/json", "png": "image/png"}


def _font_dir() -> str:
    return os.path.join(os.path.abspath(settings.assets_dir), "editor", "fonts")


def _ids() -> list[str]:
    """Font ids with BOTH a .json and a .png on disk."""
    folder = _font_dir()
    if not os.path.isdir(folder):
        return []
    files = set(os.listdir(folder))
    return sorted(f[:-5] for f in files if f.endswith(".json") and _ID.match(f[:-5]) and f"{f[:-5]}.png" in files)


@router.get("")
async def list_fonts() -> dict[str, list[str]]:
    """Every built label font on this machine (empty when build_label_fonts.py hasn't run)."""
    return {"fonts": _ids()}


@router.get("/{filename}")
async def get_font_file(filename: str):
    stem, dot, ext = filename.rpartition(".")
    if not dot or ext not in _MEDIA or stem not in _ids():
        raise HTTPException(status_code=404, detail=f"No label font file {filename!r} (has build_label_fonts.py run?)")
    full = os.path.join(_font_dir(), f"{stem}.{ext}")
    # A rebuild rewrites the files under the same name, so revalidate after an hour, not a day.
    return FileResponse(full, media_type=_MEDIA[ext], headers={"Cache-Control": "public, max-age=3600"})
