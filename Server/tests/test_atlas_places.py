"""Plan 12 S9: the world-wide place search (`/atlas/worlds/{id}/places`) - every atlas map at every
level, the chain down to each hit, prefix ranking, and player reads that only ever search what the
player filter leaves (GM-only layers / pins / territory names, note links, the blackout, detail maps
under the blackout) - plus the living atlas's water mask (`/atlas/projects/{id}/water.png`)."""
import uuid
import zlib

import cv2
import numpy as np

from app.services import atlas_places, tile_store, water_mask
from tests.test_atlas import _project, _sql
from tests.test_unexplored import _doc, _tiles

W, H = 4096, 2048
EMPTY = {"schemaVersion": 1, "mode": "atlas", "raster": {"tileSize": 512, "scale": 0.5, "tiles": []}}


def _deflate(raw: bytes) -> bytes:
    c = zlib.compressobj(6, zlib.DEFLATED, -15)
    return c.compress(raw) + c.flush()


async def _with_tiles(client, ok, world, doc, tiles, name, **kw):
    """Create the project, upload `tiles` ({(layer, key): bytes}) and PATCH them into the doc."""
    p = await _project(client, ok, world, {**doc, "raster": {"tileSize": 512, "scale": 0.5, "tiles": []}}, name=name, width=W, height=H, **kw)
    refs = []
    for (layer, key), data in sorted(tiles.items()):
        h = tile_store.sha256_hex(data)
        r = await client.put(f"/map-projects/{p['id']}/tiles/{h}", content=data, headers={"Content-Type": "application/octet-stream"})
        assert r.status_code in (200, 201, 204), r.text
        refs.append({"layer": layer, "key": key, "hash": h})
    r = await client.patch(f"/map-projects/{p['id']}", json={"document": {**doc, "raster": {"tileSize": 512, "scale": 0.5, "tiles": refs}}}, headers={"If-Match": str(p["revision"])})
    assert r.status_code == 200, r.text
    return r.json()


def _labels_doc(labels, layer_name="Town names", **extra):
    return {
        **EMPTY,
        "canvas": {"width": W, "height": H},
        "groups": [{"id": "labels", "layers": [{"id": "labels_t", "kind": "labels", "name": layer_name}]}],
        "labels": [{"id": i, "layer": "labels_t", "text": t, "x": x, "y": y} for i, t, x, y in labels],
        **extra,
    }


