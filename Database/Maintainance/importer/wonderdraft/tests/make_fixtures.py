"""Regenerate the synthetic fixtures in fixtures/synthetic/.

Wonderdraft.pck only uses PNG-in-stex (lossless) and plain-PNG .wonderdraft_image, so every
other decoder is tested on hand-built StreamTextures whose expected pixels are known by
construction. fixtures/pack/ holds real (tiny) entries copied out of the pack.

    Database/Maintainance/.venv/Scripts/python.exe -m importer.wonderdraft.tests.make_fixtures
"""
from __future__ import annotations

import hashlib
import io
import os
import struct

from PIL import Image

from importer.wonderdraft import stex

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "synthetic")


def stex_bytes(w: int, h: int, fmt_name: str = None, body: bytes = b"", bits: int = 0, flags: int = 0) -> bytes:
    fmt = stex.IMAGE_FORMATS.index(fmt_name) if fmt_name else 0
    return b"GDST" + struct.pack("<IIII", w, h, flags, fmt | bits) + body


def encoded_stex(w: int, h: int, tag: bytes, payloads, lossy: bool) -> bytes:
    bits = stex.FORMAT_BIT_LOSSY if lossy else stex.FORMAT_BIT_LOSSLESS
    if len(payloads) > 1:
        bits |= stex.FORMAT_BIT_HAS_MIPMAPS
    body = struct.pack("<I", len(payloads))
    for p in payloads:
        body += struct.pack("<I", len(tag) + len(p)) + tag + p
    return stex_bytes(w, h, None, body, bits)


# A BC1 colour block: c0 = pure red (565 0xF800), c1 = pure blue (0x001F); c0 > c1 so 4-colour
# mode. Index rows: row 0 -> 0 (red), row 1 -> 1 (blue), row 2 -> 2, row 3 -> 3.
BC1_RED_BLUE = struct.pack("<HHI", 0xF800, 0x001F, 0b11111111_10101010_01010101_00000000)


