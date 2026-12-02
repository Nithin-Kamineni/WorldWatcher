"""F21 atlas book: the book order (`/atlas/worlds/{id}/book-plan`), the player drop of blacked-out
detail maps, the pure maths (grid refs, index order, page layout) and `POST /jobs/atlas-book` end
to end - a real PDF with a cover, contents, map + view pages, an index and bookmarks."""
import base64
import re
import uuid

import cv2
import numpy as np
import pytest

from app.services import atlas_book, atlas_places
from tests.test_atlas import _project, _sql
from tests.test_atlas_places import _labels_doc, _with_tiles
from tests.test_unexplored import _doc, _tiles


def _png(w, h, rgba=False, seed=None):
    rng = np.random.default_rng(seed if seed is not None else uuid.uuid4().int % (2 ** 32))
    img = rng.integers(0, 255, size=(h, w, 4 if rgba else 3), dtype=np.uint8)
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


async def _publish(client, ok, project, player=False, w=400, h=200):
    """Upload a fake render and point the project's GM (or player) column at it."""
    asset = await ok(await client.post("/assets/upload", params={"asset_type": "map"},
                                       files={"file": ("render.png", _png(w, h), "image/png")}), 201)
    col = "player_asset_id" if player else "rendered_asset_id"
    _sql(f"UPDATE map_projects SET {col} = %s WHERE id = %s", (asset["id"], project["id"]))
    return asset


# ---------------------------------------------------------------- pure parts


def test_order_maps_hero_first_then_dfs_by_name_and_cycles_cut():
    nodes = [
        {"id": "a", "name": "Zeta", "parent_id": None},
        {"id": "b", "name": "alpha", "parent_id": None},
        {"id": "c", "name": "Hero", "parent_id": None},
        {"id": "d", "name": "Second", "parent_id": "b"},
        {"id": "e", "name": "First", "parent_id": "b"},
        {"id": "f", "name": "Deep", "parent_id": "e"},
        {"id": "x", "name": "Loop1", "parent_id": "y"},
        {"id": "y", "name": "Loop2", "parent_id": "x"},
        {"id": "o", "name": "Orphan", "parent_id": "gone"},
    ]
    out = atlas_book.order_maps(nodes, hero_id="c")
    assert [n["id"] for n in out] == ["c", "b", "e", "f", "d", "o", "a"]
    assert [n["depth"] for n in out] == [0, 0, 1, 2, 1, 0, 0]
    assert [c["name"] for c in out[3]["chain"]] == ["alpha", "First", "Deep"]


def test_grid_dims_and_ref():
    assert atlas_book.grid_dims(4096, 2048) == (8, 4)
    assert atlas_book.grid_dims(1000, 3000) == (3, 8)
    assert atlas_book.grid_dims(100, 1) == (8, 1)
    assert atlas_book.grid_ref(0, 0, 8, 4) == "A1"
    assert atlas_book.grid_ref(0.3, 0.6, 8, 4) == "C3"
    assert atlas_book.grid_ref(1.0, 1.0, 8, 4) == "H4"  # the far edge belongs to the last cell
    assert atlas_book.grid_ref(0.999, 0.01, 30, 2) == "AD1"


def test_index_sort_ignores_case_and_a_leading_the():
    names = ["zephyr", "The Vale", "Umber", "the Abbey", "Westmarch", "vale end"]
    assert sorted(names, key=atlas_book.index_sort_key) == ["the Abbey", "Umber", "The Vale", "vale end", "Westmarch", "zephyr"]
    assert atlas_book.index_letter("The Vale") == "V"
    assert atlas_book.index_letter("42 Steps") == "#"


def test_layout_prints_the_map_biggest():
    wide = atlas_book.choose_layout(4096, 2048, None, "a4")
    tall = atlas_book.choose_layout(1000, 3000, None, "a4")
    assert wide["orientation"] == "landscape" and tall["orientation"] == "portrait"
    # With a legend the map still gets the biggest print; the legend fits on the page.
    lay = atlas_book.choose_layout(4096, 2048, (300, 900), "a4")
    assert lay["legend"] is not None
    _, _, lw, lh = lay["legend"]
    assert lw <= 600 and lh <= 1800  # never upscaled more than 2x
    x, y, w, h = lay["map"]
    pw, ph = lay["page"]
    assert x > 0 and y > 0 and x + w < pw and y + h < ph


