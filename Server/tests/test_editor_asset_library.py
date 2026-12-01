"""Plan/11 UI5 (ED4a 9): your uploads in the asset browser's Mine tab - rename / anchor / category,
a delete that is safe for maps already using the stamp (soft delete), and a .zip pack upload that
unpacks server-side with the folder upload's category guess."""
import io
import uuid
import zipfile

import pytest
from PIL import Image

from app.api.routers import editor_assets as router_mod
from tests.test_editor_assets import _editor_row, _png, atlas_dir  # noqa: F401 - fixture re-export


def _zip(entries: dict[str, bytes], *, compression=zipfile.ZIP_STORED) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=compression) as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return buf.getvalue()


def _webp() -> bytes:
    buf = io.BytesIO()
    im = Image.new("RGBA", (6, 6), (10, 200, 30, 255))
    im.putpixel((0, 0), (uuid.uuid4().bytes[0], 1, 2, 255))
    im.save(buf, format="WEBP", lossless=True)
    return buf.getvalue()


async def _upload(client, ok, name="thing.png", **params):
    return await ok(await client.post("/editor-assets/upload", files={"file": (name, _png(), "image/png")}, params=params), 201)


async def _pack(client, body: bytes, filename="My Pack.zip", **params):
    return await client.post("/editor-assets/upload-pack", files={"file": (filename, body, "application/zip")}, params=params)


async def _delete_pack_rows(client, rows):
    for r in rows:
        await client.delete(f"/editor-assets/{r['id']}")


# ------------------------------------------------------------------------------ edits

async def test_rename_anchor_and_category_move_set_and_tag(client, ok, atlas_dir):
    row = await _upload(client, ok, category="props", pack="Dungeon", tags="wood")
    assert row["set_name"] == "props" and set(row["tags"]) >= {"props", "custom", "dungeon", "wood"}
    out = await ok(await client.patch(f"/editor-assets/{row['id']}", json={"name": "  Oak crate  ", "anchor_x": 0.25, "anchor_y": 0.75, "category": "Containers"}))
    assert out["name"] == "Oak crate"
    assert (out["anchor_x"], out["anchor_y"]) == (0.25, 0.75)
    assert out["category"] == "containers" and out["set_name"] == "containers"
    assert "props" not in out["tags"] and set(out["tags"]) >= {"containers", "custom", "dungeon", "wood"}
    # a row still in the default 'custom' category keeps the 'custom' tag when it moves
    plain = await _upload(client, ok)
    moved = await ok(await client.patch(f"/editor-assets/{plain['id']}", json={"category": "rocks"}))
    assert set(moved["tags"]) >= {"custom", "rocks"}
    # the catalogue's own rows can't be renamed (favourites still can)
    wd = _editor_row("wonderdraft", "keep me")
    assert (await client.patch(f"/editor-assets/{wd}", json={"name": "x"})).status_code == 400
    assert (await client.patch(f"/editor-assets/{wd}", json={"category": "x"})).status_code == 400
    assert (await ok(await client.patch(f"/editor-assets/{wd}", json={"is_favorite": True})))["is_favorite"] is True
    for r in (row, plain):
        await client.delete(f"/editor-assets/{r['id']}")


async def test_facets_follow_a_rename_and_a_delete(client, ok, atlas_dir):
    m = f"lib{uuid.uuid4().hex[:6]}"
    row = await _upload(client, ok, category="props", tags=m)
    first = await ok(await client.get("/editor-assets/facets", params={"tag": m}))
    assert {c["value"] for c in first["categories"]} == {"props"}
    await ok(await client.patch(f"/editor-assets/{row['id']}", json={"category": "rocks"}))
    after = await ok(await client.get("/editor-assets/facets", params={"tag": m}))
    assert {c["value"] for c in after["categories"]} == {"rocks"}
    await ok(await client.delete(f"/editor-assets/{row['id']}"))
    assert (await ok(await client.get("/editor-assets/facets", params={"tag": m})))["total"] == 0


# ------------------------------------------------------------------------------ delete

