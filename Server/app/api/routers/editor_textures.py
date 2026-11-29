"""Theme textures for the map editor (Phase 2: water / ground textures and coastline patterns).

The editor's themes (Client/src/editor/core/theme) name their textures the way Wonderdraft does -
"Paper", "Feudal", "water_hatch" - and the client asks for them here by that name. The files are
the Phase 0A extraction under ``<assets>/editor/wonderdraft/png/textures/<kind>/<name>.png``.
That art is git-ignored and for personal use, so it is served from disk on demand and never
bundled into the client.

No database: a theme must draw even where seed_editor_assets.py has not been run, and the name
is matched against the directory listing (never joined blindly), so nothing outside the three
folders can be reached.
"""
import os

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from app.core.config import settings

router = APIRouter(prefix="/editor-textures", tags=["editor"])

# paths / borders (Phase 5): Wonderdraft's 10 path-style strips and 4 territory border strips.
KINDS = ("water", "ground", "patterns", "paths", "borders")


def _texture_dir(kind: str) -> str:
    return os.path.join(os.path.abspath(settings.assets_dir), "editor", "wonderdraft", "png", "textures", kind)


def _names(kind: str) -> list[str]:
    folder = _texture_dir(kind)
    if not os.path.isdir(folder):
        return []
    return sorted(f[:-4] for f in os.listdir(folder) if f.lower().endswith(".png"))


@router.get("")
async def list_textures() -> dict[str, list[str]]:
    """Every theme texture on this machine, by kind (empty lists when the art isn't extracted)."""
    return {kind: _names(kind) for kind in KINDS}


@router.get("/{kind}/{name}")
async def get_texture(kind: str, name: str):
    if kind not in KINDS:
        raise HTTPException(status_code=404, detail=f"Unknown texture kind {kind!r}")
    if name not in _names(kind):
        raise HTTPException(status_code=404, detail=f"No {kind} texture named {name!r} (is the Wonderdraft art extracted?)")
    full = os.path.join(_texture_dir(kind), f"{name}.png")
    # The art never changes under a name, so let the browser keep it for a day.
    return FileResponse(full, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})
