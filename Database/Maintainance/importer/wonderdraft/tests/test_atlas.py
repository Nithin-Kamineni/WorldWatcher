"""Step 9: the MaxRects packer, padding + edge extrusion, page overflow, and the frame JSON."""
from __future__ import annotations

import json
import os
import random

import pytest
from PIL import Image

from importer.wonderdraft import atlas, atlas_build


# ------------------------------------------------------------------ packer

def _random_items(n, seed=1, lo=1, hi=60):
    rnd = random.Random(seed)
    return [(f"k{i}", rnd.randint(lo, hi), rnd.randint(lo, hi)) for i in range(n)]


def test_maxrects_never_overlaps_and_stays_in_bin():
    b = atlas.MaxRects(256, 256)
    placed = []
    for _, w, h in _random_items(200, seed=7, hi=40):
        pos = b.insert(w, h)
        if pos is not None:
            placed.append(atlas.Rect(pos[0], pos[1], w, h))
    assert len(placed) > 30
    for i, a in enumerate(placed):
        assert a.x >= 0 and a.y >= 0 and a.right <= 256 and a.bottom <= 256
        for c in placed[i + 1:]:
            assert not a.intersects(c)


def test_maxrects_fills_an_exact_fit():
    b = atlas.MaxRects(100, 100)
    assert all(b.insert(50, 50) is not None for _ in range(4))
    assert b.insert(1, 1) is None


def test_pack_pages_single_page_layout_is_valid_and_padded():
    items = _random_items(80, seed=3)
    sizes = {k: (w, h) for k, w, h in items}
    pages = atlas.pack_pages(items, max_size=4096, pad=2)
    assert len(pages) == 1
    assert atlas.check_layout(pages, sizes, 2, 4096) == []
    p = pages[0]
    # Every sprite keeps >= pad px from the page edge, and >= 2*pad px from its neighbours.
    for k, (x, y) in p.placements.items():
        w, h = sizes[k]
        assert x >= 2 and y >= 2 and x + w + 2 <= p.width and y + h + 2 <= p.height
    rects = [atlas.Rect(x, y, *sizes[k]) for k, (x, y) in p.placements.items()]
    for i, a in enumerate(rects):
        grown = atlas.Rect(a.x - 4, a.y - 4, a.w + 8, a.h + 8)
        for b in rects[i + 1:]:
            gap_x = max(b.x - a.right, a.x - b.right)
            gap_y = max(b.y - a.bottom, a.y - b.bottom)
            assert max(gap_x, gap_y) >= 4 or not grown.intersects(b)


def test_pack_pages_shrinks_a_small_set_to_a_small_page():
    pages = atlas.pack_pages([("a", 10, 10), ("b", 10, 10)], max_size=4096, pad=2)
    assert len(pages) == 1 and pages[0].width <= 40 and pages[0].height <= 40


def test_pack_pages_overflows_onto_more_pages():
    items = [(f"s{i}", 20, 20) for i in range(30)]  # 24x24 padded; 4 fit a 64px page... at most 4
    sizes = {k: (w, h) for k, w, h in items}
    pages = atlas.pack_pages(items, max_size=64, pad=2)
    assert len(pages) >= 8
    assert atlas.check_layout(pages, sizes, 2, 64) == []
    assert sum(len(p.placements) for p in pages) == 30
    assert all(p.width <= 64 and p.height <= 64 for p in pages)


def test_pack_pages_rejects_a_sprite_bigger_than_a_page():
    with pytest.raises(atlas.PackError):
        atlas.pack_pages([("big", 62, 10)], max_size=64, pad=2)  # 66 px padded


def test_check_layout_reports_overlap_and_out_of_page():
    sizes = {"a": (10, 10), "b": (10, 10)}
    bad = [atlas.Page(30, 30, {"a": (2, 2), "b": (8, 8)})]
    assert any("overlaps" in p for p in atlas.check_layout(bad, sizes, 2, 64))
    off = [atlas.Page(12, 12, {"a": (2, 2)})]
    assert any("leaves page" in p for p in atlas.check_layout(off, {"a": (10, 10)}, 2, 64))


# ------------------------------------------------------------------ extrusion and trim

def _checker(w, h):
    img = Image.new("RGBA", (w, h))
    for y in range(h):
        for x in range(w):
            img.putpixel((x, y), (x * 40 % 256, y * 40 % 256, (x + y) * 17 % 256, 100 + x + y))
    return img


