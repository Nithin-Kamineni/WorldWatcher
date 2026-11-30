"""scripts/seed_asset_bank.py (Plan/09 ART7 item 1): the game-icons keyword table. No DB, no files:
names in, (category, sub-noun) out. The names are real game-icons slugs."""
from __future__ import annotations

import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "scripts"))
import seed_asset_bank as sab  # noqa: E402


@pytest.mark.parametrize("name,category,sub", [
    # the rules the original table pinned still hold
    ("castle-ruins", "buildings", "ruin"),
    ("dragon-head", "creatures", "dragon"),       # body parts are weak
    ("dragon-shield", "armour", "shield"),         # the head noun comes last
    ("crossed-swords", "weapons", "sword"),
    ("crystal-ball", "magic", "crystal-ball"),     # multi-word keys beat tokens
    ("pine-tree", "nature", "tree"),
    # ART7: icons that used to fall through to 'icons'
    ("armchair", "furniture", "armchair"),
    ("lit-candelabra", "lighting", "lit-candelabra"),
    ("amphora", "containers", "amphora"),
    ("broccoli", "food", "broccoli"),
    ("bagpipes", "music", "bagpipe"),
    ("screwdriver", "tools", "screwdriver"),
    ("kimono", "clothing", "kimono"),
    ("laptop", "tech", "laptop"),
    ("bright-explosion", "effects", "bright-explosion"),
    ("bleeding-wound", "effects", "wound"),
    ("menhir", "buildings", "menhir"),
    ("trireme", "vehicles", "trireme"),
    ("pickelhaube", "armour", "pickelhaube"),
    ("kangaroo", "creatures", "kangaroo"),
    ("blacksmith", "people", "blacksmith"),
    ("fireball", "magic", "fireball"),
    ("astrolabe", "items", "astrolabe"),
    ("play-button", "signs", "play-button"),
    # families: the sub tag names the group, not the member
    ("aries", "symbols", "zodiac"),
    ("spain", "symbols", "country"),
    ("south-korea", "symbols", "country"),
    ("ak47", "weapons", "gun"),
    ("sawed-off-shotgun", "weapons", "gun"),
    ("velociraptor", "creatures", "dinosaur"),
    ("d12", "games", "dice"),
    ("chess-rook", "games", "chess"),
    ("tarot-13-death", "games", "tarot"),
    ("tarot-16-the-tower", "games", "tarot"),
    ("card-10-spades", "games", "card"),           # a card, not a spade
    ("card-queen-hearts", "games", "card"),        # ... nor a queen
    ("hexes", "magic", "hex"),                     # _singular's 'hexe' reads as 'hex'
    ("kitchen-knives", "tools", "knife"),
    # traps the table steers round
    ("ninja-star", "weapons", "ninja-star"),       # not a ninja
    ("domino-mask", "clothing", "domino-mask"),    # not a domino
    ("box-cutter", "tools", "box-cutter"),         # not a box
    ("oil-drum", "containers", "oil-drum"),        # not a drum
    ("siege-ram", "weapons", "siege-ram"),         # not a ram
    ("ram-profile", "creatures", "ram"),
    ("stegosaurus-scales", "creatures", "dinosaur"),  # 'scale' is weak
    ("potion-of-madness", "magic", "potion"),
    ("traffic-lights-red", "signs", "traffic-light"),
    # truly abstract glyphs stay in the catch-all with no sub tag
    ("abstract-042", "icons", None),
    ("uncertainty", "icons", None),
])
def test_icon_match(name, category, sub):
    assert sab.icon_match(name) == (category, sub)
    assert sab.icon_category(name) == category


def test_multi_word_keys_match_whole_tokens_only():
    # 'test-tube' is a key; 'contest-tuber' must not hit it as a substring.
    assert sab.icon_match("contest-tuber")[1] != "test-tube"
    # A plural of a multi-word key still matches.
    assert sab.icon_match("crystal-balls") == ("magic", "crystal-ball")


def test_longest_multi_word_key_wins():
    # 'conway-life' (games) is longer than 'glider' (a token) and decides.
    assert sab.icon_match("conway-life-glider") == ("games", "conway-life")


def test_tags_carry_sub_after_category():
    assert sab.icon_tags("castle-ruins", "buildings") == ["icon", "buildings", "castle", "ruin"]  # unchanged without sub
    assert sab.icon_tags("castle-ruins", "buildings", "ruin") == ["icon", "buildings", "sub:ruin", "castle", "ruin"]
    assert sab.icon_tags("abstract-042", "icons", None) == ["icon", "icons", "abstract", "042"]
    long = sab.icon_tags("perspective-dice-six-faces-random-extra-long-name", "games", "dice")
    assert long[:3] == ["icon", "games", "sub:dice"] and len(long) == 9  # the sub tag is outside the 8 cap


def test_every_keyword_is_lowercase_and_categories_are_known():
    names = [c for c, _ in sab.CATEGORIES]
    assert len(names) == len(set(names))
    assert sab.FALLBACK_CATEGORY not in names
    for _, words in sab.CATEGORIES:
        for w in words:
            assert w == w.lower() and w.strip() == w and " " not in w, w
    for member in sab.SUB_ALIASES:  # an alias for a word the table doesn't know could never apply
        assert member in sab._TOKEN_TO_CATEGORY, member
