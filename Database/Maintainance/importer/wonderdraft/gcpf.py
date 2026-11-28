"""Godot 3 ``FileAccessCompressed`` ('GCPF') reader + a pure-Python FastLZ decompressor.

Container (core/io/file_access_compressed.cpp, Godot 3.0)::

    'GCPF'
    u32 mode         Compression::Mode: 0 FastLZ, 1 Deflate, 2 Zstd (3.1+), 3 Gzip (3.1+)
    u32 block_size   uncompressed bytes per block (4096 here)
    u32 total size   uncompressed bytes in all
    u32 compressed size of each block  x ceil(total / block_size)
    blocks...

Every block decompresses to block_size bytes except the last. Godot pads FastLZ inputs
shorter than 16 bytes to 16 (FastLZ's minimum), so a short last block may decode long and
is truncated to the declared size.
"""
from __future__ import annotations

import struct
import zlib

GCPF_MAGIC = b"GCPF"
MODES = {0: "fastlz", 1: "deflate", 2: "zstd", 3: "gzip"}


class GcpfError(ValueError):
    pass


def _copy_match(out: bytearray, dist: int, length: int) -> None:
    start = len(out) - dist
    if start < 0:
        raise GcpfError("FastLZ back-reference before start of block")
    if dist >= length:
        out += out[start:start + length]
    else:  # overlapping: repeat the pattern
        pat = bytes(out[start:])
        reps, rem = divmod(length, dist)
        out += pat * reps + pat[:rem]


def fastlz_decompress(src: bytes, max_out: int) -> bytes:
    if not src:
        return b""
    level = (src[0] >> 5) + 1
    if level not in (1, 2):
        raise GcpfError(f"FastLZ level {level} is not 1 or 2")
    out = bytearray()
    ip, n = 1, len(src)
    ctrl = src[0] & 31
    while True:
        if ctrl >= 32:
            length = (ctrl >> 5) - 1
            ofs = (ctrl & 31) << 8
            if level == 1:
                if length == 6:
                    length += src[ip]; ip += 1
                code = src[ip]; ip += 1
                dist = ofs + code + 1
            else:
                if length == 6:
                    while True:
                        code = src[ip]; ip += 1
                        length += code
                        if code != 255:
                            break
                code = src[ip]; ip += 1
                dist = ofs + code + 1
                if code == 255 and ofs == (31 << 8):
                    ofs = (src[ip] << 8) | src[ip + 1]; ip += 2
                    dist = ofs + 8191 + 1
            _copy_match(out, dist, length + 3)
        else:
            ln = ctrl + 1
            out += src[ip:ip + ln]
            ip += ln
        if len(out) > max_out + 16:
            raise GcpfError("FastLZ output overran the block")
        if ip >= n:
            break
        ctrl = src[ip]; ip += 1
    return bytes(out)


def read_gcpf(data: bytes) -> "tuple[dict, bytes]":
    if data[:4] != GCPF_MAGIC:
        raise GcpfError("not a GCPF file")
    mode, block, total = struct.unpack_from("<III", data, 4)
    nblocks = (total + block - 1) // block if total else 0
    sizes = struct.unpack_from("<%dI" % nblocks, data, 16)
    pos = 16 + 4 * nblocks
    out = bytearray()
    for i, sz in enumerate(sizes):
        chunk = data[pos:pos + sz]
        pos += sz
        want = min(block, total - i * block)
        if mode == 0:
            dec = fastlz_decompress(chunk, max(want, 16))
        elif mode == 1:
            dec = zlib.decompress(chunk)
        elif mode == 3:
            dec = zlib.decompress(chunk, 16 + zlib.MAX_WBITS)
        else:
            raise GcpfError(f"compression mode {mode} ({MODES.get(mode, '?')}) not supported")
        if len(dec) < want:
            raise GcpfError(f"block {i}: decoded {len(dec)} bytes, expected {want}")
        out += dec[:want]
    info = {"mode": MODES.get(mode, mode), "block_size": block, "uncompressed": total,
            "blocks": nblocks, "compressed_payload": pos - 16 - 4 * nblocks,
            "trailing_bytes": len(data) - pos,
            # FileAccessCompressed::close() writes the magic again as a footer.
            "footer_magic_ok": data[pos:] == GCPF_MAGIC}
    return info, bytes(out)
