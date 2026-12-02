"""Plan 12 S10 "At the table": the world calendar, the campaign table state, the world's
table-states listing and the travel planner's terrain grid (services/terrain_grid.py)."""
import base64
import uuid
import zlib

import numpy as np
import pytest

from app.services import terrain_grid, tile_store
from app.services.terrain_grid import TERRAIN_CLASSES, build_grid

W, H = 1024, 512  # raster 1:2 -> one 512x256 mask tile; cell_px 2 -> one mask px per cell
C = {name: i for i, name in enumerate(TERRAIN_CLASSES)}
BIOMES = ["grass", "dry-grass", "sand", "snow", "rock", "forest-floor", "swamp", "dirt", "mud"]


def _deflate(raw: bytes) -> bytes:
    c = zlib.compressobj(6, zlib.DEFLATED, -15)
    return c.compress(raw) + c.flush()


def _tile(fill) -> bytes:
    t = np.zeros((512, 512), dtype=np.uint8)
    fill(t)
    return _deflate(t.tobytes())


def _stores() -> dict:
    """Store id -> deflated tile (mask px; x = image x / 2)."""
    def land(t):
        t[:, 128:] = 255  # image x < 256 is sea

    def fresh(t):
        t[:, 100:160] = 255  # over the sea part (stays sea) and a lake at 128..160

    def grass(t):
        t[:200, 160:] = 200

    def forest(t):
        t[:200, 300:400] = 255

    def snow(t):
        t[:20, :] = 255

    def elev(t):
        t[:, 400:450] = 200  # 2353 m at the 3000 m default peak -> mountains
        t[:, 450:480] = 100  # 1176 m -> hills

    return {
        "land": _tile(land),
        "freshwater": _tile(fresh),
        "biomes_a": _tile(grass),
        "biomes_a~m5": _tile(forest),
        "biomes_a~m3": _tile(snow),
        "elevation": _tile(elev),
    }


def _doc(hashes: dict, **extra) -> dict:
    doc = {
        "schemaVersion": 1,
        "mode": "atlas",
        "canvas": {"width": W, "height": H, "units": {"name": "km", "perPixel": 2}},
        "groups": [
            {"id": "terrain", "layers": [
                {"id": "land", "kind": "land", "name": "Land"},
                {"id": "biomes_a", "kind": "texturePaint", "name": "Biomes", "params": {"materials": BIOMES, "worldgenBiomes": True}},
            ]},
            {"id": "water", "layers": [
                {"id": "freshwater", "kind": "freshwater", "name": "Freshwater"},
                {"id": "elevation", "kind": "elevation", "name": "Elevation"},
            ]},
            {"id": "paths", "layers": [
                {"id": "paths_roads", "kind": "paths", "name": "Roads", "params": {"worldgenPeople": "roads"}},
                {"id": "paths_lanes", "kind": "paths", "name": "Sea lanes", "params": {"worldgenPeople": "seaLanes"}},
                {"id": "paths_mine", "kind": "paths", "name": "Paths", "params": {}},
            ]},
            {"id": "overlay", "layers": [
                {"id": "pins_towns", "kind": "pins", "name": "Settlements", "params": {"worldgenPeople": "settlements"}},
                {"id": "pins_mine", "kind": "pins", "name": "Pins", "params": {}},
            ]},
        ],
        "paths": [
            {"id": "p1", "layer": "paths_roads", "points": [300, 100, 500, 120], "style": "solid", "colour": "#000000", "width": 2},
            {"id": "p2", "layer": "paths_mine", "points": [600, 200, 700, 210, 800, 250], "style": "road", "colour": "#000000", "width": 4},
            {"id": "p3", "layer": "paths_lanes", "points": [10, 10, 100, 100], "style": "road", "colour": "#000000", "width": 2},
            {"id": "p4", "layer": "paths_mine", "points": [10, 10, 100, 100], "style": "dashed", "colour": "#000000", "width": 2},
        ],
        "pins": [
            {"id": "pps1", "layer": "pins_towns", "x": 400, "y": 300, "tier": 2},
            {"id": "pps2", "layer": "pins_towns", "x": 700, "y": 100},
            {"id": "n1", "layer": "pins_mine", "x": 1, "y": 1},
        ],
        "raster": {"tileSize": 512, "scale": 0.5, "tiles": [{"layer": k, "key": 0, "hash": h} for k, h in sorted(hashes.items())]},
    }
    doc.update(extra)
    return doc


def _write(pid: uuid.UUID) -> dict:
    hashes = {}
    for store, data in _stores().items():
        h = tile_store.sha256_hex(data)
        tile_store.write_tile_file(tile_store.relative_tile_path(pid, h), data)
        hashes[store] = h
    return hashes


