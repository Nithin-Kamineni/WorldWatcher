"""Send to campaign map / Save to library / the player floor read (map editor Phase 7,
routers/battlemap_send.py; the field rule itself is tested in test_battlemap_send.py)."""
import uuid

import pytest

from app.ws.manager import manager


@pytest.fixture
def sent(monkeypatch):
    out = []

    async def fake(room, message, exclude=None):
        out.append((room, message))

    monkeypatch.setattr(manager, "broadcast", fake)
    return out


async def _asset(client, ok):
    png = bytes.fromhex(
        "89504e470d0a1a0a0000000d4948445200000001000000010806000000"
        "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082"
    ) + uuid.uuid4().bytes
    return await ok(await client.post("/assets/upload", params={"asset_type": "map"}, files={"file": ("f.png", png, "image/png")}), 201)


async def _project(client, ok, world, campaign_id=None, mode="battlemap"):
    body = {"world_id": world["id"], "campaign_id": campaign_id, "mode": mode, "name": "Crypt", "width": 1400, "height": 1400, "document": {"groups": []}}
    return await ok(await client.post("/map-projects", json=body), 201)


WALLS = [{"id": "w1", "points": [0, 0, 700, 0]}, {"id": "w2", "points": [700, 0, 700, 700]}]
DOORS = [{"id": "d1", "points": [700, 700, 700, 840], "open": False}, {"id": "d2", "points": [0, 700, 140, 700], "open": False, "secret": True}]
LIGHTING = {"ambient": 0.5, "lights": [{"id": "q1", "x": 70, "y": 70, "bright": 20, "dim": 40, "colour": "#ffb35c"}, {"id": "q2", "x": 9, "y": 9, "bright": 5, "dim": 10, "colour": "#ffffff", "gmOnly": True}]}


def _floor(fid, asset, order=0, name=None, **over):
    f = {
        "editor_floor_id": fid,
        "name": name or f"Floor {fid}",
        "sort_order": order,
        "asset_id": asset["id"],
        "width": 1400,
        "height": 1400,
        "authored_stage": {"width": 180, "height": 180, "fitScale": 18 / 140},
        "walls": WALLS,
        "doors": DOORS,
        "lighting": LIGHTING,
    }
    f.update(over)
    return f


async def _send(client, project_id, body):
    return await client.post(f"/map-projects/{project_id}/send", json=body)


async def test_send_creates_then_resend_keeps_play_state(client, ok, world, campaign, sent):
    a1 = await _asset(client, ok)
    p = await _project(client, ok, world, campaign["id"])
    body = {"campaign_id": campaign["id"], "map_id": None, "map_name": "The Crypt", "grid_size": 18, "floors": [_floor("f1", a1), _floor("f2", a1, 1, "Cellar")]}
    first = await ok(await _send(client, p["id"], body))
    m = first["map"]
    assert first["created_map"] and first["created_floors"] == ["f1", "f2"] and first["kept_floors"] == []
    assert m["campaign_id"] == campaign["id"] and m["grid_enabled"] and m["grid_size"] == 18 and m["grid_type"] == "square"
    assert m["primary_floor_id"] == first["floors"][0]["id"]
    f1, f2 = first["floors"]
    assert (f1["name"], f2["name"]) == ("Floor f1", "Cellar")
    assert f1["walls"] == WALLS and f1["doors"] == DOORS and f1["lighting"] == LIGHTING
    assert f1["raw_data"]["editorFloorId"] == "f1" and f1["raw_data"]["authoredStage"]["fitScale"] == pytest.approx(18 / 140)
    assert f1["raw_data"]["editorSend"]["hashes"]["walls"]
    linked = await ok(await client.get(f"/map-projects/{p['id']}"))
    assert linked["linked_map_id"] == m["id"]

    # Play on the map: a token, initiative + explored fog in raw_data, a door opened.
    token = await ok(await client.post(f"/map-floors/{f1['id']}/tokens", json={"name": "Hero", "x": 10, "y": 10, "size": 1}), 201)
    raw = {**f1["raw_data"], "fog": {"enabled": True, "explored": "AAAA", "w": 4, "h": 4}, "initiative": {"round": 2}}
    doors_open = [{**DOORS[0], "open": True}, DOORS[1]]
    await ok(await client.patch(f"/map-floors/{f1['id']}", json={"raw_data": raw, "doors": doors_open}))

    # Re-send with a new image and a moved wall: silent (opening a door is not a map edit).
    a2 = await _asset(client, ok)
    walls2 = [{"id": "w1", "points": [0, 0, 560, 0]}]
    body2 = {**body, "map_id": m["id"], "floors": [_floor("f1", a2, walls=walls2), _floor("f2", a1, 1, "Cellar")]}
    sent.clear()
    second = await ok(await _send(client, p["id"], body2))
    assert not second["created_map"] and second["created_floors"] == []
    g1 = next(f for f in second["floors"] if f["id"] == f1["id"])
    assert g1["background_asset_id"] == a2["id"] and g1["walls"] == walls2
    assert g1["doors"][0]["open"] is True  # door state kept by id
    assert g1["raw_data"]["fog"]["explored"] == "AAAA" and g1["raw_data"]["initiative"] == {"round": 2}
    tokens = await ok(await client.get(f"/map-floors/{f1['id']}/tokens"))
    assert [t["id"] for t in tokens] == [token["id"]]
    rooms = {room for room, msg in sent if msg["type"] == "floor:updated"}
    assert rooms == {f"floor-{f1['id']}", f"floor-{f2['id']}"}
    assert any(msg["type"] == "map:updated" for _, msg in sent)


