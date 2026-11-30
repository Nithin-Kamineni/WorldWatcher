"""Map editor Phase 9: snapshot retention / rename / reversible restore, duplicate, templates,
saved themes, and deleting a world that has campaign content (ED7a 16) + its tile folders."""
import os
import uuid

from tests.test_map_projects import _doc, _project, _put, _sql, _tile, _tile_file
from app.core.config import settings
from app.api.routers.map_projects import AUTO_SNAPSHOTS_KEPT


async def _painted(client, ok, world, **kw):
    data, h = _tile()
    project = await _project(client, ok, world, **kw)
    assert (await _put(client, project["id"], data, h)).status_code == 201
    patched = await client.patch(
        f"/map-projects/{project['id']}", json={"document": _doc(h)}, headers={"If-Match": str(project["revision"])}
    )
    assert patched.status_code == 200, patched.text
    return patched.json(), h, data


# ---------------------------------------------------------------- snapshots


async def test_auto_snapshots_are_pruned_manual_kept(client, ok, world):
    project = await _project(client, ok, world)
    pid = project["id"]
    await ok(await client.post(f"/map-projects/{pid}/snapshots", json={"name": "Mine"}), 201)
    for i in range(AUTO_SNAPSHOTS_KEPT + 3):
        await ok(await client.post(f"/map-projects/{pid}/snapshots", json={"name": f"auto {i}", "auto": True}), 201)
    snaps = await ok(await client.get(f"/map-projects/{pid}/snapshots"))
    autos = [s for s in snaps if s["auto"]]
    assert len(autos) == AUTO_SNAPSHOTS_KEPT
    assert "auto 0" not in {s["name"] for s in autos} and f"auto {AUTO_SNAPSHOTS_KEPT + 2}" in {s["name"] for s in autos}
    assert [s["name"] for s in snaps if not s["auto"]] == ["Mine"]


async def test_rename_snapshot(client, ok, world):
    pid = (await _project(client, ok, world))["id"]
    snap = await ok(await client.post(f"/map-projects/{pid}/snapshots", json={"name": "Before"}), 201)
    renamed = await ok(await client.patch(f"/map-projects/{pid}/snapshots/{snap['id']}", json={"name": "After"}))
    assert renamed["name"] == "After" and renamed["auto"] is False


async def test_restore_takes_an_automatic_snapshot_first(client, ok, world):
    project, h, _ = await _painted(client, ok, world)
    pid = project["id"]
    snap = await ok(await client.post(f"/map-projects/{pid}/snapshots", json={"name": "Painted"}), 201)
    cleared = await client.patch(
        f"/map-projects/{pid}", json={"document": _doc(marker="later")}, headers={"If-Match": str(project["revision"])}
    )
    assert cleared.status_code == 200
    restored = await ok(await client.post(f"/map-projects/{pid}/snapshots/{snap['id']}/restore"))
    assert restored["document"]["raster"]["tiles"][0]["hash"] == h
    snaps = await ok(await client.get(f"/map-projects/{pid}/snapshots"))
    before = [s for s in snaps if s["auto"]]
    assert len(before) == 1 and "Painted" in before[0]["name"]
    # Restoring the automatic one brings the replaced state back - the restore is reversible.
    back = await ok(await client.post(f"/map-projects/{pid}/snapshots/{before[0]['id']}/restore"))
    assert back["document"].get("marker") == "later"


# ---------------------------------------------------------------- duplicate / templates


async def test_duplicate_copies_document_and_tiles(client, ok, world, campaign):
    project, h, data = await _painted(client, ok, world, campaign_id=campaign["id"])
    copy = await ok(await client.post(f"/map-projects/{project['id']}/duplicate", json={}), 201)
    assert copy["id"] != project["id"] and copy["name"] == "Sword Coast (copy)"
    assert copy["campaign_id"] == campaign["id"] and copy["revision"] == 1
    assert copy["document"] == project["document"] and copy["tile_hashes"] == [h]
    with open(_tile_file(copy["id"], h), "rb") as fh:
        assert fh.read() == data
    # Independent: deleting the source keeps the copy's tile.
    assert (await client.delete(f"/map-projects/{project['id']}")).status_code == 204
    with open(_tile_file(copy["id"], h), "rb") as fh:
        assert fh.read() == data


