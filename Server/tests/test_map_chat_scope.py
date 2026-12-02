"""Map chat scope guard (Plan 12 S1, checklist NM2): Protect land and the DM's area ride in the
per-turn user message - never in the cached system prompt - and a ``send``'s area is checked."""
import uuid

from app.services.map_chat import cli
from app.services.map_chat.protocol import normalize_area


def _req(tmp_path, **kw):
    return cli.TurnRequest(chat_id=str(uuid.uuid4()), text="make 3 kingdoms on the island", images=[], scope="map", summary="",
                           vocabulary="", workdir=tmp_path, tool_url="http://127.0.0.1:1/x", token="t", **kw)


def test_normalize_area():
    assert normalize_area({"x": 10.6, "y": -3, "width": 300, "height": 200.2, "label": "  the   territory “Varn” "}) == {
        "x": 11, "y": -3, "width": 300, "height": 200, "label": "the territory “Varn”"}
    assert normalize_area({"x": 0, "y": 0, "width": 5, "height": 5})["label"] == "the selection"
    assert normalize_area({"x": 0, "y": 0, "width": 0, "height": 5}) is None
    assert normalize_area({"x": "0", "y": 0, "width": 5, "height": 5}) is None
    assert normalize_area({"x": True, "y": 0, "width": 5, "height": 5}) is None
    assert normalize_area({"x": float("nan"), "y": 0, "width": 5, "height": 5}) is None
    assert normalize_area({"x": 0, "y": 0, "width": 5}) is None
    assert normalize_area(None) is None and normalize_area([1, 2, 3, 4]) is None
    assert len(normalize_area({"x": 0, "y": 0, "width": 5, "height": 5, "label": "x" * 500})["label"]) == 80


def test_user_text_carries_protect_land_and_area(tmp_path):
    plain = cli.user_text(_req(tmp_path))
    assert "[Protect land" not in plain and "[Area]" not in plain

    on = cli.user_text(_req(tmp_path, protect_land=True, area={"x": 1, "y": 2, "width": 3, "height": 4, "label": "12 selected stamps"}))
    assert "[Protect land: on] land and elevation are locked" in on
    assert "[Area] x=1, y=2, w=3, h=4 (12 selected stamps) - keep every change inside this rectangle" in on
    assert on.endswith("make 3 kingdoms on the island")
    assert "[Protect land: off]" in cli.user_text(_req(tmp_path, protect_land=False))


def test_system_prompt_rules_and_stability(tmp_path):
    # The scope rules are in the (cached) system prompt; the per-turn switches never change it.
    assert "world.describe" in cli.SYSTEM_PROMPT
    assert "Never change land or elevation unless the DM asked" in cli.SYSTEM_PROMPT
    assert "Never hand-draw" in cli.SYSTEM_PROMPT
    a = cli.system_prompt("vocab")
    sys_path, _ = cli.write_turn_files(_req(tmp_path, protect_land=True, area={"x": 1, "y": 2, "width": 3, "height": 4, "label": "x"}))
    assert sys_path.read_text(encoding="utf-8") == cli.system_prompt("")
    assert a == cli.system_prompt("vocab")