async def test_search_finds_a_label_on_a_grandchild_with_its_chain_and_ranks_prefixes(client, ok, world):
    atlas_places.clear_cache()
    top = await _project(client, ok, world, _labels_doc([("l_moor", "High Moor", 100, 200), ("l_bone", "Thighbone Hill", 50, 60)]), name="Continent")
    region = await _project(client, ok, world, {**_labels_doc([]), "parent": {"projectId": top["id"], "rect": {"x": 10, "y": 10, "width": 500, "height": 300}}}, name="The March", parent_project_id=top["id"])
    city_doc = _labels_doc([("l_city", "Highcastle", 1234, 567)])
    city_doc["regions"] = [{"id": "r_k", "layer": "labels_t", "points": [0, 0, 100, 0, 100, 50, 0, 50], "name": "Highreach", "level": "kingdom"}]
    city = await _project(client, ok, world, city_doc, name="Highcastle Vale", parent_project_id=region["id"])
    # Another world's maps are never searched.
    other = await ok(await client.post("/worlds", json={"name": "Elsewhere P"}), 201)
    await _project(client, ok, other, _labels_doc([("l_x", "Highgate", 1, 1)]), name="Other")

    hits = await ok(await client.get(f"/atlas/worlds/{world['id']}/places", params={"q": "highcastle"}))
    lab = next(h for h in hits if h["kind"] == "label")
    assert lab == {
        "kind": "label", "id": "l_city", "name": "Highcastle", "subtitle": "Town", "project_id": city["id"],
        "x": 1234.0, "y": 567.0,
        "chain": [{"id": top["id"], "name": "Continent"}, {"id": region["id"], "name": "The March"}, {"id": city["id"], "name": "Highcastle Vale"}],
    }
    assert any(h["kind"] == "map" and h["id"] == city["id"] and h["subtitle"] == "Detail map" and h["x"] is None for h in hits)

    hits = await ok(await client.get(f"/atlas/worlds/{world['id']}/places", params={"q": "HIGH"}))
    names = [h["name"] for h in hits]
    # Prefix matches first (shallower first, then name), the substring match last; nothing from
    # the other world.
    assert names == ["High Moor", "Highcastle", "Highcastle Vale", "Highreach", "Thighbone Hill"]
    terr = next(h for h in hits if h["kind"] == "territory")
    assert terr["subtitle"] == "Kingdom" and (terr["x"], terr["y"]) == (50.0, 25.0)
    assert "Highgate" not in names

    assert await ok(await client.get(f"/atlas/worlds/{world['id']}/places", params={"q": "  "})) == []
    assert len(await ok(await client.get(f"/atlas/worlds/{world['id']}/places", params={"q": "high", "limit": 2}))) == 2
    assert (await client.get(f"/atlas/worlds/{world['id']}/places", params={"q": "high", "limit": 51})).status_code == 422

    # A save bumps the revision, so the cached index is not served stale.
    doc2 = _labels_doc([("l_moor", "Low Moor", 100, 200)])
    r = await client.patch(f"/map-projects/{top['id']}", json={"document": doc2}, headers={"If-Match": str(top["revision"])})
    assert r.status_code == 200, r.text
    names = [h["name"] for h in await ok(await client.get(f"/atlas/worlds/{world['id']}/places", params={"q": "moor"}))]
    assert names == ["Low Moor"]


