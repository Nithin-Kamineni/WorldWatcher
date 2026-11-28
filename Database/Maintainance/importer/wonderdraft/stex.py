"""Step 4: decode Godot 3.0 StreamTexture (``.stex``) and ``.wonderdraft_image`` to PIL images.

StreamTexture layout, from Godot 3.0 ``scene/resources/texture.cpp``
``StreamTexture::_load_data`` and ``texture.h`` ``FormatBits``::

    'GDST'
    u32 width                (3.1+ splits this into u16 width + u16 custom width;
    u32 height                the bytes are identical whenever custom == 0)
    u32 texture flags        (Texture::Flags: mipmaps/repeat/filter/...)
    u32 data format          low 20 bits = Image::Format, high bits = FormatBits:
                               1<<20 LOSSLESS   1<<21 LOSSY   1<<22 STREAM
                               1<<23 HAS_MIPMAPS 1<<24 DETECT_3D
                               1<<25 DETECT_SRGB 1<<26 DETECT_NORMAL
    LOSSLESS / LOSSY:
        u32 mipmap count, then per level: u32 size + payload
        payload = 4-byte tag ('PNG ' / 'WEBP') + the encoded file
    otherwise (raw and VRAM-compressed alike):
        level 0 .. N of Image::Format data back to back (N = full chain if HAS_MIPMAPS)

We keep mip level 0 only. Every decoder returns a PIL ``Image`` in RGBA, LA, RGB or L;
unknown input raises ``DecodeError`` with a reason, which the pipeline quarantines.
"""
from __future__ import annotations

import io
import math
import struct
from dataclasses import dataclass, field
from typing import Callable, Dict, Optional, Tuple

from PIL import Image

STEX_MAGIC = b"GDST"

FORMAT_MASK_IMAGE_FORMAT = (1 << 20) - 1
FORMAT_BIT_LOSSLESS = 1 << 20
FORMAT_BIT_LOSSY = 1 << 21
FORMAT_BIT_STREAM = 1 << 22
FORMAT_BIT_HAS_MIPMAPS = 1 << 23
FORMAT_BIT_DETECT_3D = 1 << 24
FORMAT_BIT_DETECT_SRGB = 1 << 25
FORMAT_BIT_DETECT_NORMAL = 1 << 26

# Godot 3.0 core/image.h, enum Format, in order.
IMAGE_FORMATS = [
    "L8", "LA8", "R8", "RG8", "RGB8", "RGBA8", "RGBA4444", "RGBA5551",
    "RF", "RGF", "RGBF", "RGBAF", "RH", "RGH", "RGBH", "RGBAH", "RGBE9995",
    "DXT1", "DXT3", "DXT5", "RGTC_R", "RGTC_RG", "BPTC_RGBA", "BPTC_RGBF", "BPTC_RGBFU",
    "PVRTC2", "PVRTC2A", "PVRTC4", "PVRTC4A", "ETC",
    "ETC2_R11", "ETC2_R11S", "ETC2_RG11", "ETC2_RG11S", "ETC2_RGB8", "ETC2_RGBA8", "ETC2_RGB8A1",
]

# Bytes per pixel for the uncompressed formats.
PIXEL_BYTES = {
    "L8": 1, "LA8": 2, "R8": 1, "RG8": 2, "RGB8": 3, "RGBA8": 4, "RGBA4444": 2, "RGBA5551": 2,
    "RF": 4, "RGF": 8, "RGBF": 12, "RGBAF": 16, "RH": 2, "RGH": 4, "RGBH": 6, "RGBAH": 8,
    "RGBE9995": 4,
}
# Bytes per 4x4 block for the block-compressed formats (PVRTC handled separately).
BLOCK_BYTES = {
    "DXT1": 8, "DXT3": 16, "DXT5": 16, "RGTC_R": 8, "RGTC_RG": 16,
    "BPTC_RGBA": 16, "BPTC_RGBF": 16, "BPTC_RGBFU": 16,
    "ETC": 8, "ETC2_R11": 8, "ETC2_R11S": 8, "ETC2_RG11": 16, "ETC2_RG11S": 16,
    "ETC2_RGB8": 8, "ETC2_RGBA8": 16, "ETC2_RGB8A1": 8,
}
# Formats whose data carries an alpha channel (used by validate's "alpha where expected").
ALPHA_FORMATS = {
    "LA8", "RGBA8", "RGBA4444", "RGBA5551", "RGBAF", "RGBAH", "DXT1", "DXT3", "DXT5",
    "BPTC_RGBA", "PVRTC2A", "PVRTC4A", "ETC2_RGBA8", "ETC2_RGB8A1",
}


