"""The pack category guess (services/pack_upload.py) runs the SAME cases as the client's
packUpload.ts (packUpload.cases.json), so a folder upload and a .zip upload file stamps alike."""
import json
from pathlib import Path

import pytest

from app.services.pack_upload import (
    CATEGORY_KEYWORDS,
    category_of_name,
    guess_category,
    name_words,
    plan_pack_upload,
    zip_entry_paths,
)

CASES = json.loads((Path(__file__).resolve().parents[2] / "Client" / "src" / "editor" / "core" / "assets" / "packUpload.cases.json").read_text(encoding="utf-8"))


def test_keyword_table_matches_client():
    assert CASES["keywords"] == [[c, list(words)] for c, words in CATEGORY_KEYWORDS]


@pytest.mark.parametrize("case", CASES["nameWords"], ids=lambda c: c["name"])
def test_name_words(case):
    assert name_words(case["name"]) == case["expect"]


@pytest.mark.parametrize("case", CASES["categoryOfName"], ids=lambda c: c["name"])
def test_category_of_name(case):
    assert category_of_name(case["name"]) == case["expect"]


@pytest.mark.parametrize("case", CASES["guessCategory"], ids=lambda c: c["path"])
def test_guess_category(case):
    assert guess_category(case["path"]) == case["expect"]


@pytest.mark.parametrize("case", CASES["plan"])
def test_plan(case):
    uploads, skipped = plan_pack_upload(case["paths"])
    assert uploads == case["uploads"]
    assert skipped == case["skipped"]


def test_zip_entry_paths_single_top_folder_vs_stem_prefix():
    # a zipped folder: its folder is the pack
    assert zip_entry_paths(["Dungeon/Furniture/a.png", "Dungeon/b.png"], "whatever") == {
        "Dungeon/Furniture/a.png": "Dungeon/Furniture/a.png", "Dungeon/b.png": "Dungeon/b.png"}
    # loose files or several top folders: under the zip's own name
    assert zip_entry_paths(["a.png", "Lights/b.png"], "My Pack") == {"a.png": "My Pack/a.png", "Lights/b.png": "My Pack/Lights/b.png"}
    assert zip_entry_paths(["A/a.png", "B/b.png"], "") == {"A/a.png": "pack/A/a.png", "B/b.png": "pack/B/b.png"}
