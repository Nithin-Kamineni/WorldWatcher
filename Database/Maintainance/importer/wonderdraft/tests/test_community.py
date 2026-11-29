"""Community Wonderdraft packs (Phase 4): discovery of folder + zip packs and classification."""
from __future__ import annotations

from importer.wonderdraft import community
from importer.wonderdraft.tests.community_fixture import FOLDER_PACK, ZIP_PACK, build


def _rows(tmp_path):
    build(str(tmp_path))
    out = {}
    for pack, rows, skipped, problems in community.scan(str(tmp_path)):
        out[pack.name] = (pack, {r.rel: r for r in rows}, skipped, problems)
    return out


def test_discovers_a_folder_pack_and_a_zip_pack(tmp_path):
    packs = community.discover(str(tmp_path / "missing"))
    assert packs == []
    got = _rows(tmp_path)
    assert sorted(got) == [FOLDER_PACK, ZIP_PACK]
    assert got[FOLDER_PACK][0].kind == "folder" and got[ZIP_PACK][0].kind == "zip"
    assert got[FOLDER_PACK][0].source == f"wd-pack:{FOLDER_PACK}"


def test_classifies_symbols_trees_textures_and_reads_symbol_metadata(tmp_path):
    pack, rows, skipped, problems = _rows(tmp_path)[FOLDER_PACK]
    barrel = rows["sprites/symbols/Barrels/barrel_01.png"]
    assert (barrel.kind, barrel.category, barrel.set_name) == ("stamp", "symbols", "Barrels")
    assert barrel.draw_mode == "normal" and barrel.radius == 6
    # offset_y 4 on a 16 px image -> anchor 0.5 - 4/16
    assert barrel.anchor_y == 0.25 and barrel.anchor_x == 0.5
    assert "community" in barrel.tags
    webp = rows["sprites/symbols/Barrels/barrel_02.webp"]
    assert webp.ext == ".webp" and webp.anchor_y == 1.0  # no per-file meta -> WD default anchor
    banner = rows["sprites/symbols/Banners custom_colors/banner.png"]
    assert banner.custom_colours == 3 and banner.paintable
    oak1, oak2 = rows["sprites/trees/Fixture Oaks/oak_01.png"], rows["sprites/trees/Fixture Oaks/oak_02.png"]
    assert oak1.category == "trees" and oak1.paintable
    assert oak1.mask is not None and oak1.mask.rel == "textures/trees/Fixture Oaks/oak_01.png"
    assert oak2.mask is None  # identical copy, dropped like Phase 0A does
    sand = rows["textures/ground/Fixture Sand.png"]
    assert sand.kind == "texture" and sand.category == "ground"
    assert not any(r.startswith("textures/trees/") for r in rows)
    # theme json + readme skipped; the broken png is a problem, not a row
    assert skipped == 2
    assert len(problems) == 1 and "broken.png" in problems[0]
    assert "sprites/symbols/Barrels/broken.png" not in rows


def test_zip_pack_root_is_found_under_its_top_folder(tmp_path):
    pack, rows, skipped, problems = _rows(tmp_path)[ZIP_PACK]
    assert set(rows) == {"sprites/mountains/Fixture Peaks/peak_01.png", "sprites/mountains/Fixture Peaks/peak_02.png",
                         "brushes/fixture_brush.png"}
    assert rows["brushes/fixture_brush.png"].kind == "brush"
    assert rows["sprites/mountains/Fixture Peaks/peak_01.png"].category == "mountains"
    assert rows["sprites/mountains/Fixture Peaks/peak_01.png"].key == f"{ZIP_PACK}/sprites/mountains/Fixture Peaks/peak_01.png"
    assert rows["sprites/mountains/Fixture Peaks/peak_01.png"].read()[:4] == b"\x89PNG"
    assert not problems


def test_a_folder_beats_a_zip_of_the_same_pack(tmp_path):
    build(str(tmp_path))
    import shutil

    shutil.copy(tmp_path / f"{ZIP_PACK}.zip", tmp_path / f"{FOLDER_PACK}.zip")
    names = [(p.name, p.kind) for p in community.discover(str(tmp_path))]
    assert names.count((FOLDER_PACK, "folder")) == 1
    # The copied zip's root folder is still named after ZIP_PACK, so it dedupes with that one.
    assert len(names) == 2