async def test_delete_is_soft_while_a_map_uses_it(client, ok, atlas_dir, world):
    m = f"soft{uuid.uuid4().hex[:6]}"
    row = await _upload(client, ok, tags=m)
    doc = {"objects": {"stamps": [{"id": "o1", "asset": row["id"], "x": 1, "y": 2}]}}
    project = await ok(await client.post("/map-projects", json={
        "world_id": world["id"], "mode": "atlas", "name": "Uses it", "width": 1024, "height": 1024, "document": doc}), 201)

    soft = await ok(await client.delete(f"/editor-assets/{row['id']}"))
    assert soft == {"id": row["id"], "mode": "soft", "used_by": 1}
    # still resolvable for the map that placed it, with its own kind
    [kept] = await ok(await client.post("/editor-assets/batch", json={"ids": [row["id"]]}))
    assert kept["deleted"] is True and kept["kind"] == "stamp"
    assert (await client.get(f"/assets/{row['asset_id']}/file")).status_code == 200
    # ... but never listed or counted
    for params in ({"tag": m}, {"tag": m, "kind": "stamp"}, {"q": row["name"], "source": "custom"}):
        listed = await ok(await client.get("/editor-assets", params=params))
        assert row["id"] not in {r["id"] for r in listed["items"]}
    assert (await ok(await client.get("/editor-assets/facets", params={"tag": m})))["total"] == 0
    # a second delete while still used stays soft
    assert (await ok(await client.delete(f"/editor-assets/{row['id']}")))["mode"] == "soft"
    # re-uploading the same bytes makes a fresh, live row
    # (the fixture's bytes are random per call, so re-upload the stored file itself)
    content = (await client.get(f"/assets/{row['asset_id']}/file")).content
    fresh = await ok(await client.post("/editor-assets/upload", files={"file": ("again.png", content, "image/png")}), 201)
    assert fresh["id"] != row["id"] and fresh["deleted"] is False

    # once nothing uses it, delete goes all the way (the image stays: the fresh row uses it)
    await ok(await client.delete(f"/map-projects/{project['id']}"), 204)
    hard = await ok(await client.delete(f"/editor-assets/{row['id']}"))
    assert hard["mode"] == "hard"
    assert (await ok(await client.post("/editor-assets/batch", json={"ids": [row["id"]]}))) == []
    assert (await client.get(f"/assets/{row['asset_id']}/file")).status_code == 200
    assert (await ok(await client.delete(f"/editor-assets/{fresh['id']}")))["mode"] == "hard"
    assert (await client.get(f"/assets/{row['asset_id']}")).status_code == 404


# ------------------------------------------------------------------------------ zip packs

async def test_zip_pack_upload_guesses_categories(client, ok, atlas_dir):
    body = _zip({
        "Furniture/oak_table.png": _png(),
        "Lights/candle_lit.webp": _webp(),
        "barrel.png": _png(),
        "Furniture/": b"",
        "readme.txt": b"hello",
        ".DS_Store": b"x",
        "__MACOSX/._barrel.png": b"x",
        "Lights/._ghost.png": b"x",
        "broken.png": b"\x89PNG\r\n\x1a\nbroken",
    })
    res = await ok(await _pack(client, body, filename="Dungeon Kit.zip", tags="e2e"), 201)
    try:
        assert res["pack"] == "Dungeon Kit"
        by_name = {r["name"]: r for r in res["items"]}
        assert set(by_name) == {"oak_table", "candle_lit", "barrel"}
        assert by_name["oak_table"]["category"] == "furniture"
        assert by_name["candle_lit"]["category"] == "lighting"
        assert by_name["barrel"]["category"] == "containers"
        assert all(r["pack"] == "Dungeon Kit" and r["source"] == "custom" and "e2e" in r["tags"] for r in res["items"])
        assert res["skipped"] == ["Dungeon Kit/readme.txt"]
        assert [f["path"] for f in res["failed"]] == ["Dungeon Kit/broken.png"]
        listed = await ok(await client.get("/editor-assets", params={"pack": "Dungeon Kit", "source": "custom", "kind": "stamp"}))
        assert listed["total"] == 3
    finally:
        await _delete_pack_rows(client, res["items"])


async def test_zip_of_one_folder_uses_that_folder_and_pack_override_wins(client, ok, atlas_dir):
    res = await ok(await _pack(client, _zip({"Forest Kit/Trees/oak.png": _png(), "Forest Kit/rock.png": _png()}), filename="download (3).zip"), 201)
    try:
        assert res["pack"] == "Forest Kit"
        assert {r["name"]: r["category"] for r in res["items"]} == {"oak": "nature", "rock": "rocks"}
    finally:
        await _delete_pack_rows(client, res["items"])
    res = await ok(await _pack(client, _zip({"Forest Kit/oak.png": _png()}), pack="My trees"), 201)
    try:
        assert res["pack"] == "My trees" and res["items"][0]["pack"] == "My trees"
    finally:
        await _delete_pack_rows(client, res["items"])


@pytest.mark.parametrize("bad", ["../evil.png", "a/../../evil.png", "/abs.png", "C:/win.png", "..\\evil.png"])
async def test_zip_path_traversal_is_refused(client, atlas_dir, bad):
    r = await _pack(client, _zip({"ok.png": _png(), bad: _png()}))
    assert r.status_code == 400 and "Unsafe path" in r.text


async def test_zip_caps(client, atlas_dir, monkeypatch):
    assert (await _pack(client, b"not a zip at all")).status_code == 400
    monkeypatch.setattr(router_mod, "PACK_MAX_ENTRIES", 3)
    r = await _pack(client, _zip({f"{i}.png": _png() for i in range(4)}))
    assert r.status_code == 400 and "at most 3" in r.text
    monkeypatch.setattr(router_mod, "PACK_MAX_ENTRIES", 2000)
    # 4 MB of zeros deflates ~1000x: a bomb, refused before anything is read
    bomb = _zip({"big.png": b"\0" * (4 * 1024 * 1024)}, compression=zipfile.ZIP_DEFLATED)
    r = await _pack(client, bomb)
    assert r.status_code == 400 and "zip bomb" in r.text
    monkeypatch.setattr(router_mod, "PACK_MAX_TOTAL_BYTES", 10)
    r = await _pack(client, _zip({"a.png": _png()}))
    assert r.status_code == 413