def _cls(g, image_x, image_y):
    return TERRAIN_CLASSES[int(g["classes"][image_y // g["cell_px"], image_x // g["cell_px"]])]


def test_grid_classes_from_tiles_on_disk():
    pid = uuid.uuid4()
    g = build_grid(pid, _doc(_write(pid)))
    assert (g["width"], g["height"], g["cell_px"]) == (512, 256, 2)
    assert g["classes"].shape == (256, 512) and g["classes"].dtype == np.uint8
    assert _cls(g, 100, 300) == "sea" and _cls(g, 220, 300) == "sea"  # freshwater over the sea stays sea
    assert _cls(g, 280, 300) == "fresh"
    assert _cls(g, 360, 300) == "plains"  # grass
    assert _cls(g, 700, 300) == "forest"  # forest-floor out-weighs grass; no latitude -> no jungle
    assert _cls(g, 360, 450) == "land"  # below the painted part (image y >= 400): no weight
    assert _cls(g, 840, 300) == "mountains" and _cls(g, 920, 300) == "hills"
    assert _cls(g, 840, 10) == "snow"  # snow is never turned into hills / mountains
    assert _cls(g, 100, 10) == "sea"
    assert g["elevation"][150, 420] == 200 and g["elevation"][150, 10] == 0  # 0 on sea
    assert g["peak_m"] == 3000
    assert g["km_per_px"] == 2
    assert g["lat_top"] is None and g["lat_bottom"] is None and g["world"] is None
    assert g["roads"] == [[300, 100, 500, 120], [600, 200, 700, 210, 800, 250]]
    assert g["towns"] == [{"x": 400, "y": 300, "tier": 2}, {"x": 700, "y": 100, "tier": 3}]


def test_no_land_layer_is_all_land_and_peak_from_worldgen():
    pid = uuid.uuid4()
    doc = _doc(_write(pid), worldgen={"elevationPeakM": 1000, "settings": {"temperature": 18, "rainfall": 0.4, "latNorth": 50, "latSouth": 30}})
    doc["groups"][0]["layers"] = [l for l in doc["groups"][0]["layers"] if l["kind"] != "land"]
    g = build_grid(pid, doc)
    assert _cls(g, 220, 300) == "fresh"  # no sea any more: the freshwater shows
    assert _cls(g, 10, 300) == "land"
    # 200 / 255 * 1000 m = 784 m: below the hill line now.
    assert _cls(g, 840, 300) == "plains" and g["peak_m"] == 1000
    assert g["world"] == {"temperature": 18, "rainfall": 0.4}
    assert (g["lat_top"], g["lat_bottom"]) == (50, 30)


def test_equirect_latitudes_jungle_and_scale():
    pid = uuid.uuid4()
    doc = _doc(_write(pid))
    doc["canvas"] = {"width": W, "height": H, "projection": "equirect"}
    g = build_grid(pid, doc)
    assert (g["lat_top"], g["lat_bottom"]) == (90, -90)
    assert g["km_per_px"] == pytest.approx(40030 / W)
    # Forest is painted on image y < 400 (mask rows < 200): near the equator (y 240, lat 5.6)
    # it is jungle, at y 100 (lat 54.8) forest.
    assert _cls(g, 700, 240) == "jungle" and _cls(g, 700, 100) == "forest"


def test_mi_units_and_globe_child_frame():
    pid = uuid.uuid4()
    doc = _doc(_write(pid))
    doc["canvas"]["units"] = {"name": "mi", "perPixel": 1}
    assert terrain_grid.km_per_px(doc) == pytest.approx(1.609344)
    doc["canvas"].pop("units")
    doc["parent"] = {"frame": {"kind": "globe", "lat0": 10, "lon0": 0, "kmPerPx": 1, "parentWidth": 4096, "parentHeight": 2048, "equatorKm": 36000, "childWidth": W, "childHeight": H}}
    g = build_grid(pid, doc)
    assert g["lat_top"] == pytest.approx(12.56) and g["lat_bottom"] == pytest.approx(7.44)
    assert g["km_per_px"] == 1
    assert _cls(g, 700, 300) == "jungle"


def test_terrain_body_is_base64_and_cached_per_revision():
    terrain_grid.clear_cache()
    pid = uuid.uuid4()
    doc = _doc(_write(pid))
    body = terrain_grid.terrain_grid(pid, doc, 3)
    classes = np.frombuffer(base64.b64decode(body["classes"]), dtype=np.uint8)
    assert classes.size == body["width"] * body["height"] == 512 * 256
    assert len(base64.b64decode(body["elevation"])) == classes.size
    assert body["project_id"] == str(pid)
    assert terrain_grid.terrain_grid(pid, {}, 3) is body  # same revision -> cached


# ---- API ----------------------------------------------------------------------------------

CAL = {"version": 1, "months": [{"name": "Hammer", "days": 30}], "weekdays": ["One"], "era": "DR", "epochYear": 1492, "midwinterDay": 0, "moons": []}


async def test_calendar_round_trip(client, ok, world):
    r = await ok(await client.get(f"/worlds/{world['id']}/calendar"))
    assert r == {"world_id": world["id"], "calendar": None}
    r = await ok(await client.put(f"/worlds/{world['id']}/calendar", json={"calendar": CAL}))
    assert r["calendar"] == CAL
    assert (await ok(await client.get(f"/worlds/{world['id']}/calendar")))["calendar"] == CAL
    r = await ok(await client.put(f"/worlds/{world['id']}/calendar", json={"calendar": None}))
    assert r["calendar"] is None
    assert (await ok(await client.get(f"/worlds/{world['id']}/calendar")))["calendar"] is None


async def test_calendar_errors(client, world):
    assert (await client.get(f"/worlds/{uuid.uuid4()}/calendar")).status_code == 404
    assert (await client.put(f"/worlds/{uuid.uuid4()}/calendar", json={"calendar": CAL})).status_code == 404
    assert (await client.put(f"/worlds/{world['id']}/calendar", json={"calendar": [1, 2]})).status_code == 422
    assert (await client.put(f"/worlds/{world['id']}/calendar", json={"calendar": "x"})).status_code == 422
    big = {**CAL, "era": "x" * (65 * 1024)}
    assert (await client.put(f"/worlds/{world['id']}/calendar", json={"calendar": big})).status_code == 413


async def test_table_state_round_trip_and_world_listing(client, ok, world, campaign):
    cid = campaign["id"]
    r = await ok(await client.get(f"/campaigns/{cid}/table-state"))
    assert r == {"campaign_id": cid, "world_id": world["id"], "state": None, "updated_at": None}
    state = {"version": 1, "minute": 1440 * 3 + 60, "party": None, "journey": None, "homeClimate": None, "weatherSeed": 7, "draftRoute": None}
    r = await ok(await client.put(f"/campaigns/{cid}/table-state", json={"state": state}))
    assert r["state"] == state and r["updated_at"] and r["world_id"] == world["id"]
    got = await ok(await client.get(f"/campaigns/{cid}/table-state"))
    assert got["state"] == state and got["updated_at"]

    other = await ok(await client.post("/campaigns", json={"world_id": world["id"], "name": "No State"}), 201)
    listing = await ok(await client.get(f"/worlds/{world['id']}/table-states"))
    assert listing == [{"campaign_id": cid, "campaign_name": campaign["name"], "state": state}]
    assert other["id"] not in {x["campaign_id"] for x in listing}

    await ok(await client.put(f"/campaigns/{cid}/table-state", json={"state": None}))
    assert (await ok(await client.get(f"/campaigns/{cid}/table-state")))["state"] is None
    assert await ok(await client.get(f"/worlds/{world['id']}/table-states")) == []


async def test_table_state_errors(client, world, campaign):
    assert (await client.get(f"/campaigns/{uuid.uuid4()}/table-state")).status_code == 404
    assert (await client.put(f"/campaigns/{uuid.uuid4()}/table-state", json={"state": {}})).status_code == 404
    assert (await client.get(f"/worlds/{uuid.uuid4()}/table-states")).status_code == 404
    assert (await client.put(f"/campaigns/{campaign['id']}/table-state", json={"state": 5})).status_code == 422
    big = {"version": 1, "trail": [1.5] * (200 * 1024)}
    assert (await client.put(f"/campaigns/{campaign['id']}/table-state", json={"state": big})).status_code == 413


async def test_terrain_endpoint(client, ok, world):
    terrain_grid.clear_cache()
    base = _doc({})
    p = await ok(await client.post("/map-projects", json={"world_id": world["id"], "mode": "atlas", "name": "Travel", "width": W, "height": H, "document": base}), 201)
    hashes = {}
    for store, data in _stores().items():
        h = tile_store.sha256_hex(data)
        r = await client.put(f"/map-projects/{p['id']}/tiles/{h}", content=data, headers={"Content-Type": "application/octet-stream"})
        assert r.status_code in (200, 201, 204), r.text
        hashes[store] = h
    r = await client.patch(f"/map-projects/{p['id']}", json={"document": _doc(hashes)}, headers={"If-Match": str(p["revision"])})
    assert r.status_code == 200, r.text
    body = await ok(await client.get(f"/atlas/projects/{p['id']}/terrain"))
    assert set(body) == {"project_id", "width", "height", "cell_px", "classes", "elevation", "peak_m", "roads", "towns", "km_per_px", "lat_top", "lat_bottom", "world"}
    assert (body["width"], body["height"], body["cell_px"]) == (512, 256, 2)
    classes = np.frombuffer(base64.b64decode(body["classes"]), dtype=np.uint8).reshape(256, 512)
    assert classes[150, 50] == C["sea"] and classes[150, 140] == C["fresh"] and classes[150, 350] == C["forest"]
    assert body["km_per_px"] == 2 and len(body["roads"]) == 2 and len(body["towns"]) == 2
    assert (await client.get(f"/atlas/projects/{uuid.uuid4()}/terrain")).status_code == 404

