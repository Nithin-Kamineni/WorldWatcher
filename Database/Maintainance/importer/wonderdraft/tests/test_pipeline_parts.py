"""pck index/extract, .import/.remap resolution, validation and classification."""
from __future__ import annotations

import os

from PIL import Image

from importer.wonderdraft import classify as cls
from importer.wonderdraft.pck import extract_all, read_index
from importer.wonderdraft.resolve import resolve
from importer.wonderdraft.validate import alpha_coverage, validate_png

HERE = os.path.dirname(os.path.abspath(__file__))
PACK = os.path.join(HERE, "fixtures", "pack")
SYN = os.path.join(HERE, "fixtures", "synthetic")


def load(folder, name):
    with open(os.path.join(folder, name), "rb") as f:
        return f.read()


# ------------------------------------------------------------------ pck

def test_read_index_tiny_pck():
    with open(os.path.join(SYN, "tiny.pck"), "rb") as f:
        header, entries = read_index(f)
    assert header.version == "3.0.0" and header.file_count == 2
    assert [e.path for e in entries] == ["res://a.txt", "res://dir/b.bin"]
    assert entries[0].size == 5 and entries[1].rel == "dir/b.bin"


def test_extract_verifies_md5_and_is_idempotent(tmp_path):
    pck = os.path.join(SYN, "tiny.pck")
    _, rows = extract_all(pck, str(tmp_path))
    assert all(r["md5_ok"] for r in rows)
    assert (tmp_path / "dir" / "b.bin").read_bytes() == b"\x01\x02\x03"
    # Corrupt the extracted file; a re-run rewrites it and md5 is ok again.
    (tmp_path / "a.txt").write_bytes(b"HELLO")
    _, rows = extract_all(pck, str(tmp_path))
    assert all(r["md5_ok"] for r in rows) and (tmp_path / "a.txt").read_bytes() == b"hello"


# ------------------------------------------------------------------ resolve

def test_resolve_import_and_remap():
    stex_path = "res://.import/drag.png-14eeb0c0fb8c06f37f0a80e530a558a6.stex"
    entries = {
        "res://cursors/drag.png.import": load(PACK, "drag.png.import"),
        "res://scripts/global.gd.remap": load(PACK, "global.gd.remap"),
        stex_path: b"",
        "res://scripts/global.gdc": b"",
        "res://.import/orphan.png-0.stex": b"",
    }
    r = resolve(entries)
    imp = r.by_dest[stex_path]
    assert imp.source == "res://cursors/drag.png"
    assert imp.type == "StreamTexture" and imp.params["flags/mipmaps"] == "false"
    assert r.remaps["res://scripts/global.gd.remap"].target == "res://scripts/global.gdc"
    assert r.orphan_imported == ["res://.import/orphan.png-0.stex"]
    assert r.missing_targets == []


def test_resolve_reports_missing_dest():
    r = resolve({"res://cursors/drag.png.import": load(PACK, "drag.png.import")})
    assert r.missing_targets and r.missing_targets[0]["why"] == "import dest not in pack"


# ------------------------------------------------------------------ validate

def test_validate_good_and_blank(tmp_path):
    good = tmp_path / "good.png"
    img = Image.new("RGBA", (4, 4), (0, 0, 0, 0))
    img.putpixel((1, 1), (255, 0, 0, 255))
    img.save(good)
    v = validate_png(str(good), (4, 4), True)
    assert v["ok"] and v["alpha_coverage"] == 1 / 16

    blank = tmp_path / "blank.png"
    Image.new("RGBA", (4, 4), (0, 0, 0, 0)).save(blank)
    v = validate_png(str(blank), (4, 4), True)
    assert not v["ok"] and "blank" in v["reasons"][0]