class DecodeError(ValueError):
    pass


@dataclass
class StexHeader:
    width: int
    height: int
    flags: int
    data_format: int
    width_custom: int = 0   # the 3.1+ reading of the same bytes; 0 in every 3.0 file
    height_custom: int = 0

    @property
    def image_format(self) -> int:
        return self.data_format & FORMAT_MASK_IMAGE_FORMAT

    @property
    def lossless(self) -> bool:
        return bool(self.data_format & FORMAT_BIT_LOSSLESS)

    @property
    def lossy(self) -> bool:
        return bool(self.data_format & FORMAT_BIT_LOSSY)

    @property
    def has_mipmaps(self) -> bool:
        return bool(self.data_format & FORMAT_BIT_HAS_MIPMAPS)

    @property
    def kind(self) -> str:
        """The decoder family: lossless / lossy / vram:<fmt> / raw:<fmt> / unknown:<n>."""
        if self.lossless:
            return "lossless"
        if self.lossy:
            return "lossy"
        idx = self.image_format
        if idx >= len(IMAGE_FORMATS):
            return f"unknown:{idx}"
        name = IMAGE_FORMATS[idx]
        return ("raw:" if name in PIXEL_BYTES else "vram:") + name

    def bits(self) -> list:
        names = []
        for bit, n in ((FORMAT_BIT_LOSSLESS, "lossless"), (FORMAT_BIT_LOSSY, "lossy"),
                       (FORMAT_BIT_STREAM, "stream"), (FORMAT_BIT_HAS_MIPMAPS, "mipmaps"),
                       (FORMAT_BIT_DETECT_3D, "detect_3d"), (FORMAT_BIT_DETECT_SRGB, "detect_srgb"),
                       (FORMAT_BIT_DETECT_NORMAL, "detect_normal")):
            if self.data_format & bit:
                names.append(n)
        return names


@dataclass
class Decoded:
    image: Image.Image
    decoder: str                       # e.g. 'stex:lossless', 'stex:vram:DXT5', 'wdimg:png'
    expected_size: Optional[Tuple[int, int]]  # from the container metadata
    alpha_expected: bool
    mip_levels: int = 1
    notes: list = field(default_factory=list)
    header: Optional[StexHeader] = None


def parse_header(data: bytes) -> StexHeader:
    if len(data) < 20 or data[:4] != STEX_MAGIC:
        raise DecodeError("not a StreamTexture (missing GDST magic)")
    w, h, flags, df = struct.unpack_from("<IIII", data, 4)
    wc, hc = (w >> 16) & 0xFFFF, (h >> 16) & 0xFFFF
    return StexHeader(w & 0xFFFF if wc else w, h & 0xFFFF if hc else h, flags, df, wc, hc)


# --------------------------------------------------------------------------- sizes