def test_paste_extruded_repeats_edge_pixels_into_the_padding():
    img = _checker(4, 3)
    page = Image.new("RGBA", (12, 11), (0, 0, 0, 0))
    atlas.paste_extruded(page, img, 3, 4, 2)
    for y in range(3):
        for x in range(4):
            assert page.getpixel((3 + x, 4 + y)) == img.getpixel((x, y))
    for d in (1, 2):
        for x in range(4):
            assert page.getpixel((3 + x, 4 - d)) == img.getpixel((x, 0))      # top
            assert page.getpixel((3 + x, 4 + 2 + d)) == img.getpixel((x, 2))  # bottom
        for y in range(3):
            assert page.getpixel((3 - d, 4 + y)) == img.getpixel((0, y))      # left
            assert page.getpixel((3 + 3 + d, 4 + y)) == img.getpixel((3, y))  # right
    assert page.getpixel((1, 2)) == img.getpixel((0, 0))   # corners
    assert page.getpixel((8, 8)) == img.getpixel((3, 2))
    assert page.getpixel((0, 0)) == (0, 0, 0, 0)          # beyond the padding: untouched


def test_trim_crops_to_alpha_and_reports_offset():
    img = Image.new("RGBA", (10, 8), (255, 0, 0, 0))
    img.putpixel((3, 2), (1, 2, 3, 255))
    img.putpixel((6, 5), (4, 5, 6, 9))
    out, tx, ty = atlas.trim(img)
    assert (tx, ty, out.width, out.height) == (3, 2, 4, 4)
    full = _checker(5, 5)
    assert atlas.trim(full)[1:] == (0, 0)


# ------------------------------------------------------------------ the whole step on a tiny pack

def _write_png(base, rel, img):
    path = os.path.join(base, *rel.split("/"))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path)
    return rel


def _row(path, png, kind, w, h, set_name, category, meta=None, draw_mode="normal", **kw):
    r = {"path": path, "status": "decoded", "kind": kind, "category": category, "set": set_name,
         "tags": [category, "x", "mask_identical_to_sprite"], "paintable": draw_mode != "normal",
         "custom_colours": False, "draw_mode": draw_mode, "width": w, "height": h, "png": png,
         "symbol_meta": meta, "ninepatch_margin": None}
    r.update(kw)
    return r


@pytest.fixture
def tiny_pack(tmp_path):
    wd = tmp_path / "wd"
    wd.mkdir()
    a = _checker(20, 30)
    padded = Image.new("RGBA", (24, 34), (0, 0, 0, 0))
    padded.paste(a, (1, 3))
    meta = {"name": "Inked Oak", "radius": 10, "offset_x": 0, "offset_y": -10, "draw_mode": "normal"}
    rows = [
        _row("res://sprites/trees/inked_oak/tree_01.wonderdraft_image",
             _write_png(wd, "png/sprites/trees/inked_oak/tree_01.png", a), "stamp", 20, 30, "inked_oak", "trees", meta),
        _row("res://sprites/trees/inked_oak/tree_02.wonderdraft_image",  # byte-identical to tree_01
             _write_png(wd, "png/sprites/trees/inked_oak/tree_02.png", a), "stamp", 20, 30, "inked_oak", "trees", meta),
        _row("res://sprites/trees/inked_oak/tree_03.wonderdraft_image",  # transparent margin -> trimmed
             _write_png(wd, "png/sprites/trees/inked_oak/tree_03.png", padded), "stamp", 24, 34, "inked_oak", "trees",
             meta, draw_mode="sample_color"),
        _row("res://packs/Gothic Horror/sprites/symbols/gothic_horror_normal/bats 1.wonderdraft_image",
             _write_png(wd, "png/packs/Gothic Horror/sprites/symbols/gothic_horror_normal/bats 1.png", _checker(8, 8)),
             "stamp", 8, 8, "gothic_horror_normal", "Gothic Horror", None),
        _row("res://textures/ground/Grass.wonderdraft_image",
             _write_png(wd, "png/textures/ground/Grass.png", _checker(16, 16)), "texture", 16, 16, "ground", "ground",
             draw_mode=None),
        _row("res://textures/trees/inked_oak/tree_01.wonderdraft_image",
             "png/sprites/trees/inked_oak/tree_01.png", "colour_mask", 20, 30, "inked_oak", "trees", draw_mode=None),
    ]
    (wd / "manifest.json").write_text(json.dumps(rows), encoding="utf-8")
    return wd, tmp_path / "atlases"