def test_validate_size_and_alpha_mismatch(tmp_path):
    p = tmp_path / "rgb.png"
    Image.new("RGB", (3, 2), (1, 2, 3)).save(p)
    v = validate_png(str(p), (4, 4), True)
    assert not v["ok"]
    assert any("declares alpha" in r for r in v["reasons"])
    assert any("size 3x2" in r for r in v["reasons"])
    assert alpha_coverage(Image.new("RGB", (1, 1))) == 1.0


def test_validate_unreadable(tmp_path):
    p = tmp_path / "x.png"
    p.write_bytes(b"not a png")
    v = validate_png(str(p), None, False)
    assert not v["ok"] and "does not open" in v["reasons"][0]


# ------------------------------------------------------------------ classify

def test_entry_types():
    assert cls.entry_type("sprites/trees/inked_oak/oak_01.wonderdraft_image")[0] == "image:wonderdraft_image"
    assert cls.entry_type(".import/x.png-1.stex")[0] == "image:stex"
    assert cls.entry_type("scripts/global.gdc")[0] == "gdc"
    assert cls.entry_type("sprites/trees/inked_oak/.wonderdraft_symbols")[0] == "wonderdraft_symbols"
    assert cls.entry_type("weird.xyz")[0] == "unknown"


def test_classify_tables():
    t = cls.classify_image("sprites/trees/inked_oak/oak_01.wonderdraft_image")
    assert (t["kind"], t["category"], t["paintable"]) == ("stamp", "trees", True)
    assert "inked" in t["tags"] and "oak" in t["tags"]
    m = cls.classify_image("textures/trees/inked_oak/oak_01.wonderdraft_image")
    assert (m["kind"], m["category"]) == ("colour_mask", "trees")
    c = cls.classify_image("sprites/mountains/~clouds_swirl_monocolor/c.wonderdraft_image")
    assert c["category"] == "mountains" and "clouds" in c["tags"] and "mono" in c["tags"]
    p = cls.classify_image("packs/Tang Dynasty by Chan/sprites/symbols/tang_dynasty_custom_colors/x.wonderdraft_image")
    assert p["category"] == "Tang Dynasty by Chan" and p["custom_colours"]
    assert cls.classify_image("textures/frames/hatch_opaque.wonderdraft_image")["kind"] == "frame_9patch"
    assert cls.classify_image("textures/patterns/water_hatch.wonderdraft_image")["kind"] == "coastline_pattern"
    assert cls.classify_image("x.stex", "icons/move_label.png")["category"] == "ui icons"


def test_draw_mode_overrides_set_name():
    c = cls.classify_image("sprites/symbols/wall_stone_paintable/w.wonderdraft_image")
    assert c["paintable"] and not c["custom_colours"]
    cls.apply_draw_mode(c, "normal")
    assert not c["paintable"] and c["draw_mode"] == "normal"
    c = cls.classify_image("sprites/symbols/custom_colors/s1_capital.wonderdraft_image")
    cls.apply_draw_mode(c, "custom_colors")
    assert c["paintable"] and c["custom_colours"] and "custom_colours" in c["tags"]
    t = cls.classify_image("sprites/trees/inked_oak/oak_01.wonderdraft_image")
    cls.apply_draw_mode(t, "normal")
    assert t["paintable"]  # trees stay paintable through their colour mask


def test_set_metadata_both_shapes():
    whole, per = cls.set_metadata(load(PACK, "set_whole.wonderdraft_symbols").decode())
    assert whole["draw_mode"] == "normal" and per == {}
    whole, per = cls.set_metadata(load(PACK, "set_per_file.wonderdraft_symbols").decode())
    assert whole is None and per["s1_fortress"]["offset_y"] == -12


def test_mask_partner():
    assert cls.mask_partner("sprites/trees/a/b.wonderdraft_image") == "textures/trees/a/b.wonderdraft_image"
    assert cls.mask_partner("textures/trees/a/b.wonderdraft_image") == "sprites/trees/a/b.wonderdraft_image"
    assert cls.mask_partner("sprites/symbols/a/b.wonderdraft_image") is None
