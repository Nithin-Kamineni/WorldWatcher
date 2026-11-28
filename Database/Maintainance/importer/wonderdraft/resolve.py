"""Step 3: tie ``.import`` / ``.remap`` files to the entries they describe.

Godot exports a project with its *imported* resources, not the sources:

* ``foo.png.import`` (a ConfigFile) says ``foo.png`` was imported as
  ``res://.import/foo.png-<md5 of path>.stex`` (``[remap] path=`` and ``[deps] dest_files=``).
  The source ``foo.png`` itself is normally left out of the pack.
* ``foo.gd.remap`` / ``foo.tres.remap`` say ``foo.gd`` now lives at ``foo.gdc`` /
  ``foo.tres.converted.res``.

``resolve`` returns, per stex/sample path, the source path it stands for and that import's
params, plus the reverse maps used by the report (which .import produced which stex, which
.remap points where, and any reference to an entry that is not in the pack).
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Dict, List, Optional

_SECTION = re.compile(r"^\[(?P<name>[^\]]+)\]\s*$")
_KV = re.compile(r"^(?P<key>[A-Za-z0-9_/.]+)\s*=\s*(?P<val>.*)$")
_STR = re.compile(r'"((?:[^"\\]|\\.)*)"')


def parse_config(text: str) -> Dict[str, Dict[str, str]]:
    """Minimal Godot ConfigFile reader: sections of key=value, values kept as raw text."""
    out: Dict[str, Dict[str, str]] = {}
    section = ""
    out[section] = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith(";"):
            continue
        m = _SECTION.match(line)
        if m:
            section = m.group("name")
            out.setdefault(section, {})
            continue
        m = _KV.match(line)
        if m:
            out[section][m.group("key")] = m.group("val").strip()
    return out


def unquote(val: Optional[str]) -> Optional[str]:
    if val is None:
        return None
    m = _STR.search(val)
    return m.group(1) if m else val


def strings_in(val: Optional[str]) -> List[str]:
    return _STR.findall(val or "")


@dataclass
class ImportInfo:
    import_path: str            # res://foo.png.import
    source: Optional[str]       # res://foo.png
    importer: Optional[str]
    type: Optional[str]
    dest: List[str]             # res://.import/....stex
    params: Dict[str, str] = field(default_factory=dict)


@dataclass
class RemapInfo:
    remap_path: str             # res://foo.gd.remap
    source: str                 # res://foo.gd
    target: Optional[str]       # res://foo.gdc


@dataclass
class Resolution:
    imports: Dict[str, ImportInfo]            # by .import path
    remaps: Dict[str, RemapInfo]              # by .remap path
    by_dest: Dict[str, ImportInfo]            # stex/sample path -> its import
    missing_targets: List[dict]               # references to entries absent from the pack
    orphan_imported: List[str]                # .import/* entries no .import file claims


def resolve(entries: Dict[str, bytes]) -> Resolution:
    """``entries`` maps res:// path -> bytes for every .import / .remap entry (others ignored
    except for membership tests, so pass the full path set as keys; values may be b'' for those)."""
    paths = set(entries)
    imports: Dict[str, ImportInfo] = {}
    remaps: Dict[str, RemapInfo] = {}
    by_dest: Dict[str, ImportInfo] = {}
    missing: List[dict] = []

    for p, data in entries.items():
        if p.endswith(".import") and not p.startswith("res://.import/"):
            cfg = parse_config(data.decode("utf-8", "replace"))
            rm, deps, params = cfg.get("remap", {}), cfg.get("deps", {}), cfg.get("params", {})
            dest = strings_in(deps.get("dest_files"))
            main = unquote(rm.get("path"))
            if main and main not in dest:
                dest.insert(0, main)
            # Platform-specific variants (path.s3tc= / path.etc2=) also count as destinations.
            for k, v in rm.items():
                if k.startswith("path.") and unquote(v) not in dest:
                    dest.append(unquote(v))
            info = ImportInfo(p, unquote(deps.get("source_file")) or p[: -len(".import")],
                              unquote(rm.get("importer")), unquote(rm.get("type")), dest, params)
            imports[p] = info
            for d in dest:
                by_dest[d] = info
                if d not in paths:
                    missing.append({"from": p, "missing": d, "why": "import dest not in pack"})
        elif p.endswith(".remap"):
            cfg = parse_config(data.decode("utf-8", "replace"))
            target = unquote(cfg.get("remap", {}).get("path"))
            remaps[p] = RemapInfo(p, p[: -len(".remap")], target)
            if target and target not in paths:
                missing.append({"from": p, "missing": target, "why": "remap target not in pack"})

    orphans = sorted(p for p in paths if p.startswith("res://.import/") and p not in by_dest)
    return Resolution(imports, remaps, by_dest, missing, orphans)
