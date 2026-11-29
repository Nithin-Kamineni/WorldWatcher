"""The floor player filter (map editor Phase 7): the SAME cases as the client's vitest."""
import copy
import json
from pathlib import Path

from app.services.floor_visibility import player_floor, secret_wall_id

CASES = Path(__file__).resolve().parents[2] / "Client" / "src" / "editor" / "core" / "battle" / "floorFilter.cases.json"


def test_floor_filter_shared_cases():
    cases = json.loads(CASES.read_text(encoding="utf-8"))
    assert cases
    for c in cases:
        before = copy.deepcopy(c["input"])
        got = player_floor(c["input"].get("walls"), c["input"].get("doors"), c["input"].get("lighting"))
        assert got == c["expected"], c["name"]
        assert c["input"] == before, f"{c['name']}: input mutated"


def test_secret_wall_id_matches_the_client_golden():
    assert secret_wall_id("dsecret1") == "wc8c12666"
    assert secret_wall_id("dx") != secret_wall_id("dy")
