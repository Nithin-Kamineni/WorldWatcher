"""One test (or more) per decoder. fixtures/pack/ = real entries copied out of Wonderdraft.pck;
fixtures/synthetic/ = hand-built textures for formats the pack does not use (make_fixtures.py)."""
from __future__ import annotations

import io
import os

import pytest
from PIL import Image

from importer.wonderdraft import stex

HERE = os.path.dirname(os.path.abspath(__file__))
PACK = os.path.join(HERE, "fixtures", "pack")
SYN = os.path.join(HERE, "fixtures", "synthetic")


def load(folder, name):
    with open(os.path.join(folder, name), "rb") as f:
        return f.read()


def px(img):
    return list(img.getdata())


# ------------------------------------------------------------------ header

def test_header_godot30_u32_sizes():
    h = stex.parse_header(load(PACK, "lossless_align_right.stex"))
    assert (h.width, h.height) == (32, 32)
    assert h.width_custom == 0 and h.height_custom == 0
    assert h.lossless and not h.lossy and not h.has_mipmaps
    assert h.kind == "lossless"
    assert "detect_srgb" in h.bits()


def test_header_rejects_non_gdst():
    with pytest.raises(stex.DecodeError):
        stex.parse_header(b"RIFF" + b"\0" * 20)


# ------------------------------------------------------------------ lossless (real pack entries)

def test_lossless_png_payload_from_pack():
    d = stex.decode_stex(load(PACK, "lossless_align_right.stex"))
    assert d.decoder == "stex:lossless"
    assert d.image.size == d.expected_size == (32, 32)
    assert d.mip_levels == 1 and not d.notes


def test_lossless_mipmapped_keeps_level0():
    d = stex.decode_stex(load(PACK, "lossless_mipmapped_move_label.stex"))
    assert d.header.has_mipmaps
    assert d.mip_levels == 6          # 32 -> 16 -> 8 -> 4 -> 2 -> 1
    assert d.image.size == (32, 32)   # level 0, not a smaller level
    assert not d.notes                # every level walked, no trailing bytes


def test_lossless_bad_tag_is_decode_error():
    with pytest.raises(stex.DecodeError, match="PNG"):
        stex.decode_stex(load(SYN, "bad_lossless_tag.stex"))


# ------------------------------------------------------------------ lossy

def test_lossy_webp_payload():
    d = stex.decode_stex(load(SYN, "lossy_webp.stex"))
    assert d.decoder == "stex:lossy"
    assert d.image.size == (4, 2)
    assert px(d.image.convert("RGBA"))[0] == (10, 200, 30, 128)
    assert d.alpha_expected


# ------------------------------------------------------------------ raw formats

@pytest.mark.parametrize("name, mode, size, first", [
    ("raw_rgba8.stex", "RGBA", (2, 2), [(255, 0, 0, 255), (0, 255, 0, 128), (0, 0, 255, 0), (9, 9, 9, 9)]),
    ("raw_rgb8.stex", "RGB", (2, 2), [(255, 0, 0), (0, 255, 0), (0, 0, 255), (7, 8, 9)]),
    ("raw_la8.stex", "LA", (2, 2), [(100, 255), (50, 0), (25, 128), (0, 1)]),
    ("raw_l8.stex", "L", (2, 2), [0, 85, 170, 255]),
    ("raw_rg8.stex", "RGB", (2, 1), [(255, 0, 0), (0, 255, 0)]),
    ("raw_rgba4444.stex", "RGBA", (2, 1), [(255, 0, 0, 255), (0, 255, 136, 0)]),
    ("raw_rgba5551.stex", "RGBA", (2, 1), [(255, 0, 0, 255), (0, 255, 0, 0)]),
    ("raw_rgbaf.stex", "RGBA", (1, 1), [(255, 128, 0, 255)]),
    ("raw_rgbh.stex", "RGB", (1, 1), [(0, 255, 255)]),
    ("raw_rgbe9995.stex", "RGB", (1, 1), [(255, 0, 128)]),
])
def test_raw_formats(name, mode, size, first):
    d = stex.decode_stex(load(SYN, name))
    assert d.decoder.startswith("stex:raw:")
    assert d.image.mode == mode and d.image.size == size
    assert px(d.image)[:len(first)] == first
    assert not d.notes


def test_raw_mipmapped_keeps_level0():
    d = stex.decode_stex(load(SYN, "raw_rgba8_mipmapped.stex"))
    assert d.mip_levels == 3 and not d.notes
    assert set(px(d.image)) == {(255, 0, 0, 255)}  # level 0 is red; levels 1-2 are green/blue


# ------------------------------------------------------------------ VRAM formats

def test_dxt1_red_blue_rows():
    d = stex.decode_stex(load(SYN, "vram_dxt1.stex"))
    p = px(d.image)
    assert d.decoder == "stex:vram:DXT1"
    assert p[0:4] == [(255, 0, 0, 255)] * 4      # row 0, index 0 = c0
    assert p[4:8] == [(0, 0, 255, 255)] * 4      # row 1, index 1 = c1
    r, g, b, a = p[8]                            # row 2, index 2 = 2/3 c0 + 1/3 c1
    assert r > b > 0 and g == 0


