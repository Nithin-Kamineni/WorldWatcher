"""importer/abr.py (Plan/09 ART3): brush files are BUILT here, byte by byte, never downloaded."""
from __future__ import annotations

import io
import struct

import pytest
from PIL import Image

from importer import abr

# A 5x3 tip with every kind of value: full ink, none, and greys.
W, H = 5, 3
PIXELS = bytes([0, 64, 255, 255, 0,
                255, 255, 255, 255, 255,
                10, 10, 10, 10, 200])


def packbits_row(row: bytes) -> bytes:
    """PackBits as Photoshop writes it: runs of >= 3 equal bytes as a repeat, the rest literal."""
    out = bytearray()
    i = 0
    while i < len(row):
        j = i
        while j < len(row) and row[j] == row[i] and j - i < 128:
            j += 1
        if j - i >= 3:
            out += struct.pack(">b", -(j - i - 1)) + bytes([row[i]])
            i = j
            continue
        k = i
        while k < len(row) and k - i < 128 and not (k + 2 < len(row) and row[k] == row[k + 1] == row[k + 2]):
            k += 1
        k = max(k, i + 1)
        out += struct.pack(">b", k - i - 1) + row[i:k]
        i = k
    return bytes(out)


def pixel_block(pixels: bytes, w: int, h: int, compress: int, depth: int = 8) -> bytes:
    head = struct.pack(">iiiiHB", 0, 0, h, w, depth, compress)
    if compress == 0:
        return head + pixels
    rows = [packbits_row(pixels[y * w:(y + 1) * w]) for y in range(h)]
    # Photoshop also emits no-op (-128) bytes now and then; put one in to prove they're skipped.
    rows[0] = struct.pack(">b", -128) + rows[0]
    return head + b"".join(struct.pack(">H", len(r)) for r in rows) + b"".join(rows)


def abr_v12(version: int, tips, *, computed_first: bool = True) -> bytes:
    body = b""
    count = 0
    if computed_first:
        comp = struct.pack(">IHHHHHH", 0, 25, 30, 100, 0, 0, 0)  # an ellipse; contents don't matter
        body += struct.pack(">HI", 1, len(comp)) + comp
        count += 1
    for name, pixels, w, h, compress in tips:
        data = struct.pack(">IH", 0, 25)
        if version == 2:
            ucs = (name + "\x00").encode("utf-16-be")
            data += struct.pack(">I", len(ucs) // 2) + ucs
        data += b"\x01" + struct.pack(">hhhh", 0, 0, h, w) + pixel_block(pixels, w, h, compress)
        body += struct.pack(">HI", 2, len(data)) + data
        count += 1
    return struct.pack(">HH", version, count) + body


def abr_v6(subversion: int, tips, *, version: int = 6, depth: int = 8, extra_sections: bool = True) -> bytes:
    samp = b""
    for pixels, w, h, compress in tips:
        key = (b"$" + b"0" * 36)  # 37-byte UUID key
        filler = key + bytes(10) if subversion == 1 else key + bytes(301 - len(key))
        brush = filler + pixel_block(pixels, w, h, compress, depth)
        if depth == 16:
            brush += pixels * 2
        samp += struct.pack(">I", len(brush)) + brush + bytes(-len(brush) % 4)
    out = struct.pack(">HH", version, subversion) + b"8BIMsamp" + struct.pack(">I", len(samp)) + samp
    if extra_sections:
        patt = b"\x00" * 7  # odd size: followed by alignment zeros, which must be skipped
        out += b"8BIMpatt" + struct.pack(">I", len(patt)) + patt + b"\x00"
        desc = b"\x00" * 8
        out += b"8BIMdesc" + struct.pack(">I", len(desc)) + desc
    return out


@pytest.mark.parametrize("compress", [0, 1])
@pytest.mark.parametrize("version", [1, 2])
def test_v1_v2_sampled_tips(version, compress):
    data = abr_v12(version, [("Village", PIXELS, W, H, compress), ("Tower", PIXELS[::-1], W, H, compress)])
    f = abr.parse(data)
    assert f.version == version
    assert [(t.width, t.height) for t in f.tips] == [(W, H), (W, H)]
    assert f.tips[0].pixels == PIXELS
    assert f.tips[1].pixels == PIXELS[::-1]
    assert [t.name for t in f.tips] == (["Village", "Tower"] if version == 2 else ["tip-002", "tip-003"])
    assert any("computed" in s for s in f.skipped)


@pytest.mark.parametrize("compress", [0, 1])
@pytest.mark.parametrize("subversion", [1, 2])
@pytest.mark.parametrize("version", [6, 10])
def test_v6_sampled_tips(version, subversion, compress):
    big = bytes((x * 7 + y * 13) % 256 if (x + y) % 5 else 255 for y in range(40) for x in range(33))
    f = abr.parse(abr_v6(subversion, [(PIXELS, W, H, compress), (big, 33, 40, compress)], version=version))
    assert (f.version, f.subversion) == (version, subversion)
    assert [(t.width, t.height) for t in f.tips] == [(W, H), (33, 40)]
    assert f.tips[0].pixels == PIXELS
    assert f.tips[1].pixels == big


def test_rle_long_runs_and_literals():
    row = bytes([255] * 200 + list(range(150)) + [0] * 3)
    f = abr.parse(abr_v6(2, [(row, len(row), 1, 1)]))
    assert f.tips[0].pixels == row


def test_sixteen_bit_tips_are_skipped_not_guessed():
    f = abr.parse(abr_v6(2, [(PIXELS, W, H, 0)], depth=16))
    assert f.tips == []
    assert any("16-bit" in s for s in f.skipped)


def test_pattern_only_file_yields_nothing_and_says_why():
    f = abr.parse(abr_v6(2, []))
    assert f.tips == []
    assert any("empty" in s for s in f.skipped)
    data = struct.pack(">HH", 6, 2) + b"8BIMpatt" + struct.pack(">I", 4) + b"\x00" * 4
    assert any("no samp" in s for s in abr.parse(data).skipped)


@pytest.mark.parametrize("data,why", [
    (b"\x00\x05\x00\x01", "version 5"),
    (b"\x00", "too short"),
    (struct.pack(">HH", 6, 3), "subversion 3"),
    (struct.pack(">HH", 6, 2) + b"XXXXsamp" + struct.pack(">I", 0), "8BIM"),
])
def test_unreadable_files_raise(data, why):
    with pytest.raises(abr.AbrError, match=why):
        abr.parse(data)


def test_truncated_file_raises():
    data = abr_v12(2, [("A", PIXELS, W, H, 1)], computed_first=False)
    with pytest.raises(abr.AbrError):
        abr.parse(data[:-4])


def test_implausible_size_is_refused():
    head = struct.pack(">IH", 0, 25) + b"\x01" + bytes(8) + struct.pack(">iiiiHB", 0, 0, 99999, 99999, 8, 0)
    data = struct.pack(">HH", 1, 1) + struct.pack(">HI", 2, len(head)) + head
    with pytest.raises(abr.AbrError, match="implausible"):
        abr.parse(data)


def test_tip_to_png_is_black_ink_with_coverage_alpha():
    tip = abr.parse(abr_v12(1, [("x", PIXELS, W, H, 0)], computed_first=False)).tips[0]
    im = Image.open(io.BytesIO(abr.tip_to_png(tip)))
    assert im.mode == "RGBA" and im.size == (W, H)
    px = list(im.getdata())
    assert all(p[:3] == (0, 0, 0) for p in px)
    assert bytes(p[3] for p in px) == PIXELS
