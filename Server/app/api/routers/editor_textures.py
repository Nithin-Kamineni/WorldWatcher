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
import json
import os
from typing import Dict, Optional, Tuple

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from app.core.config import settings

router = APIRouter(prefix="/editor-textures", tags=["editor"])

# paths / borders (Phase 5): Wonderdraft's 10 path-style strips and 4 territory border strips.
# frames / boxes (Phase 6): the 9-patch map frames and text boxes / cartouches.
KINDS = ("water", "ground", "patterns", "paths", "borders", "frames", "boxes")
# Kinds that are 9-patches: their margins are in ``raw/textures/<kind>/.wonderdraft_9patch``.
NINE_PATCH_KINDS = ("frames", "boxes")


def _texture_dir(kind: str) -> str:
    return os.path.join(os.path.abspath(settings.assets_dir), "editor", "wonderdraft", "png", "textures", kind)


def _names(kind: str) -> list[str]:
    folder = _texture_dir(kind)
    if not os.path.isdir(folder):
        return []
    return sorted(f[:-4] for f in os.listdir(folder) if f.lower().endswith(".png"))


# Phase 8: the asset bank's CC0 textures (scripts/fetch_asset_bank.py), 2K JPEGs in
# ``<assets>/editor/bank/textures/<name>.jpg`` with 128 px previews in ``_thumbs/``. The client
# registers them as splat materials ``bank:<name>`` and as the themes' ground / water fallback.
BANK_KIND = "bank"


def _bank_dir() -> str:
    return os.path.join(os.path.abspath(settings.assets_dir), "editor", "bank", "textures")


def _bank_names() -> list[str]:
    folder = _bank_dir()
    if not os.path.isdir(folder):
        return []
    return sorted(f[:-4] for f in os.listdir(folder) if f.lower().endswith(".jpg") and not f.endswith(".part"))


@router.get("")
async def list_textures() -> dict[str, list[str]]:
    """Every theme texture on this machine, by kind (empty lists when the art isn't extracted)."""
    return {**{kind: _names(kind) for kind in KINDS}, BANK_KIND: _bank_names()}


@router.get("/bank/{name}/thumb")
async def get_bank_texture_thumb(name: str):
    """The 128 px preview of an asset-bank texture (the material picker's swatch)."""
    if name not in _bank_names() or not os.path.isfile(os.path.join(_bank_dir(), "_thumbs", f"{name}.jpg")):
        raise HTTPException(status_code=404, detail=f"No bank texture preview {name!r}")
    return FileResponse(os.path.join(_bank_dir(), "_thumbs", f"{name}.jpg"), media_type="image/jpeg",
                        headers={"Cache-Control": "public, max-age=86400"})


PNG_SIGNATURE = bytes([137, 80, 78, 71, 13, 10, 26, 10])


def _png_size(path: str) -> Optional[Tuple[int, int]]:
    """Width / height from a PNG's IHDR (no image library needed)."""
    try:
        with open(path, "rb") as f:
            head = f.read(24)
    except OSError:
        return None
    if len(head) < 24 or head[:8] != PNG_SIGNATURE:
        return None
    return int.from_bytes(head[16:20], "big"), int.from_bytes(head[20:24], "big")


@router.get("/{kind}/_meta")
async def nine_patch_meta(kind: str) -> Dict[str, dict]:
    """The 9-patch margins (px of the texture) and texture size of every frame / box, by name:
    ``{name: {name: "Celtic Dotted", margin: {top, bottom, left, right}, width, height}}``.
    Only names whose PNG is extracted are listed."""
    if kind not in NINE_PATCH_KINDS:
        raise HTTPException(status_code=404, detail=f"{kind!r} textures are not 9-patches")
    meta_path = os.path.join(os.path.abspath(settings.assets_dir), "editor", "wonderdraft", "raw", "textures", kind, ".wonderdraft_9patch")
    try:
        with open(meta_path, encoding="utf-8") as f:
            raw = json.load(f)
    except (OSError, ValueError):
        raw = {}
    out: Dict[str, dict] = {}
    for name in _names(kind):
        entry = raw.get(name) if isinstance(raw, dict) else None
        size = _png_size(os.path.join(_texture_dir(kind), f"{name}.png"))
        if not isinstance(entry, dict) or size is None:
            continue
        m = entry.get("margin") or {}
        out[name] = {
            "name": entry.get("name", name),
            "margin": {k: int(m.get(k, 0)) for k in ("top", "bottom", "left", "right")},
            "width": size[0],
            "height": size[1],
        }
    return out


#: ED2L 2 (low-res first): `?small=1` serves a 1/8 size copy (a 2048² texture -> 256², ~50 kB)
#: that draws while the original downloads and decodes. Cached on disk beside nothing else.
SMALL_DIVISOR = 8
SMALL_KINDS = ("water", "ground", "patterns")


def _small_path(kind: str, name: str) -> str:
    return os.path.join(os.path.abspath(settings.assets_dir), "editor", "_texture_small", kind, f"{name}.png")


def _make_small(src: str, dst: str) -> Tuple[int, int]:
    """Write the 1/8 copy (alpha kept: the shaders read it as data); returns the FULL size."""
    import cv2

    img = cv2.imread(src, cv2.IMREAD_UNCHANGED)
    if img is None:
        raise HTTPException(status_code=500, detail="Texture does not decode")
    h, w = img.shape[:2]
    small = cv2.resize(img, (max(1, w // SMALL_DIVISOR), max(1, h // SMALL_DIVISOR)), interpolation=cv2.INTER_AREA)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    tmp = f"{dst}.{os.getpid()}.tmp.png"
    cv2.imwrite(tmp, small)
    os.replace(tmp, dst)
    return w, h


@router.get("/{kind}/{name}")
async def get_texture(kind: str, name: str, small: bool = False):
    if small and kind in SMALL_KINDS and name in _names(kind):
        from starlette.concurrency import run_in_threadpool

        full = os.path.join(_texture_dir(kind), f"{name}.png")
        dst = _small_path(kind, name)
        size = _png_size(full)
        if not os.path.isfile(dst) or os.path.getmtime(dst) < os.path.getmtime(full):
            size = await run_in_threadpool(_make_small, full, dst)
        headers = {"Cache-Control": "public, max-age=86400"}
        if size:
            # The renderer samples the small copy as if it were the original (uTexInfo), so the
            # tiling scale does not jump when the original lands.
            headers["X-Full-Size"] = f"{size[0]}x{size[1]}"
            headers["Access-Control-Expose-Headers"] = "X-Full-Size"
        return FileResponse(dst, media_type="image/png", headers=headers)
    if kind == BANK_KIND:
        if name not in _bank_names():
            raise HTTPException(status_code=404, detail=f"No bank texture named {name!r} (has fetch_asset_bank.py run?)")
        return FileResponse(os.path.join(_bank_dir(), f"{name}.jpg"), media_type="image/jpeg",
                            headers={"Cache-Control": "public, max-age=86400"})
    if kind not in KINDS:
        raise HTTPException(status_code=404, detail=f"Unknown texture kind {kind!r}")
    if name not in _names(kind):
        raise HTTPException(status_code=404, detail=f"No {kind} texture named {name!r} (is the Wonderdraft art extracted?)")
    full = os.path.join(_texture_dir(kind), f"{name}.png")
    # The art never changes under a name, so let the browser keep it for a day.
    return FileResponse(full, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})