def build() -> dict:
    os.makedirs(OUT, exist_ok=True)
    files = {}

    # Lossy: WebP (lossless-encoded WebP so the expected pixels are exact).
    img = Image.new("RGBA", (4, 2), (10, 200, 30, 128))
    buf = io.BytesIO()
    img.save(buf, "WEBP", lossless=True)
    files["lossy_webp.stex"] = encoded_stex(4, 2, b"WEBP", [buf.getvalue()], lossy=True)

    # Raw formats, 2x2 unless noted. Pixel order: (0,0) (1,0) (0,1) (1,1).
    files["raw_rgba8.stex"] = stex_bytes(2, 2, "RGBA8", bytes([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 9, 9, 9, 9]))
    files["raw_rgb8.stex"] = stex_bytes(2, 2, "RGB8", bytes([255, 0, 0, 0, 255, 0, 0, 0, 255, 7, 8, 9]))
    files["raw_la8.stex"] = stex_bytes(2, 2, "LA8", bytes([100, 255, 50, 0, 25, 128, 0, 1]))
    files["raw_l8.stex"] = stex_bytes(2, 2, "L8", bytes([0, 85, 170, 255]))
    files["raw_rg8.stex"] = stex_bytes(2, 1, "RG8", bytes([255, 0, 0, 255]))
    files["raw_rgba4444.stex"] = stex_bytes(2, 1, "RGBA4444", struct.pack("<HH", 0xF00F, 0x0F80))
    files["raw_rgba5551.stex"] = stex_bytes(2, 1, "RGBA5551", struct.pack("<HH", 0xF801, 0x07C0))
    files["raw_rgbaf.stex"] = stex_bytes(1, 1, "RGBAF", struct.pack("<4f", 1.0, 0.5, 0.0, 1.0))
    files["raw_rgbh.stex"] = stex_bytes(1, 1, "RGBH", struct.pack("<3e", 0.0, 1.0, 2.0))
    # RGBE9995: mantissas (511, 0, 256), exponent 15 -> r = 511/512 ~ 1.0, b = 0.5
    files["raw_rgbe9995.stex"] = stex_bytes(1, 1, "RGBE9995", struct.pack("<I", 511 | (0 << 9) | (256 << 18) | (15 << 27)))
    # Mipmapped raw: 4x4 red, 2x2 green, 1x1 blue - level 0 must come back red.
    mips = bytes([255, 0, 0, 255]) * 16 + bytes([0, 255, 0, 255]) * 4 + bytes([0, 0, 255, 255])
    files["raw_rgba8_mipmapped.stex"] = stex_bytes(4, 4, "RGBA8", mips, stex.FORMAT_BIT_HAS_MIPMAPS)

    # VRAM formats (one 4x4 block each).
    files["vram_dxt1.stex"] = stex_bytes(4, 4, "DXT1", BC1_RED_BLUE)
    files["vram_dxt3.stex"] = stex_bytes(4, 4, "DXT3", b"\x88" * 8 + BC1_RED_BLUE)            # alpha 0x8 nibbles -> 136
    files["vram_dxt5.stex"] = stex_bytes(4, 4, "DXT5", bytes([255, 0]) + b"\x00" * 6 + BC1_RED_BLUE)  # all index 0 -> 255
    files["vram_rgtc_r.stex"] = stex_bytes(4, 4, "RGTC_R", bytes([200, 0]) + b"\x00" * 6)     # all index 0 -> R 200
    files["vram_rgtc_rg.stex"] = stex_bytes(4, 4, "RGTC_RG", bytes([200, 0]) + b"\x00" * 6 + bytes([60, 0]) + b"\x00" * 6)
    # BC7 mode 6 (byte 0 = 0x40): all-zero endpoints/indices -> opaque? no: alpha endpoints 0 -> (0,0,0,0)
    files["vram_bptc_rgba.stex"] = stex_bytes(4, 4, "BPTC_RGBA", b"\x40" + b"\x00" * 15)
    files["vram_bptc_rgbf.stex"] = stex_bytes(4, 4, "BPTC_RGBF", b"\x00" * 16)
    files["vram_etc.stex"] = stex_bytes(4, 4, "ETC", b"\x00" * 8)
    files["vram_etc2_rgba8.stex"] = stex_bytes(4, 4, "ETC2_RGBA8", bytes([255, 0x10]) + b"\x00" * 6 + b"\x00" * 8)
    files["vram_pvrtc4.stex"] = stex_bytes(8, 8, "PVRTC4", b"\x00" * 32)
    files["vram_dxt1_odd_size.stex"] = stex_bytes(3, 5, "DXT1", BC1_RED_BLUE * 2)  # 1x2 blocks, cropped

    # Failure cases the pipeline must quarantine, not crash on.
    files["bad_unknown_format.stex"] = b"GDST" + struct.pack("<IIII", 2, 2, 0, 99) + b"\x00" * 16
    files["bad_truncated_dxt5.stex"] = stex_bytes(8, 8, "DXT5", b"\x00" * 20)
    files["bad_lossless_tag.stex"] = encoded_stex(1, 1, b"JUNK", [b"\x00" * 8], lossy=False)
    files["bad_magic.wonderdraft_image"] = b"NOTANIMAGE" + b"\x00" * 22

    # .wonderdraft_image that is WebP rather than PNG (sniffed by magic).
    buf = io.BytesIO()
    Image.new("RGBA", (3, 3), (1, 2, 3, 255)).save(buf, "WEBP", lossless=True)
    files["webp.wonderdraft_image"] = buf.getvalue()

    # A tiny Godot 3 pck with two entries.
    files["tiny.pck"] = tiny_pck({"res://a.txt": b"hello", "res://dir/b.bin": b"\x01\x02\x03"})

    for name, data in files.items():
        with open(os.path.join(OUT, name), "wb") as f:
            f.write(data)
    return files


def tiny_pck(entries: dict) -> bytes:
    head = b"GDPC" + struct.pack("<IIII", 1, 3, 0, 0) + b"\x00" * 64 + struct.pack("<I", len(entries))
    table = b""
    names = []
    for p in entries:
        raw = p.encode()
        pad = raw + b"\0" * ((4 - len(raw) % 4) % 4 or 0)
        names.append(pad)
    table_size = sum(4 + len(n) + 16 + 16 for n in names)
    offset = len(head) + table_size
    blobs = b""
    for (p, data), n in zip(entries.items(), names):
        table += struct.pack("<I", len(n)) + n + struct.pack("<QQ", offset + len(blobs), len(data)) + hashlib.md5(data).digest()
        blobs += data
    return head + table + blobs


if __name__ == "__main__":
    for k in sorted(build()):
        print(k)