async def test_send_conflict_then_each_choice(client, ok, world, campaign, sent):
    a = await _asset(client, ok)
    p = await _project(client, ok, world, campaign["id"])
    body = {"campaign_id": campaign["id"], "grid_size": 20, "floors": [_floor("f1", a)]}
    first = await ok(await _send(client, p["id"], body))
    map_id, fid = first["map"]["id"], first["floors"][0]["id"]
    # The DM adds a wall on the map page.
    map_wall = {"id": "mw", "points": [1, 1, 2, 2]}
    await ok(await client.patch(f"/map-floors/{fid}", json={"walls": WALLS + [map_wall]}))

    editor_walls = [{"id": "w1", "points": [0, 0, 100, 0]}, {"id": "w9", "points": [5, 5, 6, 6]}]
    body = {**body, "map_id": map_id, "floors": [_floor("f1", a, walls=editor_walls)]}
    res = await _send(client, p["id"], body)
    assert res.status_code == 409
    conflicts = res.json()["conflicts"]
    assert conflicts == [{"editor_floor_id": "f1", "map_floor_id": fid, "name": "Floor f1", "fields": ["walls"]}]
    unchanged = await ok(await client.get(f"/map-floors/{fid}"))
    assert unchanged["walls"] == WALLS + [map_wall]

    merged = await ok(await _send(client, p["id"], {**body, "floors": [_floor("f1", a, walls=editor_walls, choice="merge")]}))
    # Editor items replace same ids; w2 (sent last time, gone from the editor) leaves; mw stays.
    assert [w["id"] for w in merged["floors"][0]["walls"]] == ["w1", "w9", "mw"]

    await ok(await client.patch(f"/map-floors/{fid}", json={"walls": [map_wall]}))
    kept = await ok(await _send(client, p["id"], {**body, "floors": [_floor("f1", a, walls=editor_walls, choice="keep")]}))
    assert kept["floors"][0]["walls"] == [map_wall]
    # After "keep" the stored hash matches the map's walls: the next auto send is silent.
    again = await ok(await _send(client, p["id"], {**body, "floors": [_floor("f1", a, walls=editor_walls)]}))
    assert again["floors"][0]["walls"] == editor_walls

    await ok(await client.patch(f"/map-floors/{fid}", json={"walls": [map_wall]}))
    replaced = await ok(await _send(client, p["id"], {**body, "floors": [_floor("f1", a, walls=editor_walls, choice="replace")]}))
    assert replaced["floors"][0]["walls"] == editor_walls


async def test_send_keeps_floors_only_on_the_map(client, ok, world, campaign, sent):
    a = await _asset(client, ok)
    p = await _project(client, ok, world, campaign["id"])
    first = await ok(await _send(client, p["id"], {"campaign_id": campaign["id"], "grid_size": 18, "floors": [_floor("f1", a), _floor("f2", a, 1)]}))
    map_id = first["map"]["id"]
    extra = await ok(await client.post(f"/maps/{map_id}/floors", json={"name": "Hand-made", "background_asset_id": a["id"], "sort_order": 0}), 201)
    # f2 deleted in the editor, a new f3 added.
    second = await ok(await _send(client, p["id"], {"campaign_id": campaign["id"], "map_id": map_id, "grid_size": 18, "floors": [_floor("f1", a), _floor("f3", a, 1, "Attic")]}))
    assert second["created_floors"] == ["f3"]
    assert sorted(k["name"] for k in second["kept_floors"]) == ["Floor f2", "Hand-made"]
    names = [f["name"] for f in second["floors"]]
    assert names[:2] == ["Floor f1", "Attic"] and set(names[2:]) == {"Floor f2", "Hand-made"}
    assert extra["id"] in {f["id"] for f in second["floors"]}


async def test_send_validation(client, ok, world, campaign):
    a = await _asset(client, ok)
    atlas = await _project(client, ok, world, mode="atlas")
    assert (await _send(client, atlas["id"], {"campaign_id": campaign["id"], "grid_size": 18, "floors": [_floor("f1", a)]})).status_code == 422
    p = await _project(client, ok, world)
    other_world = await ok(await client.post("/worlds", json={"name": f"Other {uuid.uuid4().hex[:6]}"}), 201)
    other = await ok(await client.post("/campaigns", json={"world_id": other_world["id"], "name": "X"}), 201)
    assert (await _send(client, p["id"], {"campaign_id": other["id"], "grid_size": 18, "floors": [_floor("f1", a)]})).status_code == 422
    bad_asset = {**_floor("f1", a), "asset_id": str(uuid.uuid4())}
    assert (await _send(client, p["id"], {"campaign_id": campaign["id"], "grid_size": 18, "floors": [bad_asset]})).status_code == 422
    dup = [_floor("f1", a), _floor("f1", a, 1)]
    assert (await _send(client, p["id"], {"campaign_id": campaign["id"], "grid_size": 18, "floors": dup})).status_code == 422


