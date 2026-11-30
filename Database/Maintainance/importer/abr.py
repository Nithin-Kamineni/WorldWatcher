"""Photoshop brush (.abr) reader (Plan/09 ART3): the sampled brush tips of a brush file, as
greyscale masks, so K. M. Alexander's older sets that ship only an .abr can become editor stamps.

Formats read (the same ones GIMP reads, ``app/core/gimpbrush-load.c``):

* **v1 / v2** - ``u16 version, u16 count``, then per brush ``u16 type, u32 size`` and, for a
  sampled brush (type 2): ``u32 misc, u16 spacing, [v2: UCS-2 name], u8 antialias, 4 x u16 short
  bounds, 4 x u32 bounds (top, left, bottom, right), u16 depth, u8 compression`` and the pixels.
  Computed brushes (type 1, an ellipse described by numbers) have no pixels and are skipped.
* **v6 / v7 / v10** (Photoshop 7 and later) - ``u16 version, u16 subversion (1 | 2)``, then tagged
  ``8BIM`` sections; the ``samp`` section holds the sampled tips: ``u32 size`` (padded to 4), a
  key + header we skip (47 bytes for subversion 1, 301 for 2), ``4 x u32 bounds, u16 depth,
  u8 compression`` and the pixels. Names live in the ``desc`` action descriptor, which is not
  parsed: tips are named by index. ``patt`` (pattern) sections are ignored - a brush that is all
  pattern and no sample (Ende's "littoral edger") yields no tips.

Pixels: 8-bit only, raw (compression 0) or PackBits RLE (compression 1: a u16 byte count per row,
then per row ``n >= 0: copy n + 1 literal bytes; n < 0: repeat the next byte 1 - n times;
-128: no-op``). 16-bit tips are skipped and reported, not guessed at.

A tip's value is coverage: 0 = no paint, 255 = full paint. ``tip_to_rgba`` turns that into black
ink with the coverage as alpha - the same thing the luminance -> alpha rule in the asset bank's
symbol seeder gives for a black-on-white scan, so both kinds of source end up identical.

Pure: bytes in, tips out. Downloads are untrusted data and this only ever reads them; every
length is bounds-checked, and an unreadable file raises ``AbrError`` rather than misreading.

    Database/Maintainance/.venv/Scripts/python.exe -I -m importer.abr <file.abr> <out dir>
"""
from __future__ import annotations

import io
import os
import struct
import sys
from dataclasses import dataclass, field
from typing import List, Optional, Tuple

#: Refuse anything bigger: no real brush tip is, and it bounds memory on hostile input.
MAX_SIDE = 10000
MAX_PIXELS = 50_000_000


class AbrError(ValueError):
    """The file is not a brush file this reader understands (the message says why)."""


@dataclass
class BrushTip:
    index: int
    name: str
    width: int
    height: int
    #: width * height bytes, row-major, 0 = transparent, 255 = full ink.
    pixels: bytes
    version: int


@dataclass
class AbrFile:
    version: int
    subversion: int
    tips: List[BrushTip] = field(default_factory=list)
    #: Human-readable notes about what was skipped (computed brushes, 16-bit tips, ...).
    skipped: List[str] = field(default_factory=list)


class _Reader:
    def __init__(self, data: bytes):
        self.data = data
        self.pos = 0

    def need(self, n: int) -> None:
        if n < 0 or self.pos + n > len(self.data):
            raise AbrError(f"truncated at byte {self.pos} (wanted {n} more of {len(self.data)})")

    def take(self, n: int) -> bytes:
        self.need(n)
        b = self.data[self.pos:self.pos + n]
        self.pos += n
        return b

    def u8(self) -> int:
        return self.take(1)[0]

    def u16(self) -> int:
        return struct.unpack(">H", self.take(2))[0]

    def u32(self) -> int:
        return struct.unpack(">I", self.take(4))[0]

    def i32(self) -> int:
        return struct.unpack(">i", self.take(4))[0]

    def skip(self, n: int) -> None:
        self.need(n)
        self.pos += n

    def ucs2(self) -> str:
        n = self.u32()
        if n > 4096:
            raise AbrError(f"implausible name length {n}")
        return self.take(2 * n).decode("utf-16-be", errors="replace").rstrip("\x00")


def rle_decode(r: _Reader, width: int, height: int) -> bytes:
    """PackBits rows as stored in .abr / .psd: a u16 compressed length per row, then the rows."""
    lengths = [r.u16() for _ in range(height)]
    out = bytearray()
    for row, n_bytes in enumerate(lengths):
        end = r.pos + n_bytes
        r.need(n_bytes)
        line = bytearray()
        while r.pos < end:
            n = r.u8()
            if n >= 128:
                n -= 256
            if n == -128:
                continue
            if n < 0:
                if r.pos >= end:
                    raise AbrError(f"RLE run past the end of row {row}")
                line += bytes([r.u8()]) * (1 - n)
            else:
                if r.pos + n + 1 > end:
                    raise AbrError(f"RLE literal past the end of row {row}")
                line += r.take(n + 1)
        if len(line) < width:  # a short row: pad (Photoshop never writes one, but be lenient)
            line += bytes(width - len(line))
        out += line[:width]
    return bytes(out)


def _read_pixels(r: _Reader, top: int, left: int, bottom: int, right: int, depth: int, compress: int,
                 label: str, skipped: List[str]) -> Optional[Tuple[int, int, bytes]]:
    width, height = right - left, bottom - top
    if width <= 0 or height <= 0 or width > MAX_SIDE or height > MAX_SIDE or width * height > MAX_PIXELS:
        raise AbrError(f"{label}: implausible size {width}x{height}")
    if depth != 8:
        skipped.append(f"{label}: {depth}-bit tip ({width}x{height}) - only 8-bit is read")
        return None
    if compress == 0:
        return width, height, r.take(width * height)
    if compress == 1:
        return width, height, rle_decode(r, width, height)
    raise AbrError(f"{label}: unknown compression {compress}")


