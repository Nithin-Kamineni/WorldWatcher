"""Universal VTT (.dd2vtt) export + import (Phase 7, routers/vtt.py + services/vtt.py) and the
custom-upload `pack` (your PNG packs)."""
import base64
import io
import json
import os
import uuid
from pathlib import Path

import psycopg2
from PIL import Image

from app.core.config import settings
from app.services import vtt as vtt_service


def _png(w: int, h: int, colour=(120, 90, 60, 255)) -> bytes:
    im = Image.new("RGBA", (w, h), colour)
    im.putpixel((0, 0), (uuid.uuid4().bytes[0], 1, 2, 255))  # distinct sha256 per call
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def _sql(query, params=()):
    conn = psycopg2.connect(host=settings.ww_db_host, port=settings.ww_db_port, user=settings.ww_db_user,
                            password=settings.ww_db_password, dbname=settings.ww_db_name)
    try:
        cur = conn.cursor()
        cur.execute(query, params)
        rows = cur.fetchall() if cur.description else None
        conn.commit()
        return rows
    finally:
        conn.close()


def _render_asset(png: bytes, purpose="file") -> str:
    """An export-job render on disk + its assets row (what /jobs/export variant 'file' leaves)."""
    sha = uuid.uuid4().hex
    rel = f"uploads/map_export/{sha}.png"
    full = Path(settings.assets_dir) / rel
    full.parent.mkdir(parents=True, exist_ok=True)
    full.write_bytes(png)
    raw = {"project_id": str(uuid.uuid4()), **({"purpose": purpose} if purpose else {})}
    return str(_sql(
        "INSERT INTO assets (filename, storage_path, asset_type, mime_type, sha256, source, raw_data)"
        " VALUES ('m.png', %s, 'map_export', 'image/png', %s, 'map_export', %s::jsonb) RETURNING id",
        (rel, sha, json.dumps(raw)),
    )[0][0])


DOC = {
    "format": 0.3,
    "resolution": {"map_origin": {"x": 0, "y": 0}, "map_size": {"x": 2, "y": 1}, "pixels_per_grid": 100},
    "line_of_sight": [[{"x": 0, "y": 0}, {"x": 2, "y": 0}]],
    "objects_line_of_sight": [],
    "portals": [{"position": {"x": 1, "y": 0.5}, "bounds": [{"x": 1, "y": 0}, {"x": 1, "y": 1}], "rotation": 1.5708,
                 "closed": True, "freestanding": False}],
    "environment": {"baked_lighting": False, "ambient_light": "ffffffff"},
    "lights": [{"position": {"x": 0.5, "y": 0.5}, "range": 8, "intensity": 1, "color": "ffffb35c", "shadows": True}],
}


async def test_export_resizes_the_render_and_serves_the_file(client, ok):
    asset_id = _render_asset(_png(280, 140))
    res = await ok(await client.post("/vtt/export", json={"asset_id": asset_id, "width": 200, "height": 100,
                                                          "document": {**DOC, "image": "ignored"}}), 201)
    assert res["width"] == 200 and res["bytes"] > 0 and res["url"] == f"/vtt/files/{res['file_id']}"
    got = await client.get(res["url"], params={"name": "The Crypt"})
    assert got.status_code == 200
    assert "The%20Crypt.dd2vtt" in got.headers["content-disposition"]
    data = json.loads(got.content)
    assert {k: v for k, v in data.items() if k != "image"} == DOC
    with Image.open(io.BytesIO(base64.b64decode(data["image"]))) as im:
        assert im.format == "PNG" and im.size == (200, 100)
        assert im.mode == "RGB"  # opaque: alpha dropped
    # The intermediate render is gone (row and file).
    assert _sql("SELECT count(*) FROM assets WHERE id = %s", (asset_id,))[0][0] == 0


async def test_export_keeps_a_render_that_is_not_an_intermediate(client, ok):
    asset_id = _render_asset(_png(100, 100), purpose=None)
    await ok(await client.post("/vtt/export", json={"asset_id": asset_id, "width": 50, "height": 50, "document": DOC}), 201)
    assert _sql("SELECT count(*) FROM assets WHERE id = %s", (asset_id,))[0][0] == 1
    assert (await client.post("/vtt/export", json={"asset_id": str(uuid.uuid4()), "width": 5, "height": 5, "document": DOC})).status_code == 404
    assert (await client.get("/vtt/files/not-an-id")).status_code == 404
    assert (await client.get(f"/vtt/files/{uuid.uuid4().hex}")).status_code == 404


