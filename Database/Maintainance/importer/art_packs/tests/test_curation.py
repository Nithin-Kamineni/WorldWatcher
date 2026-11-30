"""Plan/09 §7 curation: gore tag, crops -> nature, !Effects -> effects, footprints from the image
size, FA's credit / scale fields."""
from __future__ import annotations

import os

from importer.art_packs import catalogue as cat
from importer.art_packs import categories as cats
from importer.art_packs.tests import fixtures
from importer.art_packs.tests.test_catalogue import MANIFEST

FILES = {
    # horror biome: every row is gore, whatever its category
    "Horror/!Wilderness/Gore/Corpses/Humanoid/Corpse_Humanoid_Bloody_A1_1x2.webp": (40, 40),
    "Horror/!Wilderness/Decor/Cysts/Cyst_Pink_A1_1x1.webp": (40, 40),
    "Horror/!Wilderness/Decor/Bones/Humanoid_Bones/Bones_Pile_A1_1x1.webp": (40, 40),
    # gore folder outside the horror biome
    "Astral/Ceremorph_Settlement/Gore/Brains/Brain_Pink_A1_1x1.webp": (40, 40),
    # NOT gore: ordinary bones / blood / torture gear elsewhere
    "!Core_Settlements/Clutter/Bones/Skull_Human_A1_1x1.webp": (40, 40),
    "!Core_Settlements/Workplace_Equipment/Medical/Bandages/Bloody/Bandage_Bloody_A1_1x1.webp": (40, 40),
    "!Core_Settlements/Decor/Restraints_and_Torture/Torture_Tables/Torture_Table_A1_2x3.webp": (40, 40),
    # crops
    "!Core_Settlements/Workplace_Equipment/Farming/Crops/Cabbages/Cabbage_Green_A1_1x1.webp": (40, 40),
    "!Core_Settlements/Workplace_Equipment/Farming/Crops/Pumpkins/Carved/Pumpkin_Carved_A1_1x1.webp": (40, 40),
    # effects
    "!Effects/Fire/Fire_Large_A1_2x2.webp": (40, 40),
    "!Effects/Lightning/Lightning_Bolt_A1_1x4.webp": (40, 40),
    "!Effects/Magic/Magic_Circles/Magic_Circle_Arcane_A1_4x4.webp": (40, 40),
    "!Effects/Smoke/Smoke_Grey_A1_2x2.webp": (40, 40),
    "!Effects/Webs/Cobwebs/Cobweb_Corner_A1_1x1.webp": (40, 40),
    # no footprint in the name: 500x260 px at 200 px/sq -> 3x1 (2.5 rounds up, 1.3 down)
    "!Core_Settlements/Furniture/Tables/Table_Wood_Long_A.webp": (500, 260),
    # tiny one: at least one square
    "!Core_Settlements/Clutter/Food/Apple_Red_A.webp": (30, 20),
}


def _rows(tmp_path):
    base = tmp_path / "forgotten-adventures" / "FA_Assets_Webp"
    for i, (rel, (w, h)) in enumerate(FILES.items()):
        full = base / rel
        os.makedirs(full.parent, exist_ok=True)
        full.write_bytes(fixtures._image("webp", w, h, seed=i))
    pack = cat.discover(str(tmp_path), MANIFEST)[0]
    rows = cat.catalogue(pack, base_variants_only=False)
    for r in rows:
        assert cat.measure(r, with_hash=False) is None
    return {r.rel.split("FA_Assets_Webp/", 1)[1]: r for r in rows}


def _by_stem(rows, stem):
    return next(r for k, r in rows.items() if os.path.basename(k).startswith(stem))


def test_gore_tag_covers_the_horror_biome_and_gore_folders_only(tmp_path):
    rows = _rows(tmp_path)
    gore = {os.path.basename(k).split("_A1")[0] for k, r in rows.items() if cats.GORE_TAG in r.tags}
    assert gore == {"Corpse_Humanoid_Bloody", "Cyst_Pink", "Bones_Pile", "Brain_Pink"}
    assert cats.GORE_TAG not in _by_stem(rows, "Skull_Human").tags
    assert cats.GORE_TAG not in _by_stem(rows, "Bandage_Bloody").tags
    assert cats.GORE_TAG not in _by_stem(rows, "Torture_Table").tags
    # the tag does not move the row out of its category
    assert _by_stem(rows, "Bones_Pile").category == "clutter"


def test_crops_are_nature(tmp_path):
    rows = _rows(tmp_path)
    assert _by_stem(rows, "Cabbage_Green").category == "nature"
    assert _by_stem(rows, "Pumpkin_Carved").category == "nature"
    assert cats.fa_category(("!Core_Settlements", "Natural_Decor", "_Old_Crops", "Wheat"), "Wheat_A_1x1") == "nature"


def test_effects_folder_is_its_own_category_except_webs(tmp_path):
    rows = _rows(tmp_path)
    for stem in ("Fire_Large", "Lightning_Bolt", "Magic_Circle_Arcane", "Smoke_Grey"):
        assert _by_stem(rows, stem).category == cats.EFFECTS_CATEGORY, stem
    assert _by_stem(rows, "Cobweb_Corner").category == "clutter"
    assert not any(t.startswith("biome:") for t in _by_stem(rows, "Fire_Large").tags)
    # 'effects' is ours, not one of packUpload.ts's categories (that list is a port)
    assert cats.EFFECTS_CATEGORY not in cats.BATTLEMAP_CATEGORIES


def test_footprint_from_image_size(tmp_path):
    rows = _rows(tmp_path)
    table = _by_stem(rows, "Table_Wood_Long")
    assert table.footprint == (3, 1) and table.footprint_derived
    raw = table.raw()
    assert raw["footprint"] == {"w": 3, "h": 1} and raw["footprint_source"] == "image"
    apple = _by_stem(rows, "Apple_Red")
    assert apple.footprint == (1, 1) and apple.footprint_derived
    named = _by_stem(rows, "Torture_Table")
    assert named.footprint == (2, 3) and not named.footprint_derived and "footprint_source" not in named.raw()
    assert cat.footprint_from_size(399, 401, 200) == (2, 2)
    assert cat.footprint_from_size(0, 100, 200) is None and cat.footprint_from_size(100, 100, None) is None


def test_fa_rows_carry_style_tag_credit_and_grid_scale(tmp_path):
    rows = _rows(tmp_path)
    for r in rows.values():
        raw = r.raw()
        assert raw["style"] == "fa-painted" and f"style:{raw['style']}" in r.tags
        assert raw["pxPerSquare"] == 200
        assert raw["credit"] == "Forgotten Adventures - forgotten-adventures.net" and raw["source_url"]


def test_new_rows_default_scale_is_one():
    import sys
    here = os.path.dirname(os.path.abspath(__file__))
    sys.path.insert(0, os.path.join(here, "..", "..", "..", "scripts"))
    import import_art_packs as script

    assert script.DEFAULT_SCALE == 1.0
    assert round(script.STOPGAP_BATTLEMAP_PX / 200, 4) == 0.7  # the value write_db resets


def test_committed_manifest_credit_and_source_url():
    fa = next(p for p in cat.load_manifest()["packs"] if p["key"] == "forgotten-adventures")
    assert fa["credit"] == "Forgotten Adventures - forgotten-adventures.net"
    assert fa["source_url"].startswith("https://www.forgotten-adventures.net/")
    assert fa["pxPerSquare"] == 200 and fa["style"] == "fa-painted"