def _parse_v12(r: _Reader, version: int) -> AbrFile:
    count = r.u16()
    f = AbrFile(version, 0)
    for i in range(count):
        btype = r.u16()
        size = r.u32()
        start = r.pos
        r.need(size)
        label = f"brush {i}"
        if btype == 1:
            f.skipped.append(f"{label}: computed brush (no pixels)")
        elif btype == 2:
            r.u32()  # misc
            r.u16()  # spacing
            name = r.ucs2() if version == 2 else ""
            r.u8()  # antialias
            r.skip(8)  # short bounds
            top, left, bottom, right = r.i32(), r.i32(), r.i32(), r.i32()
            depth = r.u16()
            compress = r.u8()
            got = _read_pixels(r, top, left, bottom, right, depth, compress, label, f.skipped)
            if got:
                w, h, px = got
                f.tips.append(BrushTip(len(f.tips), name or f"tip-{i + 1:03d}", w, h, px, version))
        else:
            f.skipped.append(f"{label}: unknown brush type {btype}")
        r.pos = start + size
    return f


def _parse_v6(r: _Reader, version: int) -> AbrFile:
    sub = r.u16()
    if sub not in (1, 2):
        raise AbrError(f"ABR v{version} subversion {sub} is not 1 or 2")
    f = AbrFile(version, sub)
    found_samp = False
    while r.pos + 12 <= len(r.data):
        sig = r.take(4)
        if sig not in (b"8BIM", b"8B64"):
            raise AbrError(f"expected an 8BIM section at byte {r.pos - 4}, got {sig!r}")
        tag = r.take(4)
        size = r.u32() if sig == b"8BIM" else struct.unpack(">Q", r.take(8))[0]
        start = r.pos
        r.need(size)
        if tag == b"samp":
            found_samp = True
            end = start + size
            i = 0
            while r.pos + 4 <= end:
                bsize = r.u32()
                padded = bsize + (-bsize % 4)
                bstart = r.pos
                if bsize == 0 or bstart + bsize > end:
                    break
                label = f"sample {i}"
                try:
                    r.skip(47 if sub == 1 else 301)
                    top, left, bottom, right = r.i32(), r.i32(), r.i32(), r.i32()
                    depth = r.u16()
                    compress = r.u8()
                    got = _read_pixels(r, top, left, bottom, right, depth, compress, label, f.skipped)
                except AbrError as exc:
                    f.skipped.append(f"{label}: {exc}")
                    got = None
                if got:
                    w, h, px = got
                    f.tips.append(BrushTip(len(f.tips), f"tip-{i + 1:03d}", w, h, px, version))
                i += 1
                r.pos = min(bstart + padded, end)
        elif tag not in (b"desc", b"phry"):  # names / presets: not needed
            f.skipped.append(f"section {tag.decode('latin-1')}: not read")
        r.pos = start + size
        # Sections are padded to 4 bytes with zeros (seen after 'patt'); size excludes the padding.
        for _ in range(3):
            if r.pos < len(r.data) and r.data[r.pos:r.pos + 2] != b"8B" and r.data[r.pos] == 0:
                r.pos += 1
    if not found_samp:
        f.skipped.append("no samp section (a pattern-only or computed-only brush file)")
    elif not f.tips and not any(s.startswith("sample ") for s in f.skipped):
        f.skipped.append("samp section is empty (a pattern-only brush file)")
    return f


def parse(data: bytes) -> AbrFile:
    """Every sampled 8-bit tip in an .abr file. Raises AbrError on a format it doesn't read."""
    r = _Reader(data)
    if len(data) < 4:
        raise AbrError("too short to be a brush file")
    version = r.u16()
    if version in (1, 2):
        return _parse_v12(r, version)
    if version in (6, 7, 10):
        return _parse_v6(r, version)
    raise AbrError(f"ABR version {version} is not read (1, 2, 6, 7, 10 are)")


def parse_file(path: str) -> AbrFile:
    with open(path, "rb") as fh:
        return parse(fh.read())


def tip_to_rgba(tip: BrushTip):
    """The tip as a PIL RGBA image: black ink, coverage as alpha."""
    from PIL import Image

    alpha = Image.frombytes("L", (tip.width, tip.height), tip.pixels)
    out = Image.new("RGBA", (tip.width, tip.height), (0, 0, 0, 0))
    out.putalpha(alpha)
    return out


def tip_to_png(tip: BrushTip) -> bytes:
    buf = io.BytesIO()
    tip_to_rgba(tip).save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def main(argv=None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if len(argv) != 2:
        print("usage: python -I -m importer.abr <file.abr> <out dir>")
        return 2
    src, out = argv
    try:
        f = parse_file(src)
    except AbrError as exc:
        print(f"{src}: not read - {exc}")
        return 1
    os.makedirs(out, exist_ok=True)
    stem = os.path.splitext(os.path.basename(src))[0]
    for t in f.tips:
        with open(os.path.join(out, f"{stem}-{t.index + 1:03d}.png"), "wb") as fh:
            fh.write(tip_to_png(t))
    print(f"{src}: ABR v{f.version}.{f.subversion}, {len(f.tips)} tips written, {len(f.skipped)} skipped")
    for s in f.skipped[:20]:
        print("  skipped " + s)
    return 0


if __name__ == "__main__":
    sys.exit(main())
