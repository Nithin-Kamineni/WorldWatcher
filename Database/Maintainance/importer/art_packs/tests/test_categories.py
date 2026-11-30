"""The Python port of packUpload.ts must give the same answers as the TS (packUpload.test.ts,
case for case), plus FA's folder table and the sub:<noun> facet."""
from __future__ import annotations

from importer.art_packs import categories as c


# --- packUpload.test.ts, 'your PNG packs: category guess' -------------------------------------

def test_splits_names_into_words():
    assert c.name_words("Oak_TableLarge-02") == ["oak", "table", "large"]


def test_knows_the_battlemap_categories_singular_or_plural():
    assert c.category_of_name("Barrels") == "containers"
    assert c.category_of_name("wooden_doors") == "doors"
    assert c.category_of_name("Bookshelves") == "furniture"
    assert c.category_of_name("stone floor tiles") == "floors"  # category order, not word order
    assert c.category_of_name("Torches") == "lighting"
    assert c.category_of_name("xyz") is None


def test_deepest_folder_then_file_name_then_shallower_folders():
    assert c.guess_category("Dungeon/Furniture/oak_table.png") == "furniture"
    assert c.guess_category("Dungeon/Furniture/barrel.png") == "furniture"
    assert c.guess_category("Dungeon/Misc stuff 2/barrel.png") == "props"  # "misc" folder
    assert c.guess_category("Dungeon/Set 2/barrel.png") == "containers"
    assert c.guess_category("Trees/Set 2/thing.png") == "nature"
    assert c.guess_category("Pack/Set/thing.png") == "custom"
    assert c.guess_category("torch.webp") == "lighting"


def test_keyword_table_matches_the_ts_order():
    assert c.BATTLEMAP_CATEGORIES == ("floors", "walls", "doors", "furniture", "containers", "lighting", "nature",
                                      "rocks", "water", "structures", "clutter", "props")


def test_forms_singularise_like_the_ts():
    assert c.forms("shelves") == ["shelves", "shelf", "shelve"]
    assert c.forms("torches") == ["torches", "torch", "torche"]
    assert c.forms("bodies") == ["bodies", "body", "bodie"]
    assert c.forms("glass") == ["glass"]


# --- Forgotten Adventures folders -------------------------------------------------------------

def test_fa_folders_win_deepest_first():
    assert c.fa_category(["!Core_Settlements", "Decor", "Storage", "Barrels", "Broken"], "Barrel_Broken_A1") == "containers"
    assert c.fa_category(["!Core_Settlements", "Furniture", "Seating", "Chaise_Lounges", "Fancy"], "Chaise_Lounge_A1") == "furniture"
    assert c.fa_category(["!Core_Settlements", "Lightsources", "Interior_Wall_Lights"], "Wall_Light_Metal") == "lighting"
    assert c.fa_category(["Underdark", "!Wilderness", "Decor", "Crystals", "Red"], "Crystal_Red") == "rocks"
    assert c.fa_category(["Woodlands", "!Wilderness", "Flora", "Trees", "Bare_Trees"], "Tree_Bare") == "nature"
    assert c.fa_category(["!Core_Settlements", "Structures", "Building", "Walls_and_Curbs", "Wall_Brick_C"], "Wall_Brick") == "walls"


def test_fa_folder_pairs_override_the_folder_alone():
    assert c.fa_category(["!Core_Settlements", "Decor", "Pottery", "Vases"], "Vase_A1") == "containers"
    assert c.fa_category(["!Core_Settlements", "Workplace_Equipment", "Pottery"], "Potters_Wheel_A1") == "props"


def test_fa_unknown_folders_fall_back_to_keywords_then_props():
    assert c.fa_category(["Nowhere", "Odd"], "Barrel_Thing_A1") == "containers"
    assert c.fa_category(["Nowhere", "Odd"], "Gizmo_A1") == "props"


def test_texture_and_path_folders_are_skipped():
    assert c.is_skipped_folder(["!Core_Settlements", "Textures", "Stone_Floors"])
    assert c.is_skipped_folder(["Woodlands", "!Wilderness", "Elevation", "Cliff_Paths"])
    assert c.is_skipped_folder(["!Effects", "Fire", "Paths"])
    assert not c.is_skipped_folder(["!Core_Settlements", "Furniture", "Tables"])


def test_sub_noun():
    assert c.sub_noun(["Coffin", "Wood", "Top"], ["Coffins"]) == "coffin"
    assert c.sub_noun(["Wall", "Light", "Metal"], []) == "sconce"
    assert c.sub_noun(["Treasure", "Chest", "Open"], []) == "chest"
    assert c.sub_noun(["Bookshelf", "Wood", "Scrolls"], []) == "bookshelf"
    assert c.sub_noun(["Stairs", "Wood", "Corner"], []) == "stair"
    assert c.sub_noun(["Thing"], ["Decor", "Storage", "Barrels", "Broken"]) == "barrel"
    assert c.sub_noun(["Thing"], ["Nowhere"]) is None
