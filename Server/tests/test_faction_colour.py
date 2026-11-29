"""Faction colour (map editor Phase 8, 5R): `factions.color` is read/written through the faction
API, validated as '#rrggbb', clearable with null, and what the atlas link resolver hands a linked
territory (explicit, else the hashed fallback)."""
from app.services.atlas_links import faction_fallback_colour


async def test_faction_colour_round_trip(client, ok, world, campaign):
    created = await ok(await client.post("/factions", json={"campaign_id": campaign["id"], "name": "Red Hand", "color": "#aa3322"}), 201)
    assert created["color"] == "#aa3322"
    fid = created["id"]

    got = await ok(await client.get(f"/factions/{fid}"))
    assert got["color"] == "#aa3322"

    patched = await ok(await client.patch(f"/factions/{fid}", json={"color": "#112233"}))
    assert patched["color"] == "#112233"

    # The resolver gives a linked territory the explicit colour...
    rows = await ok(await client.post("/atlas/links/resolve", json={"world_id": world["id"], "links": [{"type": "faction", "id": fid}]}))
    assert rows[0]["colour"] == "#112233"

    # ...and after clearing it, the hashed fallback the client computes too.
    cleared = await ok(await client.patch(f"/factions/{fid}", json={"color": None}))
    assert cleared["color"] is None
    rows = await ok(await client.post("/atlas/links/resolve", json={"world_id": world["id"], "links": [{"type": "faction", "id": fid}]}))
    assert rows[0]["colour"] == faction_fallback_colour(fid)


async def test_faction_colour_rejects_non_hex(client, ok, campaign):
    r = await client.post("/factions", json={"campaign_id": campaign["id"], "name": "Bad", "color": "red"})
    assert r.status_code == 422
    created = await ok(await client.post("/factions", json={"campaign_id": campaign["id"], "name": "Plain"}), 201)
    assert created["color"] is None
    r = await client.patch(f"/factions/{created['id']}", json={"color": "#12345"})
    assert r.status_code == 422