async def test_player_search_never_finds_gm_content(client, ok, world, campaign):
    atlas_places.clear_cache()
    art = {k: str(uuid.uuid4()) for k in ("seen", "gm_layer", "gm_pin", "hidden", "child")}
    for k, name in (("seen", "Aurelhall"), ("gm_layer", "Aurel Vault"), ("gm_pin", "Aurel Crypt"), ("hidden", "Aurel Deep"), ("child", "Aurel Keep")):
        _sql("INSERT INTO articles (id, world_id, category, name, visibility) VALUES (%s, %s, 'location', %s, 'gm')", (art[k], world["id"], name))
    note = str(uuid.uuid4())
    _sql("INSERT INTO notes (id, campaign_id, name, body) VALUES (%s, %s, 'Aurel notes', 'x')", (note, campaign["id"]))

    doc = _doc({})  # image x >= 1024 unexplored (tiles below); regions r_hidden / r_part
    doc["groups"][2]["layers"] += [
        {"id": "pins_gm", "kind": "pins", "name": "Secret places", "gmOnly": True},
        {"id": "labels_x", "kind": "labels", "name": "Town names"},
    ]
    doc["labels"] = [
        {"id": "l_seen", "layer": "labels_x", "text": "Aurel Ford", "x": 300, "y": 300},
        {"id": "l_hidden", "layer": "labels_x", "text": "Aurel Hollow", "x": 3000, "y": 900},
    ]
    doc["regions"] = doc["regions"] + [
        {"id": "r_secret", "layer": "regions_a", "points": [100, 100, 400, 100, 400, 400, 100, 400], "name": "Aurel Court", "gmOnly": True, "colour": "#000", "borderWidth": 1, "borderStyle": "solid", "innerOpacity": 0.2},
    ]
    doc["regions"][0]["name"] = "Aurel Wastes"  # r_hidden: entirely under the blackout
    doc["pins"] = [
        {"id": "n_seen", "layer": "pins_a", "x": 300, "y": 300, "link": {"type": "article", "id": art["seen"]}},
        {"id": "n_gm_layer", "layer": "pins_gm", "x": 300, "y": 300, "link": {"type": "article", "id": art["gm_layer"]}},
        {"id": "n_gm_pin", "layer": "pins_a", "x": 300, "y": 300, "gmOnly": True, "link": {"type": "article", "id": art["gm_pin"]}},
        {"id": "n_hidden", "layer": "pins_a", "x": 2500, "y": 1000, "link": {"type": "article", "id": art["hidden"]}},
        {"id": "n_note", "layer": "pins_a", "x": 300, "y": 300, "link": {"type": "note", "id": note}},
    ]
    parent = await _with_tiles(client, ok, world, doc, {("unexplored", k): v for k, v in _tiles().items()}, "Aurelia")
    # A detail map entirely under the blackout, and one below it: both gone for players.
    hold = await _project(client, ok, world, {**_labels_doc([("l_in", "Aurel Inner", 5, 5)]), "parent": {"projectId": parent["id"], "rect": {"x": 2000, "y": 300, "width": 500, "height": 400}}}, name="Aurel Hold", parent_project_id=parent["id"])
    deeper_doc = {**_labels_doc([]), "pins": [{"id": "n_child", "layer": "pins_c", "x": 1, "y": 1, "link": {"type": "article", "id": art["child"]}}]}
    deeper_doc["groups"] = deeper_doc["groups"] + [{"id": "overlay", "layers": [{"id": "pins_c", "kind": "pins", "name": "Settlements"}]}]
    await _project(client, ok, world, deeper_doc, name="Aurel Cellars", parent_project_id=hold["id"])
    # One partly explored stays.
    await _project(client, ok, world, {**_labels_doc([]), "parent": {"projectId": parent["id"], "rect": {"x": 900, "y": 300, "width": 400, "height": 300}}}, name="Aurel Border", parent_project_id=parent["id"])

    gm = await ok(await client.get(f"/atlas/worlds/{world['id']}/places", params={"q": "aurel", "limit": 50}))
    assert {h["name"] for h in gm} == {
        "Aurelia", "Aurel Hold", "Aurel Cellars", "Aurel Border", "Aurel Ford", "Aurel Hollow", "Aurel Inner",
        "Aurel Wastes", "Aureland", "Aurel Court", "Aurelhall", "Aurel Vault", "Aurel Crypt", "Aurel Deep", "Aurel Keep", "Aurel notes",
    }
    pin = next(h for h in gm if h["id"] == "n_seen")
    assert pin["kind"] == "pin" and pin["subtitle"] == "Article · Pins" and (pin["x"], pin["y"]) == (300.0, 300.0)
    assert next(h for h in gm if h["id"] == "n_child")["subtitle"] == "Article · Settlements"
    assert next(h for h in gm if h["id"] == "n_note")["subtitle"] == "Note · Pins"

    pl = await ok(await client.get(f"/atlas/worlds/{world['id']}/places", params={"q": "aurel", "player": "true", "limit": 50}))
    assert {h["name"] for h in pl} == {"Aurelia", "Aurel Border", "Aurel Ford", "Aureland", "Aurelhall"}
    assert not any(h["id"] in ("r_secret", "r_hidden") for h in pl)
    # The GM index is still served as before (cached per player flag).
    assert len(await ok(await client.get(f"/atlas/worlds/{world['id']}/places", params={"q": "aurel", "limit": 50}))) == len(gm)


def _land_doc(with_land=True, land_gm=False):
    terrain = [{"id": "freshwater", "kind": "freshwater", "name": "Freshwater"}]
    if with_land:
        terrain.insert(0, {"id": "land", "kind": "land", "name": "Land", **({"gmOnly": True} if land_gm else {})})
    d = _doc({})
    d["groups"][0]["layers"] = terrain
    return d


