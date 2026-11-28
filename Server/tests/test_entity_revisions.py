"""Edit history (I-HIST): recorded on article writes, and Restore rewinds or recreates."""


async def _history(client, ok, world_id, entity_id=None):
    params = {"world_id": world_id}
    if entity_id:
        params["entity_id"] = entity_id
    return await ok(await client.get("/entity-revisions", params=params))


async def _article(client, ok, world, name):
    return await ok(
        await client.post(
            "/articles",
            json={"world_id": world["id"], "category": "organizations", "name": name, "body": "<p>v1</p>"},
        ),
        201,
    )


async def test_create_and_update_are_recorded(client, ok, world):
    article = await _article(client, ok, world, "Harbor Watch")
    history = await _history(client, ok, world["id"], article["id"])
    assert [r["action"] for r in history] == ["create"]
    assert history[0]["can_restore"] is False

    await ok(await client.patch(f"/articles/{article['id']}", json={"name": "Harbor Guard", "body": "<p>v2</p>"}))
    history = await _history(client, ok, world["id"], article["id"])
    assert [r["action"] for r in history] == ["update", "create"]
    assert {"name", "body"} <= {c["field"] for c in history[0]["changes"]}
    assert history[0]["entity_name"] == "Harbor Guard"
    assert history[0]["can_restore"] is True


async def test_a_no_op_save_records_nothing(client, ok, world):
    article = await _article(client, ok, world, "Lighthouse")
    # The client PATCHes the full payload every save; unchanged values must not count.
    await ok(await client.patch(f"/articles/{article['id']}", json={"name": "Lighthouse", "body": "<p>v1</p>"}))
    assert [r["action"] for r in await _history(client, ok, world["id"], article["id"])] == ["create"]


async def test_restore_rewinds_an_update(client, ok, world):
    article = await _article(client, ok, world, "Old Mill")
    await ok(await client.patch(f"/articles/{article['id']}", json={"name": "New Mill", "body": "<p>v2</p>"}))
    update_rev = (await _history(client, ok, world["id"], article["id"]))[0]

    result = await ok(await client.post(f"/entity-revisions/{update_rev['id']}/restore"))
    assert result["recreated"] is False and result["revision"]["action"] == "restore"

    restored = await ok(await client.get(f"/articles/{article['id']}"))
    assert (restored["name"], restored["body"]) == ("Old Mill", "<p>v1</p>")

    # Restoring again is a no-op: the entity already matches, so no new history row.
    again = await ok(await client.post(f"/entity-revisions/{update_rev['id']}/restore"))
    assert again["revision"] is None
    assert [r["action"] for r in await _history(client, ok, world["id"], article["id"])] == [
        "restore",
        "update",
        "create",
    ]


async def test_restore_recreates_a_deleted_article_at_its_original_id(client, ok, world):
    article = await _article(client, ok, world, "Ruined Keep")
    await ok(await client.delete(f"/articles/{article['id']}"), 204)
    assert (await client.get(f"/articles/{article['id']}")).status_code == 404

    delete_rev = (await _history(client, ok, world["id"], article["id"]))[0]
    assert delete_rev["action"] == "delete" and delete_rev["can_restore"] is True

    result = await ok(await client.post(f"/entity-revisions/{delete_rev['id']}/restore"))
    assert result["recreated"] is True and result["entity_id"] == article["id"]
    back = await ok(await client.get(f"/articles/{article['id']}"))
    assert (back["name"], back["body"]) == ("Ruined Keep", "<p>v1</p>")


async def test_a_create_revision_cannot_be_restored(client, ok, world):
    article = await _article(client, ok, world, "Fresh")
    create_rev = (await _history(client, ok, world["id"], article["id"]))[0]
    assert (await client.post(f"/entity-revisions/{create_rev['id']}/restore")).status_code == 400


async def test_policy_and_clearing_a_worlds_history(client, ok, world):
    policy = await ok(await client.get("/entity-revisions/policy"))
    assert policy["window_hours"] >= 1 and policy["min_rows"] >= 1

    await _article(client, ok, world, "Temp")
    assert await _history(client, ok, world["id"])
    await ok(await client.delete("/entity-revisions", params={"world_id": world["id"]}), 204)
    assert await _history(client, ok, world["id"]) == []