def test_decode_png_refuses_junk():
    raw, w, h = atlas_book.decode_png(_b64(_png(20, 10)), "x")
    assert (w, h) == (20, 10) and raw.startswith(b"\x89PNG")
    for bad in ("not base64!!", _b64(b"GIF89a....."), _b64(b"\x89PNG\r\n\x1a\n" + b"garbage")):
        with pytest.raises(atlas_book.BookError):
            atlas_book.decode_png(bad, "x")


# ---------------------------------------------------------------- the plan endpoint


async def test_book_plan_order_and_renders(client, ok, world):
    top_b = await _project(client, ok, world, _labels_doc([]), name="Beta")
    top_a = await _project(client, ok, world, _labels_doc([]), name="Alpha")
    hero = await _project(client, ok, world, _labels_doc([]), name="Zed")
    kid2 = await _project(client, ok, world, _labels_doc([]), name="West", parent_project_id=top_a["id"])
    kid1 = await _project(client, ok, world, _labels_doc([]), name="East", parent_project_id=top_a["id"])
    grand = await _project(client, ok, world, _labels_doc([]), name="Town", parent_project_id=kid1["id"])
    await ok(await client.put(f"/atlas/worlds/{world['id']}/hero", json={"project_id": hero["id"]}))
    await _publish(client, ok, top_a)

    plan = await ok(await client.get(f"/atlas/worlds/{world['id']}/book-plan"))
    assert [p["name"] for p in plan] == ["Zed", "Alpha", "East", "Town", "West", "Beta"]
    assert [p["depth"] for p in plan] == [0, 0, 1, 2, 1, 0]
    town = plan[3]
    assert town["id"] == grand["id"] and town["parent_id"] == kid1["id"]
    assert [c["name"] for c in town["chain"]] == ["Alpha", "East", "Town"]
    assert (town["width"], town["height"]) == (4096, 2048)
    assert [p["has_render"] for p in plan] == [False, True, False, False, False, False]
    pl = await ok(await client.get(f"/atlas/worlds/{world['id']}/book-plan", params={"player": "true"}))
    assert not any(p["has_render"] for p in pl)
    assert {p["id"] for p in plan} == {top_a["id"], top_b["id"], hero["id"], kid1["id"], kid2["id"], grand["id"]}


async def test_player_plan_drops_a_blacked_out_detail_map_and_below(client, ok, world):
    atlas_places.clear_cache()
    parent = await _with_tiles(client, ok, world, _doc({}), {("unexplored", k): v for k, v in _tiles().items()}, "Realm")
    hold = await _project(client, ok, world, {**_labels_doc([]), "parent": {"projectId": parent["id"], "rect": {"x": 2000, "y": 300, "width": 500, "height": 400}}}, name="Hold", parent_project_id=parent["id"])
    await _project(client, ok, world, _labels_doc([]), name="Cellars", parent_project_id=hold["id"])
    await _project(client, ok, world, {**_labels_doc([]), "parent": {"projectId": parent["id"], "rect": {"x": 900, "y": 300, "width": 400, "height": 300}}}, name="Border", parent_project_id=parent["id"])

    gm = await ok(await client.get(f"/atlas/worlds/{world['id']}/book-plan"))
    assert [p["name"] for p in gm] == ["Realm", "Border", "Hold", "Cellars"]
    pl = await ok(await client.get(f"/atlas/worlds/{world['id']}/book-plan", params={"player": "true"}))
    assert [p["name"] for p in pl] == ["Realm", "Border"]


# ---------------------------------------------------------------- the book