def test_run_writes_frames_json_and_round_trips(tiny_pack):
    wd, out = tiny_pack
    index = atlas_build.run(str(wd), str(out))
    assert index["problems"] == []
    t = index["totals"]
    assert (t["stamps"], t["frames"], t["packed_rects"], t["singles"], t["excluded"]) == (4, 4, 3, 1, 1)
    assert {s["pack"] for s in index["sets"]} == {"default", "gothic-horror"}

    doc = json.loads((out / "default" / "inked-oak.json").read_text(encoding="utf-8"))
    assert doc["kind"] == "stamp" and doc["category"] == "trees" and doc["set_name"] == "inked_oak"
    assert "mask_identical_to_sprite" not in doc["tags"]
    assert doc["pages"][0]["file"] == "inked-oak.png"
    f = {fr["name"]: fr for fr in doc["frames"]}
    for key in ("name", "page", "x", "y", "w", "h", "trimmed", "sourceW", "sourceH", "anchor_x", "anchor_y"):
        assert key in f["tree_01"]
    # Duplicate bytes share one rect; both names keep a frame.
    assert (f["tree_02"]["x"], f["tree_02"]["y"]) == (f["tree_01"]["x"], f["tree_01"]["y"])
    assert f["tree_02"]["duplicate_of"] == "tree_01"
    # Anchor from the Godot Sprite offset: 0.5 - offset_y / h.
    assert f["tree_01"]["anchor_y"] == round(0.5 + 10 / 30, 4) and f["tree_01"]["anchor_x"] == 0.5
    assert f["tree_03"]["trimmed"] and (f["tree_03"]["trim_x"], f["tree_03"]["trim_y"]) == (1, 3)
    assert (f["tree_03"]["w"], f["tree_03"]["h"], f["tree_03"]["sourceW"]) == (20, 30, 24)
    assert f["tree_03"]["draw_mode"] == "sample_color"  # differs from the set's majority
    # Pixels on the sheet equal the source.
    sheet = Image.open(out / "default" / "inked-oak.png").convert("RGBA")
    fr = f["tree_03"]
    region = sheet.crop((fr["x"], fr["y"], fr["x"] + fr["w"], fr["y"] + fr["h"]))
    assert region.tobytes() == _checker(20, 30).tobytes()

    gothic = json.loads((out / "gothic-horror" / "gothic-horror-normal.json").read_text(encoding="utf-8"))
    assert gothic["category"] == "symbols" and gothic["pack_name"] == "Gothic Horror"
    bats = gothic["frames"][0]
    assert (bats["anchor_x"], bats["anchor_y"], bats["anchor_source"]) == (0.5, 1.0, "default")

    assert index["singles"][0]["kind"] == "texture"
    assert index["excluded"][0]["kind"] == "colour_mask"


def test_run_splits_an_overflowing_set_into_numbered_pages(tmp_path):
    wd = tmp_path / "wd"
    rows = []
    for i in range(6):
        rel = _write_png(wd, f"png/sprites/symbols/big/s{i}.png", _checker(28, 28).rotate(i * 90 % 360))
        img = Image.open(wd / rel)
        img.putpixel((0, 0), (i, i, i, 255))  # make each distinct
        img.save(wd / rel)
        rows.append(_row(f"res://sprites/symbols/big/s{i}.wonderdraft_image", rel, "stamp", 28, 28, "big", "symbols",
                         {"name": "Big", "radius": 5, "offset_x": 0, "offset_y": 0}))
    (wd / "manifest.json").write_text(json.dumps(rows), encoding="utf-8")
    index = atlas_build.run(str(wd), str(tmp_path / "out"), max_size=64)
    assert index["problems"] == []
    s = index["sets"][0]
    assert len(s["pages"]) >= 2 and s["pages"][0] == "big.png" and s["pages"][1] == "big-1.png"
    doc = json.loads((tmp_path / "out" / "default" / "big.json").read_text(encoding="utf-8"))
    assert {f["page"] for f in doc["frames"]} == set(range(len(s["pages"])))
    assert all(f["anchor_y"] == 0.5 for f in doc["frames"])  # offset 0 = drawn centred
