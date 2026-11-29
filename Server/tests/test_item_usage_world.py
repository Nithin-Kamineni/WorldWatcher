"""World-scoped item usage (checklist ED6a 13): atlas maps have no campaign, so the editor's
name generator records its table picks against the world. Campaign behaviour is unchanged."""


async def test_world_scope_upsert_and_list(client, ok, world, campaign):
    tid = "11111111-2222-4333-8444-555555555555"
    # Two uses + one open on the world scope fold into ONE row (partial unique index upsert).
    for event in ("use", "use", "open"):
        await ok(await client.post("/item-usage", json={"world_id": world["id"], "kind": "random-tables", "item_id": tid, "event": event}))
    rows = await ok(await client.get("/item-usage", params={"world_id": world["id"]}))
    assert len(rows) == 1
    assert rows[0]["rolls"] == 2 and rows[0]["opens"] == 1
    assert rows[0]["world_id"] == world["id"] and rows[0]["campaign_id"] is None

    # A campaign row of the same item is separate, and neither scope lists the other's rows.
    await ok(await client.post("/item-usage", json={"campaign_id": campaign["id"], "kind": "random-tables", "item_id": tid, "event": "use", "count": 5}))
    camp = await ok(await client.get("/item-usage", params={"campaign_id": campaign["id"]}))
    assert [(r["rolls"], r["world_id"]) for r in camp] == [(5, None)]
    assert len(await ok(await client.get("/item-usage", params={"world_id": world["id"]}))) == 1

    # campaign wins when both are sent: the row is campaign-scoped, world_id stays NULL.
    both = await ok(await client.post("/item-usage", json={"campaign_id": campaign["id"], "world_id": world["id"], "kind": "random-tables", "item_id": tid, "event": "use"}))
    assert both["rolls"] == 6 and both["world_id"] is None

    # kind filter + clear by world leaves the campaign alone.
    assert await ok(await client.get("/item-usage", params={"world_id": world["id"], "kind": "stats"})) == []
    assert (await client.delete("/item-usage", params={"world_id": world["id"]})).status_code == 204
    assert await ok(await client.get("/item-usage", params={"world_id": world["id"]})) == []
    assert len(await ok(await client.get("/item-usage", params={"campaign_id": campaign["id"]}))) == 1


async def test_scope_required(client):
    r = await client.post("/item-usage", json={"kind": "random-tables", "item_id": "x"})
    assert r.status_code == 422
    assert (await client.get("/item-usage")).status_code == 422
