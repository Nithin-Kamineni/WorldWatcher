"""Encounters and their creature roster / rewards."""


async def test_encounter_round_trip(client, ok, campaign):
    encounter = await ok(
        await client.post("/encounters", json={"campaign_id": campaign["id"], "name": "Ambush at the Ford"}), 201
    )
    enc_id = encounter["id"]

    patched = await ok(await client.patch(f"/encounters/{enc_id}", json={"difficulty": "hard", "description": "Wet."}))
    assert patched["difficulty"] == "hard" and patched["name"] == "Ambush at the Ford"

    entry = await ok(
        await client.post(f"/encounters/{enc_id}/creatures", json={"custom_name": "Bandit", "quantity": 3}), 201
    )
    entry = await ok(await client.patch(f"/encounters/creatures/{entry['id']}", json={"quantity": 5}))
    assert entry["quantity"] == 5

    detail = await ok(await client.get(f"/encounters/{enc_id}"))
    assert detail["name"] == "Ambush at the Ford" and detail["difficulty"] == "hard"
    assert [c["quantity"] for c in await ok(await client.get(f"/encounters/{enc_id}/creatures"))] == [5]

    await ok(await client.delete(f"/encounters/creatures/{entry['id']}"), 204)
    assert await ok(await client.get(f"/encounters/{enc_id}/creatures")) == []

    await ok(await client.delete(f"/encounters/{enc_id}"), 204)
    assert (await client.get(f"/encounters/{enc_id}")).status_code == 404


async def test_encounter_rewards_replace_and_clear(client, ok, campaign):
    enc = await ok(
        await client.post(
            "/encounters",
            json={
                "campaign_id": campaign["id"],
                "name": "Treasure Room",
                "rewards": [{"kind": "currency", "description": "40 gp", "quantity": 1}],
            },
        ),
        201,
    )
    assert [r["description"] for r in enc["rewards"]] == ["40 gp"]

    untouched = await ok(await client.patch(f"/encounters/{enc['id']}", json={"theme": "loot"}))
    assert len(untouched["rewards"]) == 1, "an absent rewards field must leave them alone"

    cleared = await ok(await client.patch(f"/encounters/{enc['id']}", json={"rewards": []}))
    assert cleared["rewards"] == []
