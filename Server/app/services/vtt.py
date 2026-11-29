"""Universal VTT (`.dd2vtt`) files - the backend half (Phase 7, Plan/03 §14; routers/vtt.py).

The format is Dungeondraft's export, read by Foundry's Universal Battlemap Importer, Arkenforge,
and others: one JSON object whose `image` is the whole map as base64, with walls, doors and lights
in GRID units. The browser builds everything except the picture
(`Client/src/editor/core/battle/dd2vtt.ts`, pure and unit-tested). The server handles the image
because it already holds the stitched export PNG on disk and an 8K base64 string is no fun in a tab.

* **Export** - `write_dd2vtt`: the export job's PNG, resized to the DM's px per grid (VTTs choke on
  8K), PNG-encoded, base64'd and spliced into the client's JSON. The file is written to
  `<assets>/_vtt/<id>.dd2vtt` and served once by id, so it never passes through the browser's heap.
  Files older than `FILE_TTL_S` are swept on the next export.
* **Import** - `split_dd2vtt`: parse the upload, pull the image out and return the rest. The image
  becomes an `editor_assets` row (source `custom`, kind `map-image`, so the stamp browser never
  lists it) that the new battlemap places as one locked stamp spanning the canvas.

Pure apart from the file system; `tests/test_vtt.py`.
"""
from __future__ import annotations

import base64
import binascii
import json
import os
import re
import time
import uuid
from typing import Any, Optional

import numpy as np

from app.core.config import settings

FILE_TTL_S = 3600
#: The imported picture is one stamp texture: keep it inside every GPU's max texture size.
IMPORT_MAX_SIDE = 8192
#: An upload over this is refused before it is parsed.
IMPORT_MAX_MB = 400
_ID = re.compile(r"^[0-9a-f]{32}$")


class VttError(ValueError):
    """A file that is not a usable Universal VTT map (-> HTTP 400 / 415)."""


# ------------------------------------------------------------------------------ files on disk

def vtt_root() -> str:
    return os.path.join(os.path.abspath(settings.assets_dir), "_vtt")


def file_path(file_id: str) -> Optional[str]:
    if not _ID.match(file_id or ""):
        return None
    full = os.path.join(vtt_root(), f"{file_id}.dd2vtt")
    return full if os.path.isfile(full) else None


def _sweep(now: float) -> None:
    root = vtt_root()
    try:
        names = os.listdir(root)
    except FileNotFoundError:
        return
    for n in names:
        full = os.path.join(root, n)
        try:
            if now - os.path.getmtime(full) > FILE_TTL_S:
                os.remove(full)
        except OSError:
            pass


# ------------------------------------------------------------------------------ export

def _read_image(path: str) -> np.ndarray:
    import cv2

    data = np.fromfile(path, dtype=np.uint8)  # copes with non-ASCII paths on Windows
    img = cv2.imdecode(data, cv2.IMREAD_UNCHANGED)
    if img is None:
        raise VttError("The rendered map does not decode")
    if img.ndim == 2:
        img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    return img


def resized_png(src_path: str, width: int, height: int) -> bytes:
    """The export PNG at width x height (area filter when shrinking), as PNG bytes. An opaque
    image drops its alpha channel (a third smaller)."""
    import cv2

    from app.services import png_encode

    img = _read_image(src_path)
    h, w = img.shape[:2]
    if (w, h) != (width, height):
        interp = cv2.INTER_AREA if width < w else cv2.INTER_CUBIC
        img = cv2.resize(img, (width, height), interpolation=interp)
    if img.shape[2] == 4 and int(img[..., 3].min()) == 255:
        img = np.ascontiguousarray(img[..., :3])
    return png_encode.encode_png(np.ascontiguousarray(img), bgr=True, level=6)


def write_dd2vtt(document: dict[str, Any], png: bytes) -> tuple[str, int]:
    """Write `document` with `image` = base64(png) to a new file; returns (file id, bytes).

    The JSON is streamed: the image is written in base64 slices, never one giant string beside
    the document's own copy."""
    doc = {k: v for k, v in document.items() if k != "image"}
    head = json.dumps(doc, separators=(",", ":"), allow_nan=False)
    if not head.endswith("}"):
        raise VttError("document must be a JSON object")
    os.makedirs(vtt_root(), exist_ok=True)
    _sweep(time.time())
    file_id = uuid.uuid4().hex
    full = os.path.join(vtt_root(), f"{file_id}.dd2vtt")
    tmp = full + ".tmp"
    step = 3 * 1024 * 1024  # a multiple of 3: slices encode with no padding in between
    with open(tmp, "wb") as fh:
        fh.write(head[:-1].encode("utf-8"))
        fh.write(b',"image":"' if len(head) > 2 else b'"image":"')
        for i in range(0, len(png), step):
            fh.write(base64.b64encode(png[i : i + step]))
        fh.write(b'"}')
    os.replace(tmp, full)
    return file_id, os.path.getsize(full)


# ------------------------------------------------------------------------------ import

def _sniff(head: bytes) -> Optional[str]:
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    if head[:3] == b"\xff\xd8\xff":
        return "jpeg"
    return None


def split_dd2vtt(content: bytes) -> tuple[dict[str, Any], bytes, str]:
    """(the document without `image`, the image bytes, its format). Raises VttError."""
    try:
        doc = json.loads(content)
    except (ValueError, UnicodeDecodeError) as exc:
        raise VttError(f"Not a Universal VTT file (not JSON: {exc})") from exc
    if not isinstance(doc, dict):
        raise VttError("Not a Universal VTT file (not a JSON object)")
    res = doc.get("resolution")
    if not isinstance(res, dict) or not isinstance(res.get("pixels_per_grid"), (int, float)) or res["pixels_per_grid"] <= 0:
        raise VttError("Not a Universal VTT file (no resolution.pixels_per_grid)")
    raw = doc.pop("image", None)
    if not isinstance(raw, str) or not raw:
        raise VttError("The file has no map image")
    if raw.startswith("data:"):
        raw = raw.split(",", 1)[-1]
    try:
        image = base64.b64decode(raw, validate=False)
    except (binascii.Error, ValueError) as exc:
        raise VttError(f"The map image is not valid base64 ({exc})") from exc
    fmt = _sniff(image[:16])
    if fmt is None:
        raise VttError("The map image is not a PNG, WebP or JPEG")
    return doc, image, fmt


def prepare_import_image(image: bytes, fmt: str) -> tuple[bytes, str, int, int, int, int]:
    """(stored bytes, stored format, stored w, stored h, source w, source h). A picture over
    IMPORT_MAX_SIDE is shrunk to fit (the new map keeps the source size; the stamp scales up)."""
    import cv2

    img = cv2.imdecode(np.frombuffer(image, np.uint8), cv2.IMREAD_UNCHANGED)
    if img is None:
        raise VttError("The map image does not decode")
    sh, sw = img.shape[:2]
    if max(sw, sh) <= IMPORT_MAX_SIDE:
        return image, fmt, sw, sh, sw, sh
    from app.services import png_encode

    k = IMPORT_MAX_SIDE / max(sw, sh)
    w, h = max(1, round(sw * k)), max(1, round(sh * k))
    small = cv2.resize(img, (w, h), interpolation=cv2.INTER_AREA)
    if small.ndim == 2:
        small = cv2.cvtColor(small, cv2.COLOR_GRAY2BGR)
    return png_encode.encode_png(np.ascontiguousarray(small), bgr=True, level=6), "png", w, h, sw, sh
