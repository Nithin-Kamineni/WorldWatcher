"""Publish (map editor Phase 8, services/map_publish.py): GM + player renders through export
jobs with a variant, "published at revision N" on the asset, stamping an unchanged render key,
and the player-safe live-update broadcasts."""
import asyncio
import time

import numpy as np
import pytest

from app.ws.manager import manager


@pytest.fixture
def sent(monkeypatch):
    """Every broadcast: (room, message)."""
    out = []

    async def fake(room, message, exclude=None):
        out.append((room, message))

    monkeypatch.setattr(manager, "broadcast", fake)
    return out


async def _project(client, ok, world):
    body = {"world_id": world["id"], "mode": "atlas", "name": "Publish Me", "width": 512, "height": 256, "document": {"groups": []}}
    return await ok(await client.post("/map-projects", json=body), 201)


async def _render(client, ok, project_id, colour, **extra):
    w, h = 300, 200
    img = np.zeros((h, w, 4), dtype=np.uint8)
    img[..., :3] = colour
    img[..., 3] = 255
    body = {"project_id": project_id, "width": w, "height": h, "chunk_size": 256, **extra}
    job_id = (await ok(await client.post("/jobs/export", json=body), 201))["job_id"]
    for cy in range(1):
        for cx in range(2):
            chunk = np.ascontiguousarray(img[0:200, cx * 256 : (cx + 1) * 256])
            assert (await client.put(f"/jobs/{job_id}/chunks/{cx}/{cy}", content=chunk.tobytes())).status_code == 204
    await ok(await client.post(f"/jobs/{job_id}/finish"), 202)
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        job = (await client.get(f"/jobs/{job_id}")).json()
        if job["status"] in ("done", "failed", "cancelled"):
            assert job["status"] == "done", job
            return job
        await asyncio.sleep(0.05)
    raise AssertionError("job did not finish")


async def test_publish_variants_state_and_stamp(client, ok, world, sent):
    p = await _project(client, ok, world)
    pid = p["id"]
    room = f"map-project-{pid}"
    state = await ok(await client.get(f"/map-projects/{pid}/publish"))
    assert state["gm"] is None and state["edited_since_publish"] and state["player_edited_since_publish"]

    # A plain export (no revision) fills only the GM column and records no publish.
    plain = await _render(client, ok, pid, (10, 20, 30))
    assert plain["variant"] == "gm"
    state = await ok(await client.get(f"/map-projects/{pid}/publish"))
    assert state["rendered_asset_id"] == plain["result"]["asset_id"] and state["player_asset_id"] is None
    assert state["gm"] is None

    # No GM-only layer: ONE render, both columns, both sides published at revision 1.
    both = await _render(client, ok, pid, (40, 50, 60), variant="both", revision=1, render_key="g1", player_render_key="p1")
    state = await ok(await client.get(f"/map-projects/{pid}/publish"))
    aid = both["result"]["asset_id"]
    assert state["rendered_asset_id"] == aid and state["player_asset_id"] == aid
    assert state["gm"]["revision"] == 1 and state["gm"]["key"] == "g1"
    assert state["player"]["revision"] == 1 and state["player"]["key"] == "p1"
    assert not state["edited_since_publish"] and not state["player_edited_since_publish"]
    card = next(m for m in (await ok(await client.get(f"/atlas/worlds/{world['id']}")))["maps"] if m["id"] == pid)
    assert card["published_revision"] == 1 and card["edited_since_publish"] is False
    assert (room, {"type": "project-published", "project_id": pid, "revision": 1, "variant": "both"}) in sent

    # A save broadcasts "saved, revision N" - nothing else - and makes the publish stale.
    sent.clear()
    saved = await ok(await client.patch(f"/map-projects/{pid}", json={"name": "Renamed"}, headers={"If-Match": "1"}))
    assert sent == [(room, {"type": "project-saved", "project_id": pid, "revision": saved["revision"]})]
    view = await ok(await client.get(f"/atlas/projects/{pid}/view"))
    assert view["published_revision"] == 1 and view["edited_since_publish"] is True
    # UI7: the Atlas card says the same, from the overview (one asset query for every card).
    card = next(m for m in (await ok(await client.get(f"/atlas/worlds/{world['id']}")))["maps"] if m["id"] == pid)
    assert card["published_revision"] == 1 and card["edited_since_publish"] is True

    # Stamping needs the stored key; a different key is a re-render (409).
    r = await client.post(f"/map-projects/{pid}/publish/stamp", json={"variant": "gm", "revision": 2, "render_key": "other"})
    assert r.status_code == 409
    r = await client.post(f"/map-projects/{pid}/publish/stamp", json={"variant": "gm", "revision": 99, "render_key": "g1"})
    assert r.status_code == 422
    state = await ok(await client.post(f"/map-projects/{pid}/publish/stamp", json={"variant": "both", "revision": 2, "render_key": "g1", "player_render_key": "p1"}))
    assert state["gm"]["revision"] == 2 and state["player"]["revision"] == 2 and not state["edited_since_publish"]

    # With a GM-only layer: two renders, the player render in its own column.
    gm = await _render(client, ok, pid, (70, 80, 90), variant="gm", revision=2, render_key="g2")
    pl = await _render(client, ok, pid, (11, 12, 13), variant="player", revision=2, render_key="p2")
    state = await ok(await client.get(f"/map-projects/{pid}/publish"))
    assert state["rendered_asset_id"] == gm["result"]["asset_id"] != state["player_asset_id"] == pl["result"]["asset_id"]
    assert state["gm"]["key"] == "g2" and state["player"]["key"] == "p2"
    pview = await ok(await client.get(f"/atlas/projects/{pid}/view", params={"player": "true"}))
    assert pview["rendered_asset_id"] is None and pview["player_asset_id"] == pl["result"]["asset_id"]
    assert pview["published_revision"] == 2 and pview["edited_since_publish"] is False
    # Player-side stamp checks the player key.
    assert (await client.post(f"/map-projects/{pid}/publish/stamp", json={"variant": "player", "revision": 2, "render_key": "g2"})).status_code == 409
    await ok(await client.post(f"/map-projects/{pid}/publish/stamp", json={"variant": "player", "revision": 2, "render_key": "p2"}))