async def test_send_target_and_map_sources(client, ok, world, campaign, sent):
    a = await _asset(client, ok)
    p = await _project(client, ok, world, campaign["id"])
    empty = await ok(await client.get(f"/map-projects/{p['id']}/send-target"))
    assert empty["linked_map"] is None and empty["floors"] == []
    res = await ok(await _send(client, p["id"], {"campaign_id": campaign["id"], "grid_size": 18, "floors": [_floor("f1", a)]}))
    target = await ok(await client.get(f"/map-projects/{p['id']}/send-target", params={"campaign_id": campaign["id"]}))
    assert target["linked_map"]["id"] == res["map"]["id"] and len(target["floors"]) == 1
    sources = await ok(await client.get("/map-sources", params={"map_ids": [res["map"]["id"], str(uuid.uuid4())]}))
    assert sources == [{"map_id": res["map"]["id"], "project_id": p["id"], "world_id": world["id"], "campaign_id": campaign["id"], "name": "Crypt", "slug": p["slug"], "link": "campaign"}]


async def test_player_floor_read(client, ok, world, campaign, sent):
    a = await _asset(client, ok)
    p = await _project(client, ok, world, campaign["id"])
    res = await ok(await _send(client, p["id"], {"campaign_id": campaign["id"], "grid_size": 18, "floors": [_floor("f1", a)]}))
    map_id, fid = res["map"]["id"], res["floors"][0]["id"]
    view = await ok(await client.get(f"/maps/{map_id}/floors/{fid}/player"))
    # The closed secret door is a plain wall with an opaque id; the GM-only light is gone.
    assert [d["id"] for d in view["doors"]] == ["d1"] and "secret" not in view["doors"][0]
    assert len(view["walls"]) == 3 and view["walls"][2]["points"] == DOORS[1]["points"] and view["walls"][2]["id"] != "d2"
    assert [l["id"] for l in view["lighting"]["lights"]] == ["q1"] and view["lighting"]["ambient"] == 0.5
    assert view["authored_stage"]["width"] == 180 and view["background_asset_id"] == a["id"]
    assert "raw_data" not in view
    assert (await client.get(f"/maps/{uuid.uuid4()}/floors/{fid}/player")).status_code == 404


async def test_library_save_resave_and_add_to_campaign(client, ok, world, campaign):
    a = await _asset(client, ok)
    p = await _project(client, ok, world)  # a world-level battlemap (no campaign)
    body = {"name": "Crypt of Bones", "description": "Two rooms", "tags": ["floors:2", "size:small", "light:dark"], "grid_size": 18, "floors": [_floor("f1", a), _floor("f2", a, 1)]}
    first = await ok(await client.post(f"/map-projects/{p['id']}/library", json=body))
    lib = first["map"]
    assert first["created"] and lib["campaign_id"] is None and sorted(lib["tags"]) == ["floors:2", "light:dark", "size:small"]
    assert len(lib["floors"]) == 2 and lib["raw_data"]["library"]["source"] == "editor"
    assert (await ok(await client.get(f"/map-projects/{p['id']}")))["library_map_id"] == lib["id"]
    listing = await ok(await client.get("/map-library", params={"q": "Crypt of Bones"}))
    assert [m["id"] for m in listing["items"]] == [lib["id"]]

    # Re-save UPDATES the same row: one floor now, new walls, new tags.
    body2 = {**body, "name": "Crypt of Bones II", "tags": ["floors:1"], "floors": [_floor("f1", a, walls=[{"id": "w5", "points": [0, 0, 1, 1]}])]}
    second = await ok(await client.post(f"/map-projects/{p['id']}/library", json=body2))
    assert not second["created"] and second["map"]["id"] == lib["id"] and second["map"]["name"] == "Crypt of Bones II"
    assert second["map"]["tags"] == ["floors:1"] and len(second["map"]["floors"]) == 1
    floors = await ok(await client.get(f"/maps/{lib['id']}/floors"))
    assert floors[0]["walls"] == [{"id": "w5", "points": [0, 0, 1, 1]}]

    # Add to campaign is still a copy - and it carries the walls, doors and lights.
    copy = await ok(await client.post(f"/map-library/{lib['id']}/add-to-campaign", json={"campaign_id": campaign["id"]}), 201)
    assert copy["id"] != lib["id"] and copy["campaign_id"] == campaign["id"]
    copy_floors = await ok(await client.get(f"/maps/{copy['id']}/floors"))
    assert copy_floors[0]["walls"] == floors[0]["walls"] and copy_floors[0]["doors"] == DOORS and copy_floors[0]["lighting"] == LIGHTING
    assert "editorFloorId" not in (copy_floors[0]["raw_data"] or {})

    assert (await client.post(f"/map-projects/{p['id']}/library", json={**body, "tags": ["nonsense"]})).status_code == 422