async def test_book_end_to_end(client, ok, world, tmp_path):
    from app.core.config import settings

    top = await _project(client, ok, world, _labels_doc([("l1", "The Vale", 100, 100), ("l2", "Umber Ford", 3000, 1500), ("l3", "Off map", -50, 10)]), name="Continent")
    child = await _project(client, ok, world, {**_labels_doc([("l4", "Ashby", 4000, 2000)]), "parent": {"projectId": top["id"], "rect": {"x": 10, "y": 10, "width": 500, "height": 300}}},
                           name="Ashby March", parent_project_id=top["id"])
    await _publish(client, ok, top, w=800, h=400)
    await _publish(client, ok, child, w=400, h=200)

    body = {
        "world_id": world["id"], "title": "The Atlas of Testing", "subtitle": "Every road",
        "maps": [{"project_id": top["id"], "legend_png": _b64(_png(120, 300))}, {"project_id": child["id"]}],
        "views": [{"project_id": top["id"], "title": "Climate", "overlay_png": _b64(_png(64, 32, rgba=True)), "opacity": 0.5}],
    }
    res = await ok(await client.post("/jobs/atlas-book", json=body), 201)
    assert res["maps"] == 2 and res["url"] == f"/assets/{res['asset_id']}/file"
    assert res["index_entries"] == 3  # the off-map label is left out
    assert res["pages"] == 1 + 1 + 2 + 1 + 1  # cover, contents, maps, view, index

    r = await client.get(res["url"])
    assert r.status_code == 200
    data = r.content
    assert data.startswith(b"%PDF") and data.rstrip().endswith(b"%%EOF")
    assert len(re.findall(rb"/Type /Page\b", data)) == res["pages"]
    assert b"/Outlines" in data and b"/PageMode /UseOutlines" in data
    # Bookmarks: Contents, Continent (+ its view), Ashby March, Index.
    assert data.count(b"/Dest [") == 5
    rows = _sql("SELECT source, asset_type, mime_type, filename, storage_path, raw_data FROM assets WHERE id = %s", (res["asset_id"],))
    source, kind, mime, filename, path, raw = rows[0]
    assert (source, kind, mime, filename) == ("atlas_book", "other", "application/pdf", "The Atlas of Testing.pdf")
    assert path.startswith("uploads/map_book/") and raw["pages"] == res["pages"] and raw["player"] is False
    assert raw["maps"] == [top["id"], child["id"]] and raw["world_id"] == world["id"]

    # Player book: needs player renders.
    r = await client.post("/jobs/atlas-book", json={**body, "player": True})
    assert r.status_code == 400 and "player render" in r.json()["detail"]
    await _publish(client, ok, top, player=True)
    await _publish(client, ok, child, player=True)
    res = await ok(await client.post("/jobs/atlas-book", json={**body, "player": True, "index": False, "views": []}), 201)
    assert res["pages"] == 1 + 1 + 2 and res["index_entries"] == 0


async def test_book_refusals(client, ok, world):
    top = await _project(client, ok, world, _labels_doc([]), name="Mine")
    await _publish(client, ok, top)
    other = await ok(await client.post("/worlds", json={"name": f"Other {uuid.uuid4().hex[:6]}"}), 201)
    theirs = await _project(client, ok, other, _labels_doc([]), name="Theirs")
    await _publish(client, ok, theirs)
    base = {"world_id": world["id"], "title": "Book"}

    async def refused(body, needle):
        r = await client.post("/jobs/atlas-book", json={**base, **body})
        assert r.status_code == 400, r.text
        assert needle in r.json()["detail"]

    await refused({"maps": []}, "at least one map")
    await refused({"maps": [{"project_id": theirs["id"]}]}, "not an atlas map of this world")
    await refused({"maps": [{"project_id": top["id"], "legend_png": "%%%not-base64"}]}, "base64")
    await refused({"maps": [{"project_id": top["id"], "legend_png": _b64(b"hello world")}]}, "not a PNG")
    await refused({"maps": [{"project_id": top["id"]}], "views": [{"project_id": theirs["id"], "title": "X", "overlay_png": _b64(_png(4, 4))}]}, "not in the book")
    await refused({"maps": [{"project_id": top["id"]}] * 2}, "twice")
    unpublished = await _project(client, ok, world, _labels_doc([]), name="Draft")
    await refused({"maps": [{"project_id": unpublished["id"]}]}, "no render")
    assert (await client.post("/jobs/atlas-book", json={"world_id": str(uuid.uuid4()), "title": "x", "maps": [{"project_id": top["id"]}]})).status_code == 404
