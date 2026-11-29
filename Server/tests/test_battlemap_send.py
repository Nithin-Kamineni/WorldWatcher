"""Re-send merge rule (map editor Phase 7, services/battlemap_send.py). Pure - no DB."""
from app.services.battlemap_send import changed_on_map, content_hash, merge_floor

W1 = {"id": "w1", "points": [0, 0, 140, 0]}
W2 = {"id": "w2", "points": [140, 0, 140, 140]}
D1 = {"id": "d1", "points": [140, 140, 140, 280], "open": False}
L1 = {"id": "q1", "x": 70, "y": 70, "bright": 20, "dim": 40, "colour": "#ffb35c"}
EDITOR = {"walls": [W1, W2], "doors": [D1], "lighting": {"ambient": 0.5, "lights": [L1]}}


def sent_floor():
    """A floor exactly as the first send left it."""
    first = merge_floor(None, EDITOR)
    assert not first.conflict
    return {"walls": first.walls, "doors": first.doors, "lighting": first.lighting, "raw_data": {"editorSend": first.send_record, "fog": {"explored": "AAA"}}}


def test_first_send_stores_the_editor_content():
    m = merge_floor(None, EDITOR)
    assert m.walls == [W1, W2] and m.doors == [D1] and m.lighting == EDITOR["lighting"]
    assert m.send_record["ids"] == {"walls": ["w1", "w2"], "doors": ["d1"], "lighting": ["q1"]}
    assert m.send_record["hashes"]["walls"] == content_hash("walls", [W2, W1])  # order-free


def test_untouched_floor_is_replaced_silently_and_door_state_kept():
    floor = sent_floor()
    floor["doors"] = [{**D1, "open": True}]  # opened during play: not an edit
    assert changed_on_map(floor) == []
    new = {"walls": [W1], "doors": [{**D1, "points": [140, 140, 140, 300]}], "lighting": {"ambient": 0, "lights": []}}
    m = merge_floor(floor, new)
    assert not m.conflict
    assert m.walls == [W1]
    assert m.doors == [{"id": "d1", "points": [140, 140, 140, 300], "open": True}]
    assert m.lighting == {"ambient": 0, "lights": []}


def test_a_map_page_edit_is_a_conflict_under_auto():
    floor = sent_floor()
    floor["walls"] = floor["walls"] + [{"id": "map-added", "points": [0, 0, 0, 140]}]
    assert changed_on_map(floor) == ["walls"]
    m = merge_floor(floor, EDITOR)
    assert m.conflict == ["walls"]


def test_a_floor_never_sent_with_walls_is_a_conflict_but_an_empty_one_is_not():
    assert merge_floor({"walls": [W1], "doors": None, "lighting": None, "raw_data": {}}, EDITOR).conflict == ["walls"]
    assert merge_floor({"walls": None, "doors": None, "lighting": None, "raw_data": None}, EDITOR).conflict == []


def test_replace_keep_merge():
    floor = sent_floor()
    added = {"id": "map-added", "points": [0, 0, 0, 140]}
    floor["walls"] = floor["walls"] + [added]
    new = {"walls": [{**W1, "points": [0, 0, 280, 0]}], "doors": [], "lighting": {"ambient": 0.2, "lights": [L1]}}

    rep = merge_floor(floor, new, "replace")
    assert rep.walls == new["walls"] and rep.doors == []

    keep = merge_floor(floor, new, "keep")
    assert keep.walls == floor["walls"] and keep.doors == floor["doors"] and keep.lighting == floor["lighting"]

    mer = merge_floor(floor, new, "merge")
    # Editor's w1 replaces the map's; w2 was deleted in the editor (it was sent before) -> gone;
    # the map page's own wall stays.
    assert mer.walls == [new["walls"][0], added]
    assert mer.lighting == {"ambient": 0.2, "lights": [L1]}

    # After any choice, the stored content matches the record: the next auto send is silent.
    nxt = {**floor, "walls": mer.walls, "doors": mer.doors, "lighting": mer.lighting, "raw_data": {"editorSend": mer.send_record}}
    assert changed_on_map(nxt) == []