async def test_template_round_trip(client, ok, world):
    project, h, data = await _painted(client, ok, world, name="Isles")
    template = await ok(
        await client.post(f"/map-projects/{project['id']}/template", json={"name": "Archipelago", "description": "d"}), 201
    )
    assert template["mode"] == "atlas" and template["width"] == 2048 and template["source_project_id"] == project["id"]
    listed = await ok(await client.get("/map-templates", params={"mode": "atlas"}))
    assert template["id"] in [t["id"] for t in listed]
    assert template["id"] not in [t["id"] for t in await ok(await client.get("/map-templates", params={"mode": "battlemap"}))]

    # The source can go; the template keeps its own tile files.
    assert (await client.delete(f"/map-projects/{project['id']}")).status_code == 204
    other_world = await ok(await client.post("/worlds", json={"name": f"W {uuid.uuid4().hex[:6]}"}), 201)
    made = await ok(
        await client.post(
            f"/map-templates/{template['id']}/instantiate", json={"world_id": other_world["id"], "name": "New isles"}
        ),
        201,
    )
    assert made["world_id"] == other_world["id"] and made["tile_hashes"] == [h] and made["name"] == "New isles"
    with open(_tile_file(made["id"], h), "rb") as fh:
        assert fh.read() == data

    renamed = await ok(await client.patch(f"/map-templates/{template['id']}", json={"name": "Isles 2"}))
    assert renamed["name"] == "Isles 2"
    assert (await client.delete(f"/map-templates/{template['id']}")).status_code == 204
    assert not os.path.exists(os.path.join(settings.assets_dir, "_editor_tiles", "_templates", template["id"]))
    # The instance is unaffected.
    assert os.path.isfile(_tile_file(made["id"], h))


async def test_template_drops_parent_link(client, ok, world):
    parent = await _project(client, ok, world, name="Parent")
    child = await _project(
        client, ok, world, name="Child", parent_project_id=parent["id"], document=_doc(parent={"projectId": parent["id"]})
    )
    template = await ok(await client.post(f"/map-projects/{child['id']}/template", json={"name": "T"}), 201)
    made = await ok(
        await client.post(f"/map-templates/{template['id']}/instantiate", json={"world_id": world["id"], "name": "C"}), 201
    )
    assert "parent" not in made["document"] and made["parent_project_id"] is None


# ---------------------------------------------------------------- themes


async def test_theme_crud(client, ok):
    body = {"name": "Dusk", "data": {"format": "worldwatcher-theme", "version": 1, "look": {"waterColour": "#123456"}}}
    created = await ok(await client.post("/editor-themes", json=body), 201)
    assert created["data"]["look"]["waterColour"] == "#123456"
    body["name"] = "Dusk 2"
    updated = await ok(await client.put(f"/editor-themes/{created['id']}", json=body))
    assert updated["name"] == "Dusk 2"
    assert created["id"] in [t["id"] for t in await ok(await client.get("/editor-themes"))]
    bad = await client.post("/editor-themes", json={"name": "x", "data": {"format": "other", "version": 1}})
    assert bad.status_code == 422
    assert (await client.delete(f"/editor-themes/{created['id']}")).status_code == 204


# ---------------------------------------------------------------- deletes (ED7a 16, ED2a)


async def test_world_with_campaign_creatures_deletes_and_sweeps_tiles(client, ok):
    world = await ok(await client.post("/worlds", json={"name": f"Doomed {uuid.uuid4().hex[:6]}"}), 201)
    campaign = await ok(await client.post("/campaigns", json={"world_id": world["id"], "name": "C"}), 201)
    _sql(
        "INSERT INTO creatures (category, name, slug, campaign_id) VALUES ('monster', 'Homebrew Ogre', %s, %s)",
        (f"ogre-{uuid.uuid4().hex[:6]}", campaign["id"]),
    )
    project, h, _ = await _painted(client, ok, world, campaign_id=campaign["id"])
    assert os.path.isfile(_tile_file(project["id"], h))

    deleted = await client.delete(f"/worlds/{world['id']}")
    assert deleted.status_code == 204, deleted.text
    assert _sql("SELECT count(*) FROM creatures WHERE campaign_id = %s", (campaign["id"],)) == [(0,)]
    assert not os.path.exists(os.path.join(settings.assets_dir, "_editor_tiles", project["id"]))


async def test_campaign_with_creatures_deletes(client, ok, world):
    campaign = await ok(await client.post("/campaigns", json={"world_id": world["id"], "name": "C2"}), 201)
    _sql(
        "INSERT INTO creatures (category, name, slug, campaign_id) VALUES ('npc', 'Barkeep', %s, %s)",
        (f"barkeep-{uuid.uuid4().hex[:6]}", campaign["id"]),
    )
    assert (await client.delete(f"/campaigns/{campaign['id']}")).status_code == 204
