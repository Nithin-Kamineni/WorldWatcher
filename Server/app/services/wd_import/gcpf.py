"""Godot 3 ``FileAccessCompressed`` ('GCPF') reader + a pure-Python FastLZ decompressor.

Ported from the Phase 0A research parser (Database/Maintainance/importer/wonderdraft/gcpf.py;
format notes in wonderdraft_map_format.md section 1).

Container (core/io/file_access_compressed.cpp, Godot 3.0)::

    'GCPF'
    u32 mode         Compression::Mode: 0 FastLZ, 1 Deflate, 2 Zstd (3.1+), 3 Gzip (3.1+)
    u32 block_size   uncompressed bytes per block (4096 for Wonderdraft)
    u32 total size   uncompressed bytes in all
    u32 compressed size of each block  x ceil(total / block_size)
    blocks...
    'GCPF'           footer written by close()

Every block decompresses to block_size bytes except the last. Godot pads FastLZ inputs
shorter than 16 bytes to 16 (FastLZ's minimum), so a short last block may decode long and is
truncated to the declared size.

Speed: a 4096x2048 map is ~24.6k blocks, most of them long zero runs (the rasters are mostly
empty), so the decoder's hot path is the overlapping-match copy - done with one slice multiply
per match rather than byte by byte. ~1 s for the 100 MB map on this PC.
"""
from __future__ import annotations

import struct
import zlib
from typing import Optional

GCPF_MAGIC = b"GCPF"
MODES = {0: "fastlz", 1: "deflate", 2: "zstd", 3: "gzip"}


class GcpfError(ValueError):
    pass


def fastlz_decompress(src: bytes, max_out: int) -> bytearray:
    """One FastLZ block (level 1 or 2, the level is in the first byte's top 3 bits)."""
    n = len(src)
    if not n:
        return bytearray()
    level = (src[0] >> 5) + 1
    if level not in (1, 2):
        raise GcpfError(f"FastLZ level {level} is not 1 or 2")
    out = bytearray()
    limit = max_out + 16
    ip = 1
    ctrl = src[0] & 31
    lvl1 = level == 1
    while True:
        if ctrl >= 32:
            length = (ctrl >> 5) - 1
            ofs = (ctrl & 31) << 8
            if lvl1:
                if length == 6:
                    length += src[ip]
                    ip += 1
                dist = ofs + src[ip] + 1
                ip += 1
            else:
                if length == 6:
                    while True:
                        code = src[ip]
                        ip += 1
                        length += code
                        if code != 255:
                            break
                code = src[ip]
                ip += 1
                dist = ofs + code + 1
                if code == 255 and ofs == (31 << 8):
                    dist = ((src[ip] << 8) | src[ip + 1]) + 8191 + 1
                    ip += 2
            length += 3
            start = len(out) - dist
            if start < 0:
                raise GcpfError("FastLZ back-reference before start of block")
            if dist >= length:
                out += out[start:start + length]
            else:  # overlapping: the last `dist` bytes repeat
                pat = out[start:]
                reps, rem = divmod(length, dist)
                out += pat * reps
                if rem:
                    out += pat[:rem]
        else:
            ln = ctrl + 1
            out += src[ip:ip + ln]
            ip += ln
        if len(out) > limit:
            raise GcpfError("FastLZ output overran the block")
        if ip >= n:
            break
        ctrl = src[ip]
        ip += 1
    return out


def _header(data: bytes) -> "tuple[int, int, int, tuple, int]":
    if data[:4] != GCPF_MAGIC:
        raise GcpfError("not a GCPF file (Wonderdraft maps start with 'GCPF')")
    if len(data) < 16:
        raise GcpfError("truncated GCPF header")
    mode, block, total = struct.unpack_from("<III", data, 4)
    if block <= 0:
        raise GcpfError("GCPF block size is 0")
    nblocks = (total + block - 1) // block if total else 0
    if 16 + 4 * nblocks > len(data):
        raise GcpfError("truncated GCPF block table")
    sizes = struct.unpack_from("<%dI" % nblocks, data, 16)
    return mode, block, total, sizes, 16 + 4 * nblocks


def _block(mode: int, chunk: bytes, want: int, i: int) -> bytes:
    if mode == 0:
        dec = fastlz_decompress(chunk, max(want, 16))
    elif mode == 1:
        dec = zlib.decompress(chunk, -15) if chunk[:1] not in (b"\x78",) else zlib.decompress(chunk)
    elif mode == 3:
        dec = zlib.decompress(chunk, 16 + zlib.MAX_WBITS)
    else:
        raise GcpfError(f"compression mode {mode} ({MODES.get(mode, '?')}) not supported")
    if len(dec) < want:
        raise GcpfError(f"block {i}: decoded {len(dec)} bytes, expected {want}")
    return dec[:want] if len(dec) != want else dec


def read_gcpf(data: bytes, progress=None, max_bytes: Optional[int] = None) -> "tuple[dict, bytearray]":
    """Decompress a whole GCPF file. `progress(fraction)` is called every ~1000 blocks.
    `max_bytes` stops after that many uncompressed bytes (a header peek)."""
    mode, block, total, sizes, pos = _header(data)
    want_total = total if max_bytes is None else min(total, max_bytes)
    out = bytearray()
    nblocks = len(sizes)
    for i, sz in enumerate(sizes):
        if len(out) >= want_total:
            pos += sum(sizes[i:])
            break
        chunk = data[pos:pos + sz]
        pos += sz
        if len(chunk) != sz:
            raise GcpfError(f"block {i}: truncated file")
        want = min(block, total - i * block)
        out += _block(mode, chunk, want, i)
        if progress is not None and i % 1000 == 0:
            progress(i / max(1, nblocks))
    info = {
        "mode": MODES.get(mode, mode),
        "block_size": block,
        "uncompressed": total,
        "blocks": nblocks,
        "trailing_bytes": len(data) - pos,
        # FileAccessCompressed::close() writes the magic again as a footer.
        "footer_magic_ok": data[pos:pos + 4] == GCPF_MAGIC,
    }
    if max_bytes is None and len(out) != total:
        raise GcpfError(f"decoded {len(out)} bytes, header says {total}")
    return info, out
