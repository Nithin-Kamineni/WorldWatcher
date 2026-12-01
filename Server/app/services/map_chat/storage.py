"""The map chat's files on disk (Plan/11 UI9): ``Server/data/map_chat/<chat id>/``.

Per chat: the attached pictures (``img1.png``, ``img2.jpg``, ... - the row keeps only their
names and roles), ``masks/`` (what ``sketch_to_land`` writes, served by
``GET /api/map-chat/masks/<chat>/<file>``) and ``_turn/`` (the system prompt and MCP config of
the running turn). It is also Claude Code's working folder, so ``--resume`` finds the session.
Git-ignored; deleted with the chat; folders whose chat row is gone are swept.

``WW_MAP_CHAT_DATA_DIR`` moves the root (the tests use a temp folder).
"""
from __future__ import annotations

import base64
import binascii
import os
import re
import shutil
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, List, Optional

from app.services.map_chat.protocol import IMAGE_MEDIA_TYPES, IMAGE_ROLES

_SERVER_ROOT = Path(__file__).resolve().parents[3]

MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_IMAGES_PER_MESSAGE = 6
_IMG_RE = re.compile(r"^img(\d+)\.(png|jpg|webp)$")
_FILE_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}\.png$")


class StorageError(ValueError):
    pass


@dataclass
class StoredImage:
    id: str
    name: str
    role: str
    media_type: str
    path: Path

    def ref(self) -> dict:
        return {"id": self.id, "name": self.name, "role": self.role}


def data_root() -> Path:
    override = os.environ.get("WW_MAP_CHAT_DATA_DIR", "").strip()
    return Path(override) if override else _SERVER_ROOT / "data" / "map_chat"


def chat_dir(chat_id: str, create: bool = False) -> Path:
    cid = str(uuid.UUID(str(chat_id)))  # raises ValueError on anything that isn't a uuid
    d = data_root() / cid
    if create:
        d.mkdir(parents=True, exist_ok=True)
    return d


def masks_dir(chat_id: str, create: bool = False) -> Path:
    d = chat_dir(chat_id, create) / "masks"
    if create:
        d.mkdir(parents=True, exist_ok=True)
    return d


def mask_file(chat_id: str, name: str) -> Optional[Path]:
    """A mask file by name, only if it is a plain .png directly in the chat's masks folder."""
    if not _FILE_RE.match(name or ""):
        return None
    try:
        p = masks_dir(chat_id) / name
    except ValueError:
        return None
    return p if p.is_file() else None


def _next_index(d: Path) -> int:
    n = 0
    if d.exists():
        for f in d.iterdir():
            m = _IMG_RE.match(f.name)
            if m:
                n = max(n, int(m.group(1)))
    return n + 1


def store_images(chat_id: str, images: Iterable[dict]) -> List[StoredImage]:
    """Decodes and writes the wire images; ids continue the chat's numbering (img1, img2, ...)."""
    images = list(images or [])
    if len(images) > MAX_IMAGES_PER_MESSAGE:
        raise StorageError(f"At most {MAX_IMAGES_PER_MESSAGE} pictures per message.")
    decoded = []
    for i, img in enumerate(images):
        if not isinstance(img, dict):
            raise StorageError("A picture must be an object.")
        media = img.get("mediaType")
        if media not in IMAGE_MEDIA_TYPES:
            raise StorageError(f"Picture {i + 1}: unsupported type {media!r} (png, jpeg or webp).")
        role = img.get("role") if img.get("role") in IMAGE_ROLES else "reference"
        try:
            data = base64.b64decode(str(img.get("data") or ""), validate=True)
        except (binascii.Error, ValueError) as exc:
            raise StorageError(f"Picture {i + 1}: not valid base64.") from exc
        if not data:
            raise StorageError(f"Picture {i + 1} is empty.")
        if len(data) > MAX_IMAGE_BYTES:
            raise StorageError(f"Picture {i + 1} is too big (max {MAX_IMAGE_BYTES // (1024 * 1024)} MB).")
        name = str(img.get("name") or f"picture {i + 1}")[:120]
        decoded.append((name, role, media, data))
    if not decoded:
        return []
    d = chat_dir(chat_id, create=True)
    n = _next_index(d)
    out = []
    for name, role, media, data in decoded:
        iid = f"img{n}"
        path = d / f"{iid}.{IMAGE_MEDIA_TYPES[media]}"
        path.write_bytes(data)
        out.append(StoredImage(iid, name, role, media, path))
        n += 1
    return out


def image_path(chat_id: str, image_id: str) -> Optional[Path]:
    if not re.match(r"^img\d+$", image_id or ""):
        return None
    try:
        d = chat_dir(chat_id)
    except ValueError:
        return None
    for ext in ("png", "jpg", "webp"):
        p = d / f"{image_id}.{ext}"
        if p.is_file():
            return p
    return None


def delete_chat_dir(chat_id: str) -> None:
    try:
        d = chat_dir(chat_id)
    except ValueError:
        return
    shutil.rmtree(d, ignore_errors=True)


def sweep(existing_ids: Iterable[str]) -> int:
    """Removes chat folders whose chat row no longer exists. Returns how many went."""
    keep = {str(i) for i in existing_ids}
    root = data_root()
    if not root.exists():
        return 0
    removed = 0
    for d in root.iterdir():
        if not d.is_dir():
            continue
        try:
            cid = str(uuid.UUID(d.name))
        except ValueError:
            continue
        if cid not in keep:
            shutil.rmtree(d, ignore_errors=True)
            removed += 1
    return removed
