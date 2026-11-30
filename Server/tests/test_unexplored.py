"""Plan/10 GLB2: the Unexplored mask from tiles on disk (services/unexplored_mask.py), the player
reads that drop what lies under it, the viewer's 1:16 PNG, and the publish guard (a map with
unexplored areas never gets a `both` render or stamp). The pure filter rules themselves are the
shared cases in test_atlas.py."""
import json
import uuid
import zlib

import cv2
import numpy as np

from app.services import tile_store, unexplored_mask
from app.services.unexplored_mask import load_mask, mask_png, sampler

W, H = 4096, 2048  # image px; the mask is 1:4 -> 1024 x 512 = two tiles


def _deflate(raw: bytes) -> bytes:
    c = zlib.compressobj(6, zlib.DEFLATED, -15)
    return c.compress(raw) + c.flush()


def _tiles() -> dict[int, bytes]:
    """Image x >= 1024 unexplored: tile 0 right half + all of tile 1 (mask px)."""
    t0 = np.zeros((512, 512), dtype=np.uint8)
    t0[:, 256:] = 255
    t1 = np.full((512, 512), 255, dtype=np.uint8)
    return {0: _deflate(t0.tobytes()), 1: _deflate(t1.tobytes())}


def _doc(tiles: dict[int, str], with_layer: bool = True) -> dict:
    overlay = [{"id": "pins_a", "kind": "pins", "name": "Pins"}]
    if with_layer:
        overlay.insert(0, {"id": "unexplored", "kind": "unexplored", "name": "Unexplored", "params": {"style": "parchment"}})
    return {
        "schemaVersion": 1,
        "mode": "atlas",
        "canvas": {"width": W, "height": H},
        "groups": [
            {"id": "terrain", "layers": [{"id": "land", "kind": "land", "name": "Land"}]},
            {"id": "regions", "layers": [{"id": "regions_a", "kind": "regions", "name": "Kingdoms"}]},
            {"id": "overlay", "layers": overlay},
        ],
        "objects": {}, "paths": [], "shapes": [], "labels": [{"id": "l1", "layer": "labels_x", "text": "Ost", "x": 3000, "y": 900}], "overlays": [],
        "regions": [
            {"id": "r_hidden", "layer": "regions_a", "points": [2000, 200, 3000, 200, 3000, 900, 2000, 900], "name": "Ost Wastes", "colour": "#b03a2e", "borderWidth": 4, "borderStyle": "solid", "innerOpacity": 0.2},
            {"id": "r_part", "layer": "regions_a", "points": [500, 200, 1600, 200, 1600, 900, 500, 900], "name": "Aureland", "colour": "#2e6ab0", "borderWidth": 4, "borderStyle": "solid", "innerOpacity": 0.2},
        ],
        "pins": [
            {"id": "n_seen", "layer": "pins_a", "x": 300, "y": 300},
            {"id": "n_hidden", "layer": "pins_a", "x": 2500, "y": 1000},
        ],
        "raster": {"tileSize": 512, "scale": 0.5, "tiles": [{"layer": "unexplored", "key": k, "hash": h} for k, h in sorted(tiles.items())]},
    }


def test_load_mask_sampler_and_png_from_tiles_on_disk():
    pid = uuid.uuid4()
    hashes = {}
    for k, data in _tiles().items():
        h = tile_store.sha256_hex(data)
        tile_store.write_tile_file(tile_store.relative_tile_path(pid, h), data)
        hashes[k] = h
    mask = load_mask(pid, _doc(hashes))
    assert mask is not None and mask.data.shape == (512, 1024) and mask.scale == 0.25
    s = sampler(mask)
    assert not s(500, 500) and not s(1020, 10)
    assert s(1030, 10) and s(4000, 2000)
    assert not s(-5, 10) and not s(5000, 10)  # off the canvas = explored
    png = cv2.imdecode(np.frombuffer(mask_png(mask), dtype=np.uint8), cv2.IMREAD_UNCHANGED)
    assert png.shape == (128, 256)  # 1:16
    assert png[10, 10] == 0 and png[10, 200] == 255 and png[100, 63] == 0 and png[100, 64] == 255
    # Cached per tile-hash set (same object back).
    assert load_mask(pid, _doc(hashes)) is mask
    assert load_mask(pid, _doc(hashes, with_layer=False)) is None
    assert unexplored_mask.has_hidden(_doc(hashes)) and not unexplored_mask.has_hidden(_doc({}))


