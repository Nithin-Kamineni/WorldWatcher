"""Map editor Phase 9 "output": export options (format, no-pyramid file exports, attribution
line, the 16K guard + estimate), print tiles (plan maths + the multi-page PDF), the gzipped stamp
catalogue, custom brush tips, and the small-first theme textures."""
import gzip
import io
import os
import re

import cv2
import numpy as np
import pytest

from app.core.config import settings
from app.services import export_jobs, print_tiles
from tests.test_export_jobs import _project, _put_chunks, _wait


def _solid(w, h, colour=(40, 120, 200, 255)):
    img = np.empty((h, w, 4), dtype=np.uint8)
    img[...] = colour
    return img


# ---------------------------------------------------------------- print tiles: the maths


def test_column_labels():
    assert [print_tiles.column_label(i) for i in (0, 1, 25, 26, 27, 51, 52)] == ["A", "B", "Z", "AA", "AB", "AZ", "BA"]
    assert print_tiles.page_label(1, 2) == "B3"


def test_battlemap_scale_plan_a4():
    # 30 x 20 squares at 140 px per square, 1 inch per square: 30 x 20 inches.
    p = print_tiles.plan(30 * 140, 20 * 140, "a4", 10, 6, "scale", px_per_inch=140)
    # A4 printable 198 x 285 mm. Landscape (285 wide): ceil((762-285)/275)+1 = 3 cols,
    # ceil((508-198)/188)+1 = 3 rows = 9; portrait: 4 x 2 = 8 - fewer pages wins.
    assert (p["orientation"], p["cols"], p["rows"], p["pages"]) == ("portrait", 4, 2, 8)
    assert p["tiles"][0]["label"] == "A1" and p["tiles"][-1]["label"] == "D2"
    ppm = 140 / 25.4
    t = p["tiles"][1]
    assert t["x"] == pytest.approx((198 - 10) * ppm, abs=0.01) and t["y"] == 0
    # The last column is cut at the image edge.
    assert p["tiles"][3]["x"] + p["tiles"][3]["w"] == pytest.approx(30 * 140, abs=0.01)


def test_fit_plan_prefers_bigger_print_and_fits():
    p = print_tiles.plan(8192, 4096, "a4", 10, 6, "fit", pages_x=2, pages_y=2)
    assert p["cols"] <= 2 and p["rows"] <= 2
    # A wide map: landscape pages print it bigger.
    assert p["orientation"] == "landscape"
    printed_w = 8192 / p["px_per_mm"]
    assert printed_w == pytest.approx(2 * 285 - 10, abs=0.01)


def test_zero_overlap_and_single_page():
    p = print_tiles.plan(100, 100, "letter", 0, 6, "fit", pages_x=1, pages_y=1)
    assert p["pages"] == 1 and p["tiles"][0]["w"] == 100
    with pytest.raises(print_tiles.PrintError):
        print_tiles.plan(10000, 10000, "a4", 10, 6, "scale", px_per_inch=10)  # 1000 x 1000 inches


def test_pdf_has_overview_plus_one_page_per_tile(tmp_path):
    img = cv2.cvtColor(_solid(600, 400)[..., :3].copy(), cv2.COLOR_RGB2BGR)
    p = print_tiles.plan(600, 400, "a4", 10, 6, "scale", px_per_inch=100)
    dest = tmp_path / "out.pdf"
    pages = print_tiles.build_pdf(img, p, str(dest), title="Test")
    data = dest.read_bytes()
    assert pages == p["pages"] + 1
    assert data.startswith(b"%PDF-1.4") and data.rstrip().endswith(b"%%EOF")
    assert len(re.findall(rb"/Type /Page\b", data)) == pages
    assert re.search(rb"/Count (\d+)", data).group(1) == str(pages).encode()


# ---------------------------------------------------------------- export options


