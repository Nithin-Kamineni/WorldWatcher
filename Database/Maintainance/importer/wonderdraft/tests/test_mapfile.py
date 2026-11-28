"""GCPF container, FastLZ and the Variant reader behind .wonderdraft_map.

map_head_3blocks.gcpf = the first three compressed blocks of a real Wonderdraft backup map,
re-headed as a 12 KiB GCPF file (theme/settings only, no map content)."""
from __future__ import annotations

import os
import struct

import pytest

from importer.wonderdraft.gcpf import GcpfError, fastlz_decompress, read_gcpf
from importer.wonderdraft.mapfile import Raw, VariantReader

PACK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "pack")


def literal_fastlz(data: bytes) -> bytes:
    """Level-1 FastLZ stream made only of literal runs (<= 32 bytes each)."""
    out = bytearray()
    for i in range(0, len(data), 32):
        chunk = data[i:i + 32]
        out.append(len(chunk) - 1)
        out += chunk
    return bytes(out)


def test_fastlz_literal_and_overlapping_match():
    # 'abc' literal, then a 9-byte match at distance 3 (long-length form: 0xE0 + extra byte 0)
    assert fastlz_decompress(b"\x02abc\xe0\x00\x02", 64) == b"abc" * 4
    # short match: ctrl 0x20 -> length 0 + 3, distance 1 (repeat last byte)
    assert fastlz_decompress(b"\x00z\x20\x00", 64) == b"zzzz"


def test_fastlz_rejects_bad_level_and_back_reference():
    with pytest.raises(GcpfError):
        fastlz_decompress(b"\x60abc", 64)           # level 4
    with pytest.raises(GcpfError):
        fastlz_decompress(b"\x00a\x20\x05", 64)     # distance 6 before start


def test_gcpf_roundtrip_with_variant_dict():
    # store_var({"version": 15, "w": 2.5}) built by hand
    var = struct.pack("<II", 18, 2)
    var += struct.pack("<II", 4, 7) + b"version\0" + struct.pack("<II", 2, 15)
    var += struct.pack("<II", 4, 1) + b"w\0\0\0" + struct.pack("<I", 3 | 1 << 16) + struct.pack("<d", 2.5)
    payload = struct.pack("<I", len(var)) + var
    block = literal_fastlz(payload)
    gcpf = b"GCPF" + struct.pack("<IIII", 0, 4096, len(payload), len(block)) + block
    info, data = read_gcpf(gcpf)
    assert info["mode"] == "fastlz" and data == payload
    root = VariantReader(data, 4).read()
    assert root == {"version": 15, "w": 2.5}


def test_real_map_head_blocks():
    with open(os.path.join(PACK, "map_head_3blocks.gcpf"), "rb") as f:
        info, data = read_gcpf(f.read())
    assert info == {**info, "mode": "fastlz", "block_size": 4096, "uncompressed": 12288, "blocks": 3}
    assert len(data) == 12288
    r = VariantReader(data, 4)
    head = struct.unpack_from("<I", data, 4)[0]
    assert head & 0xFFFF == 18          # root is a Dictionary
    # First keys of a real map, in save order.
    r.p = 12
    assert r.read() == "version" and r.read() == 15
    assert r.read() == "map_width" and r.read() == 4096.0
    assert r.read() == "map_height" and r.read() == 2048.0
    assert b"ground_texture" in data and b"label_presets" in data


def test_variant_pool_arrays_kept_raw():
    buf = struct.pack("<II", 20, 3) + b"\x01\x02\x03\x00" + struct.pack("<II", 24, 1) + struct.pack("<ff", 1.0, 2.0)
    r = VariantReader(buf)
    a, b = r.read(), r.read()
    assert isinstance(a, Raw) and a.data == b"\x01\x02\x03" and r.p == len(buf)
    assert b.kind == "POOL_VECTOR2_ARRAY" and b.count == 1