def test_streamed_base64_matches_one_shot(tmp_path):
    blob = os.urandom(7 * 1024 * 1024 + 5)
    file_id, size = vtt_service.write_dd2vtt({"format": 0.3, "image": "x"}, blob)
    path = vtt_service.file_path(file_id)
    assert path and os.path.getsize(path) == size
    with open(path, "rb") as fh:
        data = json.loads(fh.read())
    assert data["format"] == 0.3 and base64.b64decode(data["image"]) == blob
    os.remove(path)


async def test_import_files_the_picture_and_answers_the_rest(client, ok):
    png = _png(300, 200)
    file_bytes = json.dumps({**DOC, "image": base64.b64encode(png).decode()}).encode()
    res = await ok(await client.post("/vtt/import", files={"file": ("crypt.dd2vtt", file_bytes, "application/json")}), 201)
    assert (res["image_width"], res["image_height"], res["source_width"], res["source_height"]) == (300, 200, 300, 200)
    assert "image" not in res["document"] and res["document"]["portals"] == DOC["portals"]
    rows = await ok(await client.post("/editor-assets/batch", json={"ids": [res["editor_asset_id"]]}))
    assert rows[0]["kind"] == "map-image" and rows[0]["source"] == "custom" and rows[0]["name"] == "crypt"
    assert (rows[0]["anchor_x"], rows[0]["anchor_y"]) == (0.0, 0.0)
    # Not in the stamp browser's catalogue (kind=stamp).
    page = await ok(await client.get("/editor-assets", params={"kind": "stamp", "source": "custom", "limit": 5000}))
    assert res["editor_asset_id"] not in {r["id"] for r in page["items"]}
    # The same file again: the same row.
    again = await ok(await client.post("/vtt/import", files={"file": ("crypt.dd2vtt", file_bytes, "application/json")}), 201)
    assert again["editor_asset_id"] == res["editor_asset_id"]
    # A data: URL image is accepted too.
    data_url = json.dumps({**DOC, "image": "data:image/png;base64," + base64.b64encode(_png(10, 10)).decode()}).encode()
    await ok(await client.post("/vtt/import", files={"file": ("x.dd2vtt", data_url, "application/json")}), 201)


async def test_import_refuses_what_is_not_a_vtt_map(client):
    async def post(body: bytes):
        return (await client.post("/vtt/import", files={"file": ("x.dd2vtt", body, "application/json")})).status_code

    assert await post(b"not json") == 400
    assert await post(json.dumps({"format": 0.3}).encode()) == 400
    assert await post(json.dumps({**DOC}).encode()) == 400  # no image
    assert await post(json.dumps({**DOC, "image": base64.b64encode(b"GIF89a....").decode()}).encode()) == 400
    assert await post(b"") == 400


async def test_import_path_only_reads_vtt_files(client, ok, tmp_path):
    bad = tmp_path / "secrets.txt"
    bad.write_text("x")
    assert (await client.post("/vtt/import-path", json={"path": str(bad)})).status_code == 415
    assert (await client.post("/vtt/import-path", json={"path": str(tmp_path / "none.dd2vtt")})).status_code == 404
    good = tmp_path / "keep.dd2vtt"
    good.write_text(json.dumps({**DOC, "image": base64.b64encode(_png(20, 10)).decode()}))
    res = await ok(await client.post("/vtt/import-path", json={"path": str(good), "name": "Keep"}), 201)
    assert res["source_width"] == 20


def test_a_picture_over_8k_is_shrunk_to_fit():
    big = Image.new("RGB", (9000, 30), (10, 20, 30))
    buf = io.BytesIO()
    big.save(buf, format="PNG")
    stored, fmt, w, h, sw, sh = vtt_service.prepare_import_image(buf.getvalue(), "png")
    assert (fmt, w, h, sw, sh) == ("png", 8192, 27, 9000, 30)
    with Image.open(io.BytesIO(stored)) as im:
        assert im.size == (8192, 27)


async def test_custom_upload_takes_a_pack_name(client, ok):
    row = await ok(await client.post("/editor-assets/upload", params={"pack": "Dungeon props", "category": "furniture"},
                                     files={"file": ("table.png", _png(16, 16), "image/png")}), 201)
    assert row["pack"] == "Dungeon props" and row["category"] == "furniture" and row["source"] == "custom"
    assert "dungeon props" in row["tags"]
    plain = await ok(await client.post("/editor-assets/upload", files={"file": ("chair.png", _png(16, 16), "image/png")}), 201)
    assert plain["pack"] == "custom"