async def test_file_export_jpeg_with_attribution_and_no_pyramid(client, ok, world):
    project = await _project(client, ok, world, 600, 400)
    w, h = 600, 400
    body = {"project_id": project["id"], "width": w, "height": h, "chunk_size": 256, "variant": "file",
            "format": "jpeg", "quality": 90, "attribution": "Icons: game-icons.net (CC BY 3.0)"}
    job_id = (await ok(await client.post("/jobs/export", json=body), 201))["job_id"]
    await _put_chunks(client, job_id, _solid(w, h), 256)
    await ok(await client.post(f"/jobs/{job_id}/finish"), 202)
    job = await _wait(client, job_id)
    assert job["status"] == "done", job
    assert job["result"]["pyramid_levels"] == 0
    asset = await ok(await client.get(f"/assets/{job['result']['asset_id']}"))
    assert asset["mime_type"] == "image/jpeg"
    raw = (await client.get(f"/assets/{job['result']['asset_id']}/file")).content
    out = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    assert out.shape[:2] == (h, w)
    # The credit band darkens the bottom-right corner; the top-left is untouched.
    assert out[5, 5].tolist() == pytest.approx([200, 120, 40], abs=6)
    assert out[h - 3, w - 3].sum() < out[5, 5].sum()
    # A file export never becomes the project's render.
    again = await ok(await client.get(f"/map-projects/{project['id']}"))
    assert again.get("rendered_asset_id") in (None, "")


async def test_file_export_with_pyramid_when_asked(client, ok, world):
    project = await _project(client, ok, world, 600, 400)
    body = {"project_id": project["id"], "width": 600, "height": 400, "chunk_size": 256, "variant": "file", "pyramid": True}
    job_id = (await ok(await client.post("/jobs/export", json=body), 201))["job_id"]
    await _put_chunks(client, job_id, _solid(600, 400), 256)
    await ok(await client.post(f"/jobs/{job_id}/finish"), 202)
    job = await _wait(client, job_id)
    assert job["status"] == "done" and job["result"]["pyramid_levels"] >= 1


async def test_16k_guard(client, ok, world, monkeypatch):
    project = await _project(client, ok, world)
    big = {"project_id": project["id"], "width": 16384, "height": 8192, "chunk_size": 2048}
    # Over 8K needs the switch.
    r = await client.post("/jobs/export", json=big)
    assert r.status_code == 400 and "16K" in r.json()["detail"]
    # WebP cannot go to 16384.
    r = await client.post("/jobs/export", json={**big, "experimental": True, "format": "webp"})
    assert r.status_code == 400 and "WebP" in r.json()["detail"]
    # Free disk below 3 GB: refused with the estimate.
    monkeypatch.setattr(export_jobs, "_free_bytes", lambda: 2 * 1024**3)
    r = await client.post("/jobs/export", json={**big, "experimental": True})
    assert r.status_code == 507
    assert r.json()["estimate"]["ok"] is False and "3 GB" in r.json()["detail"]
    est = await ok(await client.get("/jobs/export/estimate", params={"width": 16384, "height": 16384}))
    assert est["ok"] is False and est["needed_bytes"] > 16384 * 16384 * 4 and est["seconds"] > 60
    # Plenty of disk, but another export running: one job at a time.
    monkeypatch.setattr(export_jobs, "_free_bytes", lambda: 500 * 1024**3)
    small = (await ok(await client.post("/jobs/export", json={"project_id": project["id"], "width": 300, "height": 300, "chunk_size": 256}), 201))["job_id"]
    r = await client.post("/jobs/export", json={**big, "experimental": True})
    assert r.status_code == 409
    await client.delete(f"/jobs/{small}")
    est = await ok(await client.get("/jobs/export/estimate", params={"width": 16384, "height": 16384}))
    assert est["ok"] is True