def level_size(fmt: str, w: int, h: int) -> int:
    if fmt in PIXEL_BYTES:
        return w * h * PIXEL_BYTES[fmt]
    if fmt in BLOCK_BYTES:
        return ((w + 3) // 4) * ((h + 3) // 4) * BLOCK_BYTES[fmt]
    if fmt in ("PVRTC2", "PVRTC2A"):
        return max(w, 16) * max(h, 8) // 4
    if fmt in ("PVRTC4", "PVRTC4A"):
        return max(w, 8) * max(h, 8) // 2
    raise DecodeError(f"no size rule for format {fmt}")


def mip_chain_size(fmt: str, w: int, h: int) -> Tuple[int, int]:
    """(total bytes, levels) of a full mip chain down to 1x1, like Image::get_image_data_size."""
    total, levels = 0, 0
    while True:
        total += level_size(fmt, w, h)
        levels += 1
        if w == 1 and h == 1:
            break
        w, h = max(1, w // 2), max(1, h // 2)
    return total, levels


# --------------------------------------------------------------------------- raw decoders

def _from_rgba_bytes(buf: bytes, w: int, h: int) -> Image.Image:
    return Image.frombytes("RGBA", (w, h), buf)


def _unit(v: float) -> int:
    if v != v:  # NaN
        return 0
    return max(0, min(255, int(round(v * 255.0))))


def _decode_float(fmt: str, buf: bytes, w: int, h: int) -> Image.Image:
    half = fmt.endswith("H")
    ch = {"RF": 1, "RGF": 2, "RGBF": 3, "RGBAF": 4, "RH": 1, "RGH": 2, "RGBH": 3, "RGBAH": 4}[fmt]
    vals = struct.unpack("<%d%s" % (w * h * ch, "e" if half else "f"), buf)
    out = bytearray(w * h * 4)
    for i in range(w * h):
        px = vals[i * ch:(i + 1) * ch]
        r = px[0]
        g = px[1] if ch > 1 else 0.0
        b = px[2] if ch > 2 else 0.0
        a = px[3] if ch > 3 else 1.0
        out[i * 4:i * 4 + 4] = bytes((_unit(r), _unit(g), _unit(b), _unit(a)))
    img = _from_rgba_bytes(bytes(out), w, h)
    return img if ch == 4 else img.convert("RGB")


def _decode_rgbe9995(buf: bytes, w: int, h: int) -> Image.Image:
    out = bytearray(w * h * 3)
    for i, (v,) in enumerate(struct.iter_unpack("<I", buf)):
        r, g, b, e = v & 0x1FF, (v >> 9) & 0x1FF, (v >> 18) & 0x1FF, (v >> 27) & 0x1F
        scale = 2.0 ** (e - 15 - 9)
        out[i * 3:i * 3 + 3] = bytes((_unit(r * scale), _unit(g * scale), _unit(b * scale)))
    return Image.frombytes("RGB", (w, h), bytes(out))


def _decode_packed16(fmt: str, buf: bytes, w: int, h: int) -> Image.Image:
    # Matches Godot 3 Image::get_pixel: the u16 is read native (little) endian.
    out = bytearray(w * h * 4)
    for i, (u,) in enumerate(struct.iter_unpack("<H", buf)):
        if fmt == "RGBA4444":
            px = (((u >> 12) & 0xF) * 17, ((u >> 8) & 0xF) * 17, ((u >> 4) & 0xF) * 17, (u & 0xF) * 17)
        else:  # RGBA5551
            px = (((u >> 11) & 0x1F) * 255 // 31, ((u >> 6) & 0x1F) * 255 // 31,
                  ((u >> 1) & 0x1F) * 255 // 31, 255 if u & 1 else 0)
        out[i * 4:i * 4 + 4] = bytes(px)
    return _from_rgba_bytes(bytes(out), w, h)


def decode_raw(fmt: str, buf: bytes, w: int, h: int) -> Image.Image:
    need = level_size(fmt, w, h)
    if len(buf) < need:
        raise DecodeError(f"raw {fmt}: need {need} bytes for {w}x{h}, have {len(buf)}")
    buf = bytes(buf[:need])
    if fmt == "L8":
        return Image.frombytes("L", (w, h), buf)
    if fmt == "LA8":
        return Image.frombytes("LA", (w, h), buf)
    if fmt == "R8":
        return Image.merge("RGB", (Image.frombytes("L", (w, h), buf),
                                   Image.new("L", (w, h), 0), Image.new("L", (w, h), 0)))
    if fmt == "RG8":
        rg = Image.frombytes("LA", (w, h), buf)
        r, g = rg.split()
        return Image.merge("RGB", (r, g, Image.new("L", (w, h), 0)))
    if fmt == "RGB8":
        return Image.frombytes("RGB", (w, h), buf)
    if fmt == "RGBA8":
        return Image.frombytes("RGBA", (w, h), buf)
    if fmt in ("RGBA4444", "RGBA5551"):
        return _decode_packed16(fmt, buf, w, h)
    if fmt == "RGBE9995":
        return _decode_rgbe9995(buf, w, h)
    if fmt in ("RF", "RGF", "RGBF", "RGBAF", "RH", "RGH", "RGBH", "RGBAH"):
        return _decode_float(fmt, buf, w, h)
    raise DecodeError(f"no raw decoder for {fmt}")


# --------------------------------------------------------------------------- VRAM decoders

def _t2d(name: str, *extra) -> Callable[[bytes, int, int], Image.Image]:
    def run(buf: bytes, w: int, h: int) -> Image.Image:
        import texture2ddecoder  # optional dependency, only needed for VRAM formats
        bgra = getattr(texture2ddecoder, name)(buf, w, h, *extra)
        return Image.frombytes("RGBA", (w, h), bgra, "raw", "BGRA")
    return run


def _pillow_bcn(n: int) -> Callable[[bytes, int, int], Image.Image]:
    def run(buf: bytes, w: int, h: int) -> Image.Image:
        # Pillow's BCn decoder wants whole blocks: decode on the padded size, then crop.
        pw, ph = (w + 3) // 4 * 4, (h + 3) // 4 * 4
        return Image.frombytes("RGBA", (pw, ph), buf, "bcn", n).crop((0, 0, w, h))
    return run


VRAM_DECODERS: Dict[str, Callable[[bytes, int, int], Image.Image]] = {
    "DXT1": _t2d("decode_bc1"),
    "DXT3": _pillow_bcn(2),        # texture2ddecoder has no BC2; Pillow does
    "DXT5": _t2d("decode_bc3"),
    "RGTC_R": _t2d("decode_bc4"),
    "RGTC_RG": _t2d("decode_bc5"),
    "BPTC_RGBA": _t2d("decode_bc7"),
    "BPTC_RGBF": _t2d("decode_bc6"),
    "BPTC_RGBFU": _t2d("decode_bc6"),
    "PVRTC2": _t2d("decode_pvrtc", True),
    "PVRTC2A": _t2d("decode_pvrtc", True),
    "PVRTC4": _t2d("decode_pvrtc", False),
    "PVRTC4A": _t2d("decode_pvrtc", False),
    "ETC": _t2d("decode_etc1"),
    "ETC2_R11": _t2d("decode_eacr"),
    "ETC2_R11S": _t2d("decode_eacr_signed"),
    "ETC2_RG11": _t2d("decode_eacrg"),
    "ETC2_RG11S": _t2d("decode_eacrg_signed"),
    "ETC2_RGB8": _t2d("decode_etc2"),
    "ETC2_RGBA8": _t2d("decode_etc2a8"),
    "ETC2_RGB8A1": _t2d("decode_etc2a1"),
}


def decode_vram(fmt: str, buf: bytes, w: int, h: int) -> Image.Image:
    need = level_size(fmt, w, h)
    if len(buf) < need:
        raise DecodeError(f"vram {fmt}: need {need} bytes for {w}x{h}, have {len(buf)}")
    dec = VRAM_DECODERS.get(fmt)
    if dec is None:
        raise DecodeError(f"no VRAM decoder for {fmt}")
    img = dec(bytes(buf[:need]), w, h)
    return img if fmt in ALPHA_FORMATS else img.convert("RGB")


# --------------------------------------------------------------------------- encoded payloads

def sniff(data: bytes) -> str:
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    if data[:3] == b"\xff\xd8\xff":
        return "jpeg"
    if data[:4] == STEX_MAGIC:
        return "stex"
    if data[:2] == b"BM":
        return "bmp"
    if data[:4] in (b"DDS ",):
        return "dds"
    return "unknown"


def png_has_alpha_info(data: bytes) -> Optional[bool]:
    """Whether a PNG declares alpha (colour type 4/6, or a tRNS chunk). None if not a PNG."""
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    pos, ctype, trns = 8, None, False
    while pos + 8 <= len(data):
        ln, tag = struct.unpack_from(">I4s", data, pos)
        if tag == b"IHDR":
            ctype = data[pos + 8 + 9]
        elif tag == b"tRNS":
            trns = True
        elif tag in (b"IDAT", b"IEND"):
            if tag == b"IEND" or ctype is not None:
                break
        pos += 12 + ln
    if ctype is None:
        return None
    return ctype in (4, 6) or trns


def png_ihdr_size(data: bytes) -> Optional[Tuple[int, int]]:
    if data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        return None
    return struct.unpack_from(">II", data, 16)


def png_trailing_bytes(data: bytes) -> int:
    """Bytes after the IEND chunk (0 for a clean PNG, -1 if IEND is missing)."""
    i = data.rfind(b"IEND")
    if i < 0:
        return -1
    return len(data) - (i + 4 + 4)


def _open_encoded(payload: bytes, what: str) -> Image.Image:
    try:
        img = Image.open(io.BytesIO(payload))
        img.load()
    except Exception as exc:  # noqa: BLE001 - any Pillow failure is a decode failure
        raise DecodeError(f"{what}: Pillow could not decode ({exc})") from exc
    return img


def _normalise_mode(img: Image.Image) -> Image.Image:
    if img.mode in ("RGBA", "RGB", "LA", "L"):
        return img
    if img.mode == "P":
        return img.convert("RGBA" if "transparency" in img.info else "RGB")
    if img.mode in ("I;16", "I", "F"):
        return img.convert("L")
    if img.mode == "PA":
        return img.convert("RGBA")
    return img.convert("RGBA")


def decode_lossless_payload(payload: bytes) -> "tuple[Image.Image, Optional[bool]]":
    tag, body = payload[:4], payload[4:]
    if tag == b"PNG ":
        return _normalise_mode(_open_encoded(body, "PNG payload")), png_has_alpha_info(body)
    # Be forgiving: an untagged PNG.
    if sniff(payload) == "png":
        return _normalise_mode(_open_encoded(payload, "PNG payload")), png_has_alpha_info(payload)
    raise DecodeError(f"lossless payload tag {tag!r} is not 'PNG '")


def decode_lossy_payload(payload: bytes) -> Image.Image:
    tag, body = payload[:4], payload[4:]
    if tag == b"WEBP" and sniff(body) == "webp":
        return _normalise_mode(_open_encoded(body, "WebP payload"))
    if sniff(payload) == "webp":
        return _normalise_mode(_open_encoded(payload, "WebP payload"))
    # Godot 3.0's lossy packer writes 'WEBP' + the raw VP8 stream inside a RIFF; anything else is unknown.
    raise DecodeError(f"lossy payload tag {tag!r} / body {body[:12]!r} is not WebP")


# --------------------------------------------------------------------------- entry points

def decode_stex(data: bytes) -> Decoded:
    hdr = parse_header(data)
    w, h = hdr.width, hdr.height
    if w == 0 or h == 0:
        raise DecodeError(f"zero-sized texture {w}x{h}")
    pos = 20
    if hdr.lossless or hdr.lossy:
        if len(data) < pos + 8:
            raise DecodeError("truncated before mipmap table")
        mips, size = struct.unpack_from("<II", data, pos)
        pos += 8
        if mips < 1:
            raise DecodeError(f"mipmap count {mips}")
        payload = data[pos:pos + size]
        if len(payload) != size:
            raise DecodeError(f"level 0 payload truncated ({len(payload)} of {size})")
        notes = []
        # Walk the remaining levels so a truncated file is caught, not ignored.
        p = pos + size
        for lvl in range(1, mips):
            if p + 4 > len(data):
                raise DecodeError(f"truncated at mip level {lvl}")
            (sz,) = struct.unpack_from("<I", data, p)
            p += 4 + sz
        if p != len(data):
            notes.append(f"{len(data) - p} trailing bytes after the last mip level")
        if hdr.lossless:
            img, alpha = decode_lossless_payload(payload)
            alpha_expected = bool(alpha)
        else:
            img = decode_lossy_payload(payload)
            alpha_expected = img.mode in ("RGBA", "LA")
        return Decoded(img, "stex:" + hdr.kind, (w, h), alpha_expected, mips, notes, hdr)

    kind = hdr.kind
    if kind.startswith("unknown"):
        raise DecodeError(f"unknown Image::Format {hdr.image_format} (data format 0x{hdr.data_format:08x})")
    fmt = kind.split(":", 1)[1]
    body = data[pos:]
    notes = []
    levels = 1
    if hdr.has_mipmaps:
        total, levels = mip_chain_size(fmt, w, h)
        if len(body) != total:
            notes.append(f"mip chain is {len(body)} bytes, expected {total} for {levels} levels")
    elif len(body) != level_size(fmt, w, h):
        notes.append(f"body is {len(body)} bytes, expected {level_size(fmt, w, h)}")
    img = decode_raw(fmt, body, w, h) if kind.startswith("raw:") else decode_vram(fmt, body, w, h)
    return Decoded(img, "stex:" + kind, (w, h), fmt in ALPHA_FORMATS, levels, notes, hdr)


def decode_wonderdraft_image(data: bytes) -> Decoded:
    """``.wonderdraft_image``: sniff and decode. PNG/WebP/JPEG/BMP via Pillow, GDST via decode_stex."""
    kind = sniff(data)
    if kind == "stex":
        d = decode_stex(data)
        d.decoder = "wdimg:" + d.decoder
        return d
    if kind == "png":
        img = _normalise_mode(_open_encoded(data, "PNG"))
        notes = []
        trail = png_trailing_bytes(data)
        if trail > 0:
            notes.append(f"{trail} bytes after IEND")
        elif trail < 0:
            notes.append("no IEND chunk")
        return Decoded(img, "wdimg:png", png_ihdr_size(data), bool(png_has_alpha_info(data)), 1, notes)
    if kind in ("webp", "jpeg", "bmp"):
        img = _normalise_mode(_open_encoded(data, kind))
        return Decoded(img, "wdimg:" + kind, img.size, img.mode in ("RGBA", "LA"))
    raise DecodeError(f"unrecognised .wonderdraft_image magic {data[:8].hex()}")


def decode_png_file(data: bytes) -> Decoded:
    d = decode_wonderdraft_image(data)
    d.decoder = d.decoder.replace("wdimg:", "file:")
    return d