async def test_water_mask_from_land_tiles_and_the_blackout(client, ok, world):
    water_mask.clear_cache()
    full = _deflate(np.full((512, 512), 255, dtype=np.uint8).tobytes())
    tiles = {("land", 0): full, ("freshwater", 1): full, **{("unexplored", k): v for k, v in _tiles().items()}}
    p = await _with_tiles(client, ok, world, _land_doc(), tiles, "Coasts")

    def png(resp):
        assert resp.status_code == 200 and resp.headers["content-type"] == "image/png"
        assert resp.headers["cache-control"] == "private, max-age=60"
        return cv2.imdecode(np.frombuffer(resp.content, dtype=np.uint8), cv2.IMREAD_UNCHANGED)

    gm = png(await client.get(f"/atlas/projects/{p['id']}/water.png"))
    assert gm.shape == (128, 256)  # 1:16 of 4096 x 2048
    # Land tile 0 = image px 0..1023 both ways (mask 1:2) = PNG px 0..63.
    assert gm[10, 10] == 0 and gm[63, 63] == 0
    assert gm[10, 64] == 255 and gm[64, 10] == 255 and gm[100, 200] == 255
    assert gm[10, 100] == 255  # freshwater is not sea

    pl = png(await client.get(f"/atlas/projects/{p['id']}/water.png", params={"player": "true"}))
    assert pl[10, 10] == 0 and pl[100, 10] == 255  # explored sea stays
    assert pl[100, 64] == 0 and pl[100, 200] == 0  # image x >= 1024 is under the blackout
    assert int(pl[:, 64:].max()) == 0

    v = await ok(await client.get(f"/atlas/projects/{p['id']}/view"))
    assert v["water_mask_url"] == f"/atlas/projects/{p['id']}/water.png?rev={p['revision']}"
    vp = await ok(await client.get(f"/atlas/projects/{p['id']}/view", params={"player": "true"}))
    assert vp["water_mask_url"] == f"/atlas/projects/{p['id']}/water.png?rev={p['revision']}&player=true"

    # No land layer (or one players don't get): no URL, and the PNG is 1x1 black.
    bare = await _project(client, ok, world, {**_land_doc(with_land=False), "raster": EMPTY["raster"]}, name="Sea only", width=W, height=H)
    assert (await ok(await client.get(f"/atlas/projects/{bare['id']}/view")))["water_mask_url"] is None
    one = png(await client.get(f"/atlas/projects/{bare['id']}/water.png"))
    assert one.shape == (1, 1) and one[0, 0] == 0
    gm_land = await _project(client, ok, world, {**_land_doc(land_gm=True), "raster": EMPTY["raster"]}, name="GM land", width=W, height=H)
    assert (await ok(await client.get(f"/atlas/projects/{gm_land['id']}/view")))["water_mask_url"] is not None
    assert (await ok(await client.get(f"/atlas/projects/{gm_land['id']}/view", params={"player": "true"})))["water_mask_url"] is None
    assert png(await client.get(f"/atlas/projects/{gm_land['id']}/water.png", params={"player": "true"})).shape == (1, 1)


def test_water_image_missing_land_tile_reads_as_land():
    """A tile the document names but the disk lacks must never invent open sea (no shimmer)."""
    d = _land_doc()
    d["raster"] = {"tileSize": 512, "scale": 0.5, "tiles": [{"layer": "land", "key": 0, "hash": "f" * 64}]}
    img = water_mask.water_image(uuid.uuid4(), d)
    assert img is not None and img[10, 10] == 0 and img[10, 100] == 255


def test_label_subtitle_and_centroid():
    assert atlas_places.label_subtitle("Town names") == "Town"
    assert atlas_places.label_subtitle("Realm labels") == "Realm"
    assert atlas_places.label_subtitle("Labels") == "Label"
    assert atlas_places.label_subtitle("Rivers") == "Rivers"
    assert atlas_places.polygon_centroid([0, 0, 10, 0, 10, 10, 0, 10]) == (5.0, 5.0)
    assert atlas_places.polygon_centroid([1, 1, 3, 3]) == (2.0, 2.0)
    assert atlas_places.polygon_centroid([]) == (None, None)