async def test_print_endpoint_builds_one_pdf(client, ok, world):
    project = await _project(client, ok, world, 600, 400)
    body = {"project_id": project["id"], "width": 600, "height": 400, "chunk_size": 256, "variant": "file"}
    job_id = (await ok(await client.post("/jobs/export", json=body), 201))["job_id"]
    await _put_chunks(client, job_id, _solid(600, 400), 256)
    await ok(await client.post(f"/jobs/{job_id}/finish"), 202)
    job = await _wait(client, job_id)
    res = await ok(await client.post("/jobs/print", json={
        "asset_id": job["result"]["asset_id"], "paper": "a4", "mode": "scale", "px_per_inch": 100, "overlap_mm": 10, "title": "Cellar",
    }), 201)
    assert res["pages"] == res["tiles"] + 1 and res["plan"]["labels"][0] == "A1"
    pdf = (await client.get(res["url"])).content
    assert pdf.startswith(b"%PDF") and len(re.findall(rb"/Type /Page\b", pdf)) == res["pages"]
    bad = await client.post("/jobs/print", json={"asset_id": job["result"]["asset_id"], "mode": "scale"})
    assert bad.status_code == 400


# ---------------------------------------------------------------- catalogue, brushes, textures


async def test_catalogue_is_gzipped(client, ok):
    raw = await client.get("/editor-assets", params={"limit": 5000}, headers={"Accept-Encoding": "gzip"})
    assert raw.status_code == 200
    body = raw.json()  # httpx inflates transparently
    assert "items" in body
    if len(raw.content) >= 32 * 1024:
        assert raw.headers.get("content-encoding") == "gzip"


def _png(w=32, h=32):
    img = np.zeros((h, w, 4), np.uint8)
    cv2.circle(img, (w // 2, h // 2), w // 3, (255, 255, 255, 255), -1)
    img[0, 0] = (1, 2, 3, 4)  # unique bytes per run
    img[0, 1] = (np.random.randint(0, 255), 7, 7, 7)
    return cv2.imencode(".png", img)[1].tobytes()


async def test_brush_tip_upload_and_patch(client, ok):
    r = await client.post("/editor-assets/upload", params={"kind": "brush", "spacing": 0.5, "scatter": 0.2, "rotation_jitter": 1},
                          files={"file": ("tip.png", _png(), "image/png")})
    assert r.status_code == 201, r.text
    tip = r.json()
    assert tip["kind"] == "brush" and tip["brush"] == {"spacing": 0.5, "scatter": 0.2, "rotationJitter": 1}
    listed = await ok(await client.get("/editor-assets", params={"kind": "brush", "source": "custom"}))
    assert tip["id"] in {a["id"] for a in listed["items"]}
    stamp = (await client.post("/editor-assets/upload", files={"file": ("s.png", _png(), "image/png")})).json()
    made = await ok(await client.patch(f"/editor-assets/{stamp['id']}", json={"brush": {"spacing": 0.3}}))
    assert made["kind"] == "brush" and made["brush"]["spacing"] == 0.3
    for a in (tip, stamp):
        await client.delete(f"/editor-assets/{a['id']}")


async def test_small_theme_texture(client, monkeypatch, tmp_path):
    from app.api.routers import editor_textures

    folder = tmp_path / "editor" / "wonderdraft" / "png" / "textures" / "water"
    folder.mkdir(parents=True)
    cv2.imwrite(str(folder / "Test.png"), np.full((256, 128, 4), 90, np.uint8))
    monkeypatch.setattr(type(settings), "assets_dir", property(lambda self: str(tmp_path)))
    r = await client.get("/editor-textures/water/Test", params={"small": 1})
    assert r.status_code == 200 and r.headers["x-full-size"] == "128x256"
    img = cv2.imdecode(np.frombuffer(r.content, np.uint8), cv2.IMREAD_UNCHANGED)
    assert img.shape[:2] == (256 // editor_textures.SMALL_DIVISOR, 128 // editor_textures.SMALL_DIVISOR)
    full = await client.get("/editor-textures/water/Test")
    assert full.status_code == 200 and "x-full-size" not in full.headers
