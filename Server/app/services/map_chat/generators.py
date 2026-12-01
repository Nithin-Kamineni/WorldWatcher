"""Saved generators (Plan/11 UI10 "Save as a generator"): a script Claude wrote in one chat, kept as a
named WorldWatcher tool that any chat can run with ``run_generator`` - no tokens spent writing it
again, no Allow / Deny (the DM saved it), the same sandbox.

On disk, global (not per world), git-ignored: ``Server/data/map_generators/<slug>/`` with
``generator.json`` ({slug, name, description, script, files, createdAt, fromChat}) and the text
files copied from the chat's ``work/`` folder (the entry script first, then the other small
.py / .json / .txt / .csv files at its root - a generator may import a helper it wrote).
``WW_MAP_GENERATORS_DIR`` moves the root (the tests use a temp folder).
"""
from __future__ import annotations

import json
import os
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Optional

from app.services.map_chat import storage

_SERVER_ROOT = Path(__file__).resolve().parents[3]

SLUG_MAX = 40
NAME_MAX = 80
DESCRIPTION_MAX = 500
TEXT_EXTS = (".py", ".json", ".txt", ".csv")
MAX_FILE_BYTES = 200 * 1024
MAX_FILES = 30
MAX_TOTAL_BYTES = 2 * 1024 * 1024

#: A plain file name in a scratch folder: no slashes, no "..", no leading dot.
FILE_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$")
_SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


class GeneratorError(ValueError):
    """A bad request (400)."""


class GeneratorNotFound(LookupError):
    """404."""


class GeneratorExists(Exception):
    """409."""


def root() -> Path:
    override = os.environ.get("WW_MAP_GENERATORS_DIR", "").strip()
    return Path(override) if override else _SERVER_ROOT / "data" / "map_generators"


def plain_name(name: str, exts=TEXT_EXTS) -> bool:
    return bool(isinstance(name, str) and FILE_RE.match(name) and ".." not in name and name.lower().endswith(tuple(exts)))


def slugify(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", (name or "").lower().encode("ascii", "ignore").decode("ascii")).strip("-")
    s = s[:SLUG_MAX].rstrip("-")
    return s


def valid_slug(slug: str) -> bool:
    return bool(isinstance(slug, str) and len(slug) <= SLUG_MAX and _SLUG_RE.match(slug))


def work_dir(chat_id: str, create: bool = False) -> Path:
    d = storage.chat_dir(chat_id, create) / "work"
    if create:
        d.mkdir(parents=True, exist_ok=True)
    return d


def _read_meta(d: Path) -> Optional[dict]:
    try:
        meta = json.loads((d / "generator.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(meta, dict) or not valid_slug(meta.get("slug", "")) or not plain_name(meta.get("script", ""), (".py",)):
        return None
    return meta


def public(meta: dict) -> dict:
    """The wire SavedGenerator."""
    return {
        "slug": meta["slug"],
        "name": meta.get("name") or meta["slug"],
        "description": meta.get("description") or "",
        "script": meta["script"],
        "files": list(meta.get("files") or [meta["script"]]),
        "createdAt": meta.get("createdAt") or "",
    }


def list_generators() -> List[dict]:
    r = root()
    if not r.is_dir():
        return []
    out = []
    for d in sorted(r.iterdir()):
        if d.is_dir() and valid_slug(d.name):
            meta = _read_meta(d)
            if meta is not None and meta["slug"] == d.name:
                out.append(public(meta))
    out.sort(key=lambda g: (g["name"].lower(), g["slug"]))
    return out


def find(name_or_slug: str) -> Optional[dict]:
    """A saved generator by slug, or by name (case-insensitive)."""
    key = (name_or_slug or "").strip()
    if not key:
        return None
    if valid_slug(key):
        d = root() / key
        meta = _read_meta(d) if d.is_dir() else None
        if meta is not None:
            return public(meta)
    slug = slugify(key)
    for g in list_generators():
        if g["slug"] == slug or g["name"].lower() == key.lower():
            return g
    return None


def folder(slug: str) -> Path:
    if not valid_slug(slug):
        raise GeneratorNotFound(slug)
    return root() / slug


def save(chat_id: str, script: str, name: str, description: str = "", replace: bool = False) -> dict:
    """Copies ``script`` (+ the other small text files at the root of the chat's work/ folder)."""
    name = " ".join(str(name or "").split())[:NAME_MAX]
    slug = slugify(name)
    if not slug:
        raise GeneratorError("The name needs at least one letter or digit.")
    if not plain_name(script, (".py",)):
        raise GeneratorError("script must be a plain .py file name from the chat's scratch folder.")
    try:
        work = work_dir(chat_id)
    except ValueError:
        raise GeneratorNotFound("chat") from None
    entry = work / script
    if not entry.is_file():
        raise GeneratorNotFound(f"{script} is not in this chat's scratch folder.")
    files = [entry]
    for f in sorted(work.iterdir()):
        if f.is_file() and f.name != script and plain_name(f.name) and f.stat().st_size <= MAX_FILE_BYTES:
            files.append(f)
    files = files[:MAX_FILES]
    if entry.stat().st_size > MAX_FILE_BYTES:
        raise GeneratorError("The script is too big to keep.")
    total = 0
    kept = []
    for f in files:
        total += f.stat().st_size
        if total > MAX_TOTAL_BYTES:
            break
        kept.append(f)
    dest = root() / slug
    if dest.exists():
        if not replace:
            raise GeneratorExists(slug)
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    for f in kept:
        shutil.copyfile(f, dest / f.name)
    meta = {
        "slug": slug,
        "name": name,
        "description": " ".join(str(description or "").split())[:DESCRIPTION_MAX],
        "script": script,
        "files": [f.name for f in kept],
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "fromChat": str(chat_id),
    }
    (dest / "generator.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return public(meta)


def delete(slug: str) -> bool:
    if not valid_slug(slug):
        return False
    d = root() / slug
    if not d.is_dir():
        return False
    shutil.rmtree(d)
    return True


def copy_into(gen: dict, dest: Path) -> None:
    """A fresh copy of a saved generator's files in ``dest`` (a run folder)."""
    src = folder(gen["slug"])
    dest.mkdir(parents=True, exist_ok=True)
    for name in gen["files"]:
        if plain_name(name) and (src / name).is_file():
            shutil.copyfile(src / name, dest / name)
