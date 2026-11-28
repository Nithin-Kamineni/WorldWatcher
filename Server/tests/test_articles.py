"""Articles and shop stock (article_stock_items, references into the item compendium)."""
import uuid


async def _item(client, ok, name):
    slug = f"{name.lower()}-{uuid.uuid4().hex[:6]}"
    return await ok(await client.post("/items", json={"name": name, "slug": slug, "rarity": "common"}), 201)


async def _article(client, ok, world, name):
    return await ok(
        await client.post("/articles", json={"world_id": world["id"], "category": "places", "name": name}), 201
    )


async def test_article_round_trip(client, ok, world):
    article = await _article(client, ok, world, "The Rusty Anchor")
    assert article["slug"] == "the-rusty-anchor"

    updated = await ok(await client.patch(f"/articles/{article['id']}", json={"body": "<p>A dockside tavern.</p>"}))
    assert updated["body"] == "<p>A dockside tavern.</p>" and updated["name"] == "The Rusty Anchor"
    assert (await ok(await client.get(f"/articles/{article['id']}")))["body"] == "<p>A dockside tavern.</p>"

    listed = await ok(await client.get("/articles", params={"world_id": world["id"]}))
    assert [a["id"] for a in listed["items"]] == [article["id"]]

    await ok(await client.delete(f"/articles/{article['id']}"), 204)
    assert (await client.get(f"/articles/{article['id']}")).status_code == 404


async def test_shop_stock_add_reorder_remove(client, ok, world):
    shop = await _article(client, ok, world, "Curio Shop")
    rope = await _item(client, ok, "Rope")
    lamp = await _item(client, ok, "Lamp")
    assert await ok(await client.get(f"/articles/{shop['id']}/stock")) == []

    stock = await ok(
        await client.put(
            f"/articles/{shop['id']}/stock",
            json=[
                {"item_id": rope["id"], "quantity": 2, "price_gp": 1},
                {"item_id": lamp["id"], "quantity": 1, "price_gp": 0.5},
                {"item_id": rope["id"], "quantity": 99},  # listed twice: the first entry wins
            ],
        )
    )
    assert [(s["item_name"], s["quantity"], s["sort_order"]) for s in stock] == [("Rope", 2, 0), ("Lamp", 1, 1)]
    assert stock[1]["price_gp"] == 0.5

    # Removing an item is sending the shelf without it.
    stock = await ok(await client.put(f"/articles/{shop['id']}/stock", json=[{"item_id": lamp["id"], "quantity": 4}]))
    assert [(s["item_name"], s["quantity"]) for s in stock] == [("Lamp", 4)]
    assert [s["item_id"] for s in await ok(await client.get(f"/articles/{shop['id']}/stock"))] == [lamp["id"]]

    assert await ok(await client.put(f"/articles/{shop['id']}/stock", json=[])) == []
    assert await ok(await client.get(f"/articles/{shop['id']}/stock")) == []


async def test_stock_rejects_unknown_item_and_keeps_the_shelf(client, ok, world):
    shop = await _article(client, ok, world, "Smithy")
    nails = await _item(client, ok, "Nails")
    await ok(await client.put(f"/articles/{shop['id']}/stock", json=[{"item_id": nails["id"]}]))

    response = await client.put(f"/articles/{shop['id']}/stock", json=[{"item_id": str(uuid.uuid4())}])
    assert response.status_code == 422
    assert [s["item_id"] for s in await ok(await client.get(f"/articles/{shop['id']}/stock"))] == [nails["id"]]


async def test_deleting_a_shop_removes_its_stock_rows(client, ok, world):
    shop = await _article(client, ok, world, "Closing Down")
    gem = await _item(client, ok, "Gem")
    await ok(await client.put(f"/articles/{shop['id']}/stock", json=[{"item_id": gem["id"]}]))
    await ok(await client.delete(f"/articles/{shop['id']}"), 204)
    # The item itself is compendium content and must survive its shop.
    assert (await client.get(f"/items/{gem['id']}")).status_code == 200