def test_missing_tile_fails_closed():
    unexplored_mask.clear_cache()
    mask = load_mask(uuid.uuid4(), _doc({0: "f" * 64}))
    s = sampler(mask)
    assert s(10, 10) and s(1500, 10)  # the whole tile reads hidden
    assert not s(2500, 10)  # tile 1 isn't named: nothing there


async def _project_with_mask(client, ok, world):
    body = {"world_id": world["id"], "mode": "atlas", "name": "Terra Incognita", "width": W, "height": H, "document": {**_doc({}), "raster": {"tileSize": 512, "scale": 0.5, "tiles": []}}}
    p = await ok(await client.post("/map-projects", json=body), 201)
    hashes = {}
    for k, data in _tiles().items():
        h = tile_store.sha256_hex(data)
        r = await client.put(f"/map-projects/{p['id']}/tiles/{h}", content=data, headers={"Content-Type": "application/octet-stream"})
        assert r.status_code in (200, 201, 204), r.text
        hashes[k] = h
    r = await client.patch(f"/map-projects/{p['id']}", json={"document": _doc(hashes)}, headers={"If-Match": str(p["revision"])})
    assert r.status_code == 200, r.text
    return r.json()


async def test_player_reads_drop_what_is_under_the_blackout(client, ok, world):
    p = await _project_with_mask(client, ok, world)
    out = await ok(await client.get(f"/atlas/projects/{p['id']}/player"))
    d = out["document"]
    assert [n["id"] for n in d["pins"]] == ["n_seen"]
    assert [r["id"] for r in d["regions"]] == ["r_part"]
    assert d["labels"] == []
    assert "unexplored" in [l["id"] for g in d["groups"] for l in g["layers"]]
    dump = json.dumps(d)
    assert "Ost Wastes" not in dump and "n_hidden" not in dump

    view = await ok(await client.get(f"/atlas/projects/{p['id']}/view", params={"player": "true"}))
    assert [n["id"] for n in view["pins"]] == ["n_seen"]
    assert [r["id"] for r in view["regions"]] == ["r_part"]
    assert view["unexplored_mask_url"] == f"/atlas/projects/{p['id']}/unexplored.png?rev={p['revision']}"
    gm = await ok(await client.get(f"/atlas/projects/{p['id']}/view"))
    assert len(gm["pins"]) == 2 and len(gm["regions"]) == 2  # the GM still sees everything

    r = await client.get(f"/atlas/projects/{p['id']}/unexplored.png")
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    img = cv2.imdecode(np.frombuffer(r.content, dtype=np.uint8), cv2.IMREAD_UNCHANGED)
    assert img.shape == (128, 256) and img[0, 0] == 0 and img[0, 255] == 255


async def test_no_blackout_no_mask_url(client, ok, world):
    body = {"world_id": world["id"], "mode": "atlas", "name": "Known", "width": W, "height": H, "document": {**_doc({}), "raster": {"tileSize": 512, "scale": 0.5, "tiles": []}}}
    p = await ok(await client.post("/map-projects", json=body), 201)
    view = await ok(await client.get(f"/atlas/projects/{p['id']}/view", params={"player": "true"}))
    assert view["unexplored_mask_url"] is None
    assert len(view["pins"]) == 2  # an empty Unexplored layer hides nothing


async def test_publish_guard_refuses_both_with_unexplored_areas(client, ok, world):
    p = await _project_with_mask(client, ok, world)
    body = {"project_id": p["id"], "width": 256, "height": 128, "chunk_size": 256, "variant": "both", "revision": p["revision"], "render_key": "g", "player_render_key": "p"}
    r = await client.post("/jobs/export", json=body)
    assert r.status_code == 409 and "unexplored" in r.json()["detail"]
    r = await client.post(f"/map-projects/{p['id']}/publish/stamp", json={"variant": "both", "revision": p["revision"], "render_key": "g", "player_render_key": "p"})
    assert r.status_code == 409
    # GM and player renders separately are fine.
    r = await client.post("/jobs/export", json={**body, "variant": "gm", "player_render_key": None})
    assert r.status_code == 201, r.text
    await client.delete(f"/jobs/{r.json()['job_id']}")
