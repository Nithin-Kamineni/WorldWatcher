"""Plan/09 §5.1: the style of pre-style stamps (Wonderdraft sets, community packs, game-icons)."""
from __future__ import annotations

import os
import sys

import pytest

from importer import asset_styles as st

# Every Wonderdraft built-in set name in the dev DB on 2026-11-29 -> its style (None = left unstyled).
WD_SETS = {
    "inked_castles": "wd-inked", "inked_grass": "wd-inked", "inked_hills_02": "wd-inked", "inked_oak": "wd-inked",
    "inked_mountains_large": "wd-inked", "line_ships": "wd-inked", "line_sea_monsters": "wd-inked",
    "_hd_oak": "wd-inked", "_hd_christmas": "wd-inked", "leafy_tree": "wd-inked", "marshy_grass": "wd-inked",
    "cliffs": "wd-inked",
    "playful_hiils": "wd-playful", "playful_town": "wd-playful", "playful_jagged_peaks": "wd-playful",
    "penciled_oak": "wd-penciled", "penned_hills": "wd-penciled", "penned_mountains_small": "wd-penciled",
    "brushed_spruce": "wd-brushed", "brushed_colored_hills": "wd-brushed",
    "colored_town": "wd-colour", "custom_colored_town": "wd-colour", "custom_colors": "wd-colour",
    "bridges_paintable": "wd-colour", "farm_village_colored": "wd-colour", "rocks_and_more_paintable": "wd-colour",
    "dead_trees_colored": "wd-colour", "ruins_paintable": "wd-colour", "wall_stone": "wd-colour",
    "wall_boulders_paintable": "wd-colour", "colored_sea_monsters": "wd-colour",
    "paper_town": "wd-paper",
    "toon_cactus": "wd-toon", "toon_palm": "wd-toon",
    "hatch_ash": "wd-hatch", "hatch_pine": "wd-hatch",
    "compass_roses": None, "modern_buildings": None, "sci-fi_buildings": None,
    "~clouds_sketch_color": None, "~clouds_fluffy_monocolor": None,
}


@pytest.mark.parametrize("set_name,style", sorted(WD_SETS.items()))
def test_wonderdraft_set_styles(set_name, style):
    assert st.wd_set_style(set_name) == style
    assert st.style_for("wonderdraft", "default", set_name) == style


def test_community_packs_and_icons():
    assert st.style_for("wonderdraft", "tang-dynasty-by-chan", "hills") == "tang"
    assert st.style_for("wonderdraft", "arabia-by-chan", "sand_dunes_large") == "arabia"
    assert st.style_for("wonderdraft", "gothic-horror", "gothic_horror_normal") == "gothic"
    assert st.style_for("wd-pack:Tang Dynasty by Chan", "tang-dynasty-by-chan", "x") == "tang"
    assert st.style_for("wonderdraft", "someone-else", "inked_oak") is None  # a pack is not a WD set
    assert st.style_for("bank:game-icons", "game-icons", "lorc") == "icon"
    # sources that write their own style are not guessed
    assert st.style_for("art-pack:forgotten-adventures", "forgotten-adventures", "x") is None
    assert st.style_for("bank:kma", "bank:kma", "x") is None
    assert st.style_for("generated", "", "") is None


def test_with_style_is_idempotent_and_keeps_an_existing_style():
    tags, raw = st.with_style(["trees", "inked"], {"draw_mode": "normal"}, "wd-inked")
    assert tags == ["trees", "inked", "style:wd-inked"] and raw == {"draw_mode": "normal", "style": "wd-inked"}
    assert st.with_style(tags, raw, "wd-inked") == (tags, raw)
    tags2, raw2 = st.with_style(["x"], {"style": "kma-ink"}, "wd-inked")  # an existing style wins
    assert raw2["style"] == "kma-ink" and tags2 == ["x", "style:kma-ink"]
    assert st.with_style(["x"], {}, None) == (["x"], {})


def test_backfill_plan_changes_only_what_needs_it():
    here = os.path.dirname(os.path.abspath(__file__))
    sys.path.insert(0, os.path.join(here, "..", "..", "scripts"))
    import backfill_asset_styles as script

    rows = [
        (1, "wonderdraft", "default", "inked_oak", ["trees"], {"png": "a"}),
        (2, "wonderdraft", "default", "inked_oak", ["trees", "style:wd-inked"], {"png": "a", "style": "wd-inked"}),
        (3, "wonderdraft", "default", "compass_roses", ["symbols"], {}),
        (4, "bank:game-icons", "game-icons", "lorc", ["icon"], '{"bank": "game-icons"}'),
    ]
    changes, styled, unmapped = script.plan(rows)
    assert [c[0] for c in changes] == [1, 4]
    assert changes[0][1] == ["trees", "style:wd-inked"] and changes[0][2]["style"] == "wd-inked"
    assert changes[1][2] == {"bank": "game-icons", "style": "icon"}
    assert styled == {"wd-inked": 2, "icon": 1} and sum(unmapped.values()) == 1
