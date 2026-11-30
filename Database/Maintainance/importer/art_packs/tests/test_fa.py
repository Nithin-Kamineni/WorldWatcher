"""Forgotten Adventures file names: footprint, variant, look, object; base-variant selection."""
from __future__ import annotations

from importer.art_packs import fa


def test_parses_footprint_variant_look_and_object():
    n = fa.parse_name("Coffin_Wood_Walnut_Top_B2_1x2")
    assert n.footprint == (1, 2)
    assert n.variant == "B2"
    assert n.look_words == ("Walnut",)
    assert n.object_words == ("Coffin", "Wood", "Top")
    assert not n.is_path


def test_variant_in_the_middle_and_trailing_looks():
    n = fa.parse_name("Strongbox_A4_Wood_Walnut_Blue_1x1")
    assert (n.variant, n.look_words, n.object_words) == ("A4", ("Walnut", "Blue"), ("Strongbox", "Wood"))


def test_last_letter_token_is_the_variant():
    n = fa.parse_name("Wall_BrickWood_Sandstone_Dark_A_Corner_G_2x2")
    assert n.variant == "G"
    assert n.object_words == ("Wall", "BrickWood", "A", "Corner")
    assert n.footprint == (2, 2)


def test_dice_names_are_not_variants():
    n = fa.parse_name("Dice_D10_Purple_B1_1x1")
    assert n.variant == "B1" and "D10" in n.object_words


def test_paths_and_missing_footprints():
    p = fa.parse_name("Flesh_Rotten_Wall_Straight_C1_Path")
    assert p.is_path and p.footprint is None and p.variant == "C1"
    q = fa.parse_name("Drow_Metal_Overlay_03_A2")
    assert q.footprint is None and q.variant == "A2" and not q.is_path
    assert fa.parse_footprint("0x2") is None and fa.parse_footprint("12x3") == (12, 3)


def _c(rel: str) -> fa.Candidate:
    parts = rel.split("/")
    return fa.Candidate(rel=rel, folders=tuple(parts[:-1]), name=fa.parse_name(parts[-1].rsplit(".", 1)[0]))


def test_base_variants_keep_one_look_per_set_with_every_variant():
    items = [_c(p) for p in (
        "T/Table_Wood_Walnut_Round_A1_2x2.webp", "T/Table_Wood_Walnut_Round_A2_2x2.webp",
        "T/Table_Wood_Ashen_Round_A1_2x2.webp", "T/Table_Wood_Long_A1_3x1.webp",
        "C/Red/Crystal_Red_Large_B5_1x2.webp", "C/Blue/Crystal_Blue_Large_B5_1x2.webp",
        "C/Blue/Crystal_Blue_Large_B6_1x2.webp",
    )]
    kept = sorted(c.rel for c in fa.base_variants(items))
    assert kept == ["C/Blue/Crystal_Blue_Large_B5_1x2.webp", "C/Blue/Crystal_Blue_Large_B6_1x2.webp",
                    "T/Table_Wood_Long_A1_3x1.webp",
                    "T/Table_Wood_Walnut_Round_A1_2x2.webp", "T/Table_Wood_Walnut_Round_A2_2x2.webp"]


def test_look_only_folders_join_one_set():
    a, b = _c("C/Red/Crystal_Red_Large_B5_1x2.webp"), _c("C/Blue/Crystal_Blue_Large_B5_1x2.webp")
    assert fa.set_key(a.folders, a.name) == fa.set_key(b.folders, b.name) == "C/Crystal_Large"
    assert fa.look_of(a) == "Red"
