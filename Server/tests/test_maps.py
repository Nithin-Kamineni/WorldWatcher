"""Maps, floors and map tokens: the routers the map page writes through on every edit."""

ZERO_ID = "00000000-0000-0000-0000-000000000000"


async def _map(client, ok, campaign, name):
    return await ok(await client.post("/maps", json={"campaign_id": campaign["id"], "name": name}), 201)


async def _floor(client, ok, map_id, asset, name="Ground"):
    return await ok(
        await client.post(f"/maps/{map_id}/floors", json={"name": name, "background_asset_id": asset["id"]}), 201
    )


async def test_map_and_floor_round_trip(client, ok, campaign, map_asset):
    created = await _map(client, ok, campaign, "Sunken Grotto")
    map_id = created["id"]
    assert created["slug"] == "sunken-grotto"

    patched = await ok(await client.patch(f"/maps/{map_id}", json={"grid_enabled": True, "grid_size": 32}))
    assert patched["grid_enabled"] is True and patched["grid_size"] == 32
    assert patched["name"] == "Sunken Grotto"

    listed = await ok(await client.get("/maps", params={"campaign_id": campaign["id"]}))
    assert [m["id"] for m in listed["items"]] == [map_id]

    floor = await _floor(client, ok, map_id, map_asset)
    walls = [{"id": "w1", "points": [0, 0, 100, 0]}]
    floor = await ok(await client.patch(f"/map-floors/{floor['id']}", json={"walls": walls, "rotation": 90}))
    assert floor["walls"] == walls and floor["rotation"] == 90
    assert [f["id"] for f in await ok(await client.get(f"/maps/{map_id}/floors"))] == [floor["id"]]

    await ok(await client.delete(f"/maps/{map_id}"), 204)
    assert (await client.get(f"/maps/{map_id}")).status_code == 404
    assert (await client.get(f"/map-floors/{floor['id']}")).status_code == 404


async def test_renaming_a_map_changes_its_slug_and_collisions_get_a_suffix(client, ok, campaign):
    created = await _map(client, ok, campaign, "Old Name")
    renamed = await ok(await client.patch(f"/maps/{created['id']}", json={"name": "New Name"}))
    assert renamed["slug"] == "new-name"
    twin = await _map(client, ok, campaign, "New Name")
    assert twin["slug"] == "new-name-2"


async def test_map_token_round_trip(client, ok, campaign, map_asset):
    map_id = (await _map(client, ok, campaign, "Arena"))["id"]
    floor_id = (await _floor(client, ok, map_id, map_asset, "Pit"))["id"]

    token = await ok(
        await client.post(
            f"/map-floors/{floor_id}/tokens",
            json={"name": "Goblin", "x": 120.5, "y": 64, "size": 1, "current_hp": 7, "max_hp": 7},
        ),
        201,
    )
    assert token["map_floor_id"] == floor_id

    moved = await ok(await client.patch(f"/map-tokens/{token['id']}", json={"x": 200, "current_hp": 3}))
    assert (moved["x"], moved["y"], moved["current_hp"], moved["max_hp"]) == (200, 64, 3, 7)

    tokens = await ok(await client.get(f"/map-floors/{floor_id}/tokens"))
    assert [(t["id"], t["x"]) for t in tokens] == [(token["id"], 200)]

    await ok(await client.delete(f"/map-tokens/{token['id']}"), 204)
    assert await ok(await client.get(f"/map-floors/{floor_id}/tokens")) == []
    assert (await client.get(f"/map-tokens/{token['id']}")).status_code == 404


async def test_writes_to_missing_rows_are_404(client):
    token = {"name": "x", "x": 0, "y": 0, "size": 1}
    assert (await client.post(f"/map-floors/{ZERO_ID}/tokens", json=token)).status_code == 404
    assert (await client.patch(f"/map-tokens/{ZERO_ID}", json={"x": 1})).status_code == 404
    assert (await client.patch(f"/maps/{ZERO_ID}", json={"name": "x"})).status_code == 404
