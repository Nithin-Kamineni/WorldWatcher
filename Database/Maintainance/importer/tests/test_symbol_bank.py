"""scripts/seed_symbol_bank.py (Plan/09 ART3/ART4): classification and the ink step. No DB, no network:
images are made here."""
from __future__ import annotations

import io
import os
import sys

import pytest
from PIL import Image, ImageDraw

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "scripts"))
import seed_symbol_bank as ssb  # noqa: E402


@pytest.mark.parametrize("rel,theme,sub,group", [
    ("Settlements/Small Towns/Small Town 008.png", "settlement", "village", "settlements"),
    ("Settlements/Large Towns/Large Town 001.png", "", "town", "settlements"),
    ("Settlements/Major Cities/Major City 003.png", "", "capital", "settlements"),
    ("Settlements/Walled City/Walled City 002.png", "", "city", "settlements"),
    ("Settlements/Habitations/Habitation 010.png", "", "hamlet", "settlements"),
    ("Settlements/Fort/Elevated/Fort 004.png", "", "fort", "fortifications"),
    ("Landforms/Caves/Cave 002.png", "", "cave", "landmarks"),
    ("Landforms/Volcanos/Volcano 001.png", "", "volcano", "terrain"),
    ("Landforms/Unique Mountain Ranges/Range 001.png", "", "mountains", "terrain"),
    ("Landforms/Small Mountains/Mountain 001.png", "", "mountains", "terrain"),
    ("Bridges/Small Bridges/Bridge 004.png", "", "bridge", "landmarks"),
    ("Cartouches/Trees/Tree 001.png", "", "cartouche", "decoration"),
    ("Flora/Trees/Leafy/Group/Group 002.png", "", "forest", "terrain"),
    ("Flora/Trees/Leafy/Individual/Tree 012.png", "", "trees", "terrain"),
    ("Settlements/Schlösser/Manor Schlösser/Regular Manor 001.png", "", "manor", "settlements"),
    ("Ship18.png", "sea", "ship", "sea"),
    ("castleTall.png", "kenney", "castle", "fortifications"),
    ("vulcano.png", "kenney", "volcano", "terrain"),
    ("Water Features/Waves/Waves_3.png", "", "waves", "sea"),
    ("Something 001.png", "", "symbol", "other"),
])
def test_classify(rel, theme, sub, group):
    got_sub, got_group, _extra = ssb.classify(rel, theme)
    assert (got_sub, got_group) == (sub, group)


def test_categories_follow_wonderdraft():
    assert ssb.category_for("terrain", "hills") == "mountains"
    assert ssb.category_for("terrain", "forest") == "trees"
    assert ssb.category_for("settlements", "town") == "symbols"
    assert ssb.category_for("sea", "ship") == "symbols"


def test_walled_and_port_extras():
    assert "walled" in ssb.classify("Settlements/Walled City/City 1.png")[2]
    assert "port" in ssb.classify("Settlements/Port Towns/Town 1.png")[2]


def _png(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def _drawing(bg, ink=(0, 0, 0, 255), size=(80, 60)) -> bytes:
    im = Image.new("RGBA", size, bg)
    d = ImageDraw.Draw(im)
    d.rectangle((20, 10, 59, 49), outline=ink, width=3)
    return _png(im)


def test_black_on_transparent_keeps_its_alpha_and_is_black():
    im, ax, ay = ssb.ink_image(_drawing((0, 0, 0, 0)))
    assert im.mode == "RGBA"
    assert {p[:3] for p in im.getdata()} == {(0, 0, 0)}
    assert max(im.getchannel("A").getdata()) == 255
    # trimmed to the ink + an even pad, anchored bottom-centre at the bottom of the ink
    pad = ssb.INK["pad_min"]
    assert im.size == (40 + 2 * pad, 40 + 2 * pad)
    assert ax == 0.5 and ay == pytest.approx((pad + 40) / (40 + 2 * pad), abs=1e-3)


@pytest.mark.parametrize("paper", [(255, 255, 255, 255), (238, 236, 230, 255)])
def test_paper_disappears_no_grey_box(paper):
    im, _ax, _ay = ssb.ink_image(_drawing(paper))
    a = im.getchannel("A")
    # corners of the trimmed image are outside the drawn square: fully transparent
    assert a.getpixel((0, 0)) == 0 and a.getpixel((im.width - 1, im.height - 1)) == 0
    # the inside of the square (paper) is transparent too
    assert a.getpixel((im.width // 2, im.height // 2)) == 0
    assert max(a.getdata()) == 255


def test_coloured_label_is_refused():
    im = Image.new("RGBA", (120, 60), (0, 0, 0, 0))
    ImageDraw.Draw(im).rectangle((10, 10, 110, 50), fill=(20, 20, 230, 255))
    with pytest.raises(ValueError, match="coloured"):
        ssb.ink_image(_png(im))


def test_empty_image_is_refused():
    with pytest.raises(ValueError, match="no ink"):
        ssb.ink_image(_png(Image.new("RGBA", (10, 10), (0, 0, 0, 0))))


def test_big_sources_are_capped():
    big = Image.new("RGBA", (3000, 1500), (0, 0, 0, 0))
    ImageDraw.Draw(big).ellipse((0, 0, 2999, 1499), outline=(0, 0, 0, 255), width=12)
    im, _ax, _ay = ssb.ink_image(_png(big))
    assert max(im.size) <= ssb.INK["max_side"] + 2 * round(ssb.INK["max_side"] * ssb.INK["pad_frac"])


def test_default_scale_brings_kinds_to_wd_sizes():
    assert ssb.default_scale("town", "Settlements/Towns/Town 1.png", 300, 200) == pytest.approx(90 / 300, abs=1e-3)
    # a mountain RANGE gets more room than a single mountain
    single = ssb.default_scale("mountains", "Landforms/Mountain/M 1.png", 400, 200)
    rng = ssb.default_scale("mountains", "Landforms/Mountain Range/M 1.png", 400, 200)
    assert rng > single


def test_catalogue_rows_carry_style_licence_and_tags(tmp_path):
    folder = tmp_path / "symbols" / "kma" / "demo"
    (folder / "Settlements" / "Towns").mkdir(parents=True)
    (folder / "Settlements" / "Towns" / "Town 001.png").write_bytes(_drawing((0, 0, 0, 0)))
    manifest = {"symbols": [{
        "id": "kma/demo", "source": "kma", "set": "demo", "name": "Demo", "style": "kma-ink", "theme": "settlement",
        "licence": "CC0-1.0", "licence_checked": "2026-11-29", "source_url": "https://example.invalid/demo.zip",
        "page_url": "https://example.invalid/", "attribution": "x", "folder": "symbols/kma/demo",
        "files": {"Settlements/Towns/Town 001.png": "0" * 64},
    }]}
    rows = ssb.catalogue(manifest, str(tmp_path))
    assert len(rows) == 1
    r = rows[0]
    assert r["source"] == "bank:kma" and r["category"] == "symbols" and r["set_name"] == "demo"
    assert {"style:kma-ink", "sub:town", "atlas:settlements"} <= set(r["tags"])
    assert r["raw"]["credit"] == "" and r["raw"]["licence"] == "CC0-1.0" and r["raw"]["style"] == "kma-ink"
    assert r["raw"]["draw_mode"] == "sample_color"
