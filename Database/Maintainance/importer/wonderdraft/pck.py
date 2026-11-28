"""Step 1 + 2: read a Godot 3 resource pack (``.pck``) and extract it verbatim.

Layout (Godot 3.x ``core/io/file_access_pack.cpp`` ``PackedSourcePCK::try_open_pack``)::

    u32  magic           'GDPC' (0x43504447)
    u32  pack format     1 for Godot 3
    u32  ver_major, ver_minor, ver_rev
    u32  reserved[16]
    u32  file_count
    file_count x {
        u32   path_len   (bytes, includes NUL padding to a multiple of 4)
        bytes path       utf-8, NUL padded
        u64   offset     absolute, from the start of the pack file
        u64   size
        16b   md5        of the entry's bytes
    }

Everything is little-endian. Nothing here interprets an entry's contents; that is stex.py.
"""
from __future__ import annotations

import hashlib
import os
import struct
from dataclasses import dataclass, asdict
from typing import BinaryIO, Iterator, List

PCK_MAGIC = 0x43504447  # 'GDPC'


class PckError(ValueError):
    pass


@dataclass(frozen=True)
class PckEntry:
    path: str      # 'res://...'
    offset: int
    size: int
    md5: str       # hex

    @property
    def rel(self) -> str:
        """Path without the ``res://`` scheme; what we mirror on disk."""
        return self.path[len("res://"):] if self.path.startswith("res://") else self.path

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass(frozen=True)
class PckHeader:
    pack_format: int
    version: str
    file_count: int


def read_index(f: BinaryIO) -> "tuple[PckHeader, List[PckEntry]]":
    f.seek(0)
    head = f.read(4 * 5 + 4 * 16 + 4)
    if len(head) < 88:
        raise PckError("file too short for a GDPC header")
    magic, fmt, vmaj, vmin, vrev = struct.unpack_from("<5I", head, 0)
    if magic != PCK_MAGIC:
        raise PckError(f"bad magic 0x{magic:08x} (want GDPC); embedded packs are not supported")
    if fmt != 1:
        raise PckError(f"pack format {fmt} is not the Godot 3 format (1)")
    (count,) = struct.unpack_from("<I", head, 84)
    entries: List[PckEntry] = []
    for i in range(count):
        (sl,) = struct.unpack("<I", f.read(4))
        if sl > 4096:
            raise PckError(f"entry {i}: implausible path length {sl}")
        raw = f.read(sl)
        path = raw.split(b"\0", 1)[0].decode("utf-8")
        offset, size = struct.unpack("<QQ", f.read(16))
        md5 = f.read(16).hex()
        entries.append(PckEntry(path, offset, size, md5))
    return PckHeader(fmt, f"{vmaj}.{vmin}.{vrev}", count), entries


def iter_entry_bytes(f: BinaryIO, entries: List[PckEntry]) -> Iterator["tuple[PckEntry, bytes]"]:
    for e in entries:
        f.seek(e.offset)
        data = f.read(e.size)
        if len(data) != e.size:
            raise PckError(f"{e.path}: short read ({len(data)} of {e.size})")
        yield e, data


def md5_hex(data: bytes) -> str:
    return hashlib.md5(data).hexdigest()


def extract_all(pck_path: str, raw_dir: str) -> "tuple[PckHeader, List[dict]]":
    """Write every entry to ``raw_dir/<rel>`` and verify its md5 against the table.

    Idempotent: an existing file with the right size and md5 is not rewritten.
    Returns the header and one dict per entry: path, offset, size, md5, md5_ok, raw_path.
    """
    rows: List[dict] = []
    with open(pck_path, "rb") as f:
        header, entries = read_index(f)
        for e, data in iter_entry_bytes(f, entries):
            out = os.path.join(raw_dir, *e.rel.split("/"))
            got = md5_hex(data)
            existing_ok = False
            if os.path.isfile(out) and os.path.getsize(out) == e.size:
                with open(out, "rb") as g:
                    existing_ok = md5_hex(g.read()) == got
            if not existing_ok:
                os.makedirs(os.path.dirname(out), exist_ok=True)
                with open(out, "wb") as g:
                    g.write(data)
            # Re-read what is on disk, so md5_ok means "the extracted file is right".
            with open(out, "rb") as g:
                disk_md5 = md5_hex(g.read())
            row = e.to_dict()
            row.update(md5_ok=(disk_md5 == e.md5), md5_actual=disk_md5, raw_path=out)
            rows.append(row)
    return header, rows