def test_dxt1_non_multiple_of_four_is_cropped():
    d = stex.decode_stex(load(SYN, "vram_dxt1_odd_size.stex"))
    assert d.image.size == (3, 5)
    assert px(d.image)[0] == (255, 0, 0, 255)


def test_dxt3_explicit_alpha():
    p = px(stex.decode_stex(load(SYN, "vram_dxt3.stex")).image)
    assert p[0] == (255, 0, 0, 136)


def test_dxt5_interpolated_alpha():
    p = px(stex.decode_stex(load(SYN, "vram_dxt5.stex")).image)
    assert p[0] == (255, 0, 0, 255) and p[4] == (0, 0, 255, 255)


def test_rgtc_r_and_rg():
    assert px(stex.decode_stex(load(SYN, "vram_rgtc_r.stex")).image)[0] == (200, 0, 0)
    assert px(stex.decode_stex(load(SYN, "vram_rgtc_rg.stex")).image)[0] == (200, 60, 0)


def test_etc1_zero_block():
    # individual mode, base colour 0, table 0, index 0 -> +2 modifier
    assert set(px(stex.decode_stex(load(SYN, "vram_etc.stex")).image)) == {(2, 2, 2)}


def test_etc2_rgba8_alpha_block():
    # EAC alpha: base 255, multiplier 1, table 0, index 0 -> 255 - 3 = 252
    assert px(stex.decode_stex(load(SYN, "vram_etc2_rgba8.stex")).image)[0] == (2, 2, 2, 252)


@pytest.mark.parametrize("name, size, mode", [
    ("vram_bptc_rgba.stex", (4, 4), "RGBA"),
    ("vram_bptc_rgbf.stex", (4, 4), "RGB"),
    ("vram_pvrtc4.stex", (8, 8), "RGB"),
])
def test_vram_dispatch_shapes(name, size, mode):
    d = stex.decode_stex(load(SYN, name))
    assert d.image.size == size and d.image.mode == mode


def test_every_vram_format_has_a_decoder_and_size_rule():
    for fmt in stex.IMAGE_FORMATS:
        if fmt in stex.PIXEL_BYTES:
            continue
        assert fmt in stex.VRAM_DECODERS, fmt
        assert stex.level_size(fmt, 4, 4) > 0


def test_truncated_vram_is_decode_error():
    with pytest.raises(stex.DecodeError, match="need 64 bytes"):
        stex.decode_stex(load(SYN, "bad_truncated_dxt5.stex"))


def test_unknown_image_format_is_decode_error():
    with pytest.raises(stex.DecodeError, match="unknown Image::Format 99"):
        stex.decode_stex(load(SYN, "bad_unknown_format.stex"))


# ------------------------------------------------------------------ .wonderdraft_image

def test_wonderdraft_image_png_from_pack():
    data = load(PACK, "png_hill_02.wonderdraft_image")
    d = stex.decode_wonderdraft_image(data)
    assert d.decoder == "wdimg:png"
    assert d.image.size == d.expected_size == stex.png_ihdr_size(data)
    assert d.alpha_expected and d.image.mode == "RGBA"
    assert stex.png_trailing_bytes(data) == 0


def test_wonderdraft_image_webp_sniffed():
    d = stex.decode_wonderdraft_image(load(SYN, "webp.wonderdraft_image"))
    assert d.decoder == "wdimg:webp" and d.image.size == (3, 3)


def test_wonderdraft_image_stex_inside():
    d = stex.decode_wonderdraft_image(load(PACK, "lossless_align_right.stex"))
    assert d.decoder == "wdimg:stex:lossless"


def test_wonderdraft_image_unknown_magic_is_decode_error():
    with pytest.raises(stex.DecodeError, match="magic"):
        stex.decode_wonderdraft_image(load(SYN, "bad_magic.wonderdraft_image"))


def test_sniff():
    assert stex.sniff(b"\x89PNG\r\n\x1a\n....") == "png"
    assert stex.sniff(b"RIFF\0\0\0\0WEBPVP8 ") == "webp"
    assert stex.sniff(b"GDST") == "stex"
    assert stex.sniff(b"\xff\xd8\xff\xe0") == "jpeg"
    assert stex.sniff(b"nope") == "unknown"


def test_png_alpha_info():
    buf = io.BytesIO()
    Image.new("RGB", (1, 1)).save(buf, "PNG")
    assert stex.png_has_alpha_info(buf.getvalue()) is False
    buf = io.BytesIO()
    Image.new("RGBA", (1, 1)).save(buf, "PNG")
    assert stex.png_has_alpha_info(buf.getvalue()) is True
    assert stex.png_has_alpha_info(b"nope") is None
