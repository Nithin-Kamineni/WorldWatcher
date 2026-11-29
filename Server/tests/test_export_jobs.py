"""Export jobs: streamed RGBA chunks -> memmap stitch -> PNG asset + WebP pyramid.

`test_export_8k_timing` is the Plan/04 §4.4 perf check (budget: <= 20 s for the whole
export). It is opt-in - `WW_PERF=1 .venv/Scripts/python.exe -m pytest -q -s tests/test_export_jobs.py -k 8k`
- because it pushes 256 MB through the harness.
"""
import asyncio
import os
import time

import cv2
import numpy as np
import pytest

from app.core.config import settings
from app.services import export_jobs


async def _project(client, ok, world, w=1024, h=1024):
    body = {"world_id": world["id"], "mode": "battlemap", "name": "Export Me", "width": w, "height": h, "document": {}}
    return await ok(await client.post("/map-projects", json=body), 201)


def _canvas(w, h):
    """RGBA where every pixel encodes its own position, so a chunk written one pixel off -
    or into the wrong cell - shows up as a mismatch at the seam."""
    ys, xs = np.mgrid[0:h, 0:w]
    img = np.empty((h, w, 4), dtype=np.uint8)
    img[..., 0] = xs % 256
    img[..., 1] = ys % 256
    img[..., 2] = (xs // 256 * 37 + ys // 256 * 101) % 256
    img[..., 3] = 255
    img[0:3, 0:3, 3] = 0  # a few transparent pixels: the PNG must keep its alpha channel
    img[-1, -1, 3] = 128  # and one half-transparent one in the far corner
    return img


async def _put_chunks(client, job_id, img, cs, skip=()):
    h, w = img.shape[:2]
    for cy in range(-(-h // cs)):
        for cx in range(-(-w // cs)):
            if (cx, cy) in skip:
                continue
            chunk = np.ascontiguousarray(img[cy * cs : (cy + 1) * cs, cx * cs : (cx + 1) * cs])
            r = await client.put(f"/jobs/{job_id}/chunks/{cx}/{cy}", content=chunk.tobytes())
            assert r.status_code == 204, r.text


async def _wait(client, job_id, timeout=60):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        job = (await client.get(f"/jobs/{job_id}")).json()
        if job["status"] in ("done", "failed", "cancelled"):
            return job
        await asyncio.sleep(0.05)
    raise AssertionError(f"job {job_id} did not finish: {job}")


async def test_export_end_to_end(client, ok, world):
    project = await _project(client, ok, world)
    w, h, cs = 700, 500, 256
    img = _canvas(w, h)
    job_id = (await ok(await client.post("/jobs/export", json={"project_id": project["id"], "width": w, "height": h, "chunk_size": cs}), 201))["job_id"]
    work_dir = os.path.join(settings.assets_dir, "_jobs", job_id)
    assert os.path.isdir(work_dir)

    # Length is checked per chunk: interior 256x256, right edge 188 wide, bottom 244 tall.
    assert (await client.put(f"/jobs/{job_id}/chunks/0/0", content=b"\0" * 100)).status_code == 400
    assert (await client.put(f"/jobs/{job_id}/chunks/2/1", content=b"\0" * (256 * 256 * 4))).status_code == 400
    assert (await client.put(f"/jobs/{job_id}/chunks/3/0", content=b"\0" * 4)).status_code == 400  # off the grid

    await _put_chunks(client, job_id, img, cs, skip={(2, 1)})
    early = await client.post(f"/jobs/{job_id}/finish")
    assert early.status_code == 400 and early.json()["missing"] == [[2, 1]]
    status = await ok(await client.get(f"/jobs/{job_id}"))
    assert status["status"] == "receiving" and 0 < status["progress"] < 1 and status["kind"] == "export"

    chunk = np.ascontiguousarray(img[256:500, 512:700])
    assert (await client.put(f"/jobs/{job_id}/chunks/2/1", content=chunk.tobytes())).status_code == 204
    accepted = await ok(await client.post(f"/jobs/{job_id}/finish"), 202)
    assert accepted["status"] in ("encoding", "pyramid", "done")

    job = await _wait(client, job_id)
    assert job["status"] == "done", job
    result = job["result"]
    assert (result["width"], result["height"], result["pyramid_levels"]) == (700, 500, 2)
    assert not os.path.exists(work_dir)  # memmap file cleaned up
    assert (await client.put(f"/jobs/{job_id}/chunks/0/0", content=b"\0" * (256 * 256 * 4))).status_code == 409

    asset = await ok(await client.get(f"/assets/{result['asset_id']}"))
    assert asset["asset_type"] == "map_export" and (asset["width"], asset["height"]) == (700, 500)
    assert asset["storage_path"].startswith("uploads/map_export/") and asset["storage_path"].endswith(".png")
    png = (await client.get(f"/assets/{result['asset_id']}/file")).content
    decoded = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_UNCHANGED)
    assert decoded.shape == (500, 700, 4)
    assert np.array_equal(cv2.cvtColor(decoded, cv2.COLOR_BGRA2RGBA), img)  # every seam exact

    after = await ok(await client.get(f"/map-projects/{project['id']}"))
    assert after["rendered_asset_id"] == result["asset_id"]
    assert after["revision"] == project["revision"]  # the render is not the document

    meta = await ok(await client.get(f"/assets/{result['asset_id']}/pyramid"))
    assert meta == {"levels": 2, "tile_size": 512, "width": 700, "height": 500}
    tile = await client.get(f"/assets/{result['asset_id']}/pyramid/0/1_0")
    assert tile.status_code == 200 and tile.headers["content-type"] == "image/webp"
    assert "immutable" in tile.headers["cache-control"]
    t = cv2.imdecode(np.frombuffer(tile.content, np.uint8), cv2.IMREAD_UNCHANGED)
    assert t.shape[:2] == (500, 188)  # right edge tile is narrower
    top = cv2.imdecode(np.frombuffer((await client.get(f"/assets/{result['asset_id']}/pyramid/1/0_0")).content, np.uint8), cv2.IMREAD_UNCHANGED)
    assert top.shape[:2] == (250, 350)
    assert (await client.get(f"/assets/{result['asset_id']}/pyramid/2/0_0")).status_code == 404
    assert (await client.get(f"/assets/{result['asset_id']}/pyramid/0/9_9")).status_code == 404
    assert (await client.get(f"/assets/{project['id']}/pyramid")).status_code == 404


async def test_opaque_export_is_stored_without_alpha(client, ok, world):
    project = await _project(client, ok, world)
    img = _canvas(300, 260)
    img[..., 3] = 255
    job_id = (await ok(await client.post("/jobs/export", json={"project_id": project["id"], "width": 300, "height": 260, "chunk_size": 256}), 201))["job_id"]
    await _put_chunks(client, job_id, img, 256)
    await ok(await client.post(f"/jobs/{job_id}/finish"), 202)
    job = await _wait(client, job_id)
    assert job["status"] == "done" and job["result"]["pyramid_levels"] == 1
    png = (await client.get(f"/assets/{job['result']['asset_id']}/file")).content
    decoded = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_UNCHANGED)
    assert decoded.shape == (260, 300, 3)
    assert np.array_equal(cv2.cvtColor(decoded, cv2.COLOR_BGR2RGB), img[..., :3])


async def test_job_validation_and_cancel(client, ok, world):
    project = await _project(client, ok, world)
    bad = {"project_id": project["id"], "width": 700, "height": 500, "chunk_size": 100}
    assert (await client.post("/jobs/export", json=bad)).status_code == 422
    assert (await client.post("/jobs/export", json={**bad, "chunk_size": 8192})).status_code == 422
    assert (await client.post("/jobs/export", json={**bad, "chunk_size": 256, "project_id": "00000000-0000-0000-0000-000000000000"})).status_code == 404
    assert (await client.get("/jobs/nope")).status_code == 404

    job_id = (await ok(await client.post("/jobs/export", json={**bad, "chunk_size": 256}), 201))["job_id"]
    await _put_chunks(client, job_id, _canvas(700, 500)[:256, :256], 256)
    work_dir = os.path.join(settings.assets_dir, "_jobs", job_id)
    assert os.path.isdir(work_dir)
    await ok(await client.delete(f"/jobs/{job_id}"), 204)
    assert not os.path.exists(work_dir)
    assert (await client.get(f"/jobs/{job_id}")).status_code == 404
    assert (await client.put(f"/jobs/{job_id}/chunks/0/0", content=b"")).status_code == 404


async def test_cancel_during_encode_leaves_no_files(client, ok, world, monkeypatch):
    project = await _project(client, ok, world)
    img = _canvas(600, 600)
    job_id = (await ok(await client.post("/jobs/export", json={"project_id": project["id"], "width": 600, "height": 600, "chunk_size": 256}), 201))["job_id"]
    await _put_chunks(client, job_id, img, 256)
    job = export_jobs.get_job(job_id)
    real = export_jobs._encode_png

    def slow(j):
        time.sleep(0.3)
        return real(j)

    monkeypatch.setattr(export_jobs, "_encode_png", slow)
    await ok(await client.post(f"/jobs/{job_id}/finish"), 202)
    await ok(await client.delete(f"/jobs/{job_id}"), 204)
    await job.task
    assert job.status == "cancelled" and job.result is None
    assert not os.path.exists(os.path.join(settings.assets_dir, "_jobs", job_id))


@pytest.mark.skipif(not os.environ.get("WW_PERF"), reason="perf check; set WW_PERF=1")
async def test_export_8k_timing(client, ok, world):
    w = h = 8192
    cs = 2048
    project = await _project(client, ok, world, 8192, 8192)
    # Something with real texture, so PNG/WebP do honest work (not a flat colour).
    rng = np.random.default_rng(1)
    base = cv2.resize(rng.integers(0, 256, (256, 256, 3), dtype=np.uint8), (w, h), interpolation=cv2.INTER_CUBIC)
    noise = rng.integers(0, 12, (h, w, 3), dtype=np.uint8)
    img = np.empty((h, w, 4), np.uint8)
    img[..., :3] = cv2.add(base, noise)
    img[..., 3] = 255

    t0 = time.perf_counter()
    job_id = (await ok(await client.post("/jobs/export", json={"project_id": project["id"], "width": w, "height": h, "chunk_size": cs}), 201))["job_id"]
    t_create = time.perf_counter() - t0
    t0 = time.perf_counter()
    await _put_chunks(client, job_id, img, cs)
    t_upload = time.perf_counter() - t0
    t0 = time.perf_counter()
    await ok(await client.post(f"/jobs/{job_id}/finish"), 202)
    job_obj = export_jobs.get_job(job_id)
    job = await _wait(client, job_id, timeout=120)
    t_finish = time.perf_counter() - t0
    assert job["status"] == "done", job
    asset = await ok(await client.get(f"/assets/{job['result']['asset_id']}"))
    print(
        f"\n8K export: create {t_create:.2f}s, 16 chunk PUTs {t_upload:.2f}s (in-process ASGI), "
        f"finish->done {t_finish:.2f}s; stages {({k: round(v, 2) for k, v in job_obj.timings.items()})}; "
        f"PNG {asset['file_size'] / 1e6:.1f} MB, levels {job['result']['pyramid_levels']}, cpus {os.cpu_count()}"
    )


async def test_compressed_chunks_are_inflated_and_bounded(client, ok, world):
    """zlib-compressed chunks (Content-Encoding: deflate - the editor now sends raw, but the
    contract still accepts them) inflate to the same PNG as raw ones; the stitched PNG
    must be identical to one built from raw chunks, and a body that inflates past the chunk
    size is refused before it is inflated in full."""
    import zlib

    project = await _project(client, ok, world)
    w, h, cs = 300, 200, 256
    img = _canvas(w, h)
    job_id = (await ok(await client.post("/jobs/export", json={"project_id": project["id"], "width": w, "height": h, "chunk_size": cs}), 201))["job_id"]
    hdr = {"content-encoding": "deflate", "content-type": "application/octet-stream"}
    too_big = zlib.compress(b"\0" * (256 * 200 * 4 + 1))
    assert (await client.put(f"/jobs/{job_id}/chunks/0/0", content=too_big, headers=hdr)).status_code == 400
    assert (await client.put(f"/jobs/{job_id}/chunks/0/0", content=b"not zlib", headers=hdr)).status_code == 400
    for cx, x0 in ((0, 0), (1, 256)):
        part = np.ascontiguousarray(img[0:200, x0 : min(w, x0 + cs)])
        r = await client.put(f"/jobs/{job_id}/chunks/{cx}/0", content=zlib.compress(part.tobytes(), 1), headers=hdr)
        assert r.status_code == 204, r.text
    await ok(await client.post(f"/jobs/{job_id}/finish"), 202)
    job = await _wait(client, job_id)
    assert job["status"] == "done", job
    png = (await client.get(f"/assets/{job['result']['asset_id']}/file")).content
    decoded = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_UNCHANGED)
    rgba = cv2.cvtColor(decoded, cv2.COLOR_BGRA2RGBA) if decoded.shape[2] == 4 else None
    assert rgba is not None and np.array_equal(rgba, img)


async def test_request_pyramid_builds_once_then_serves_meta(client, ok, world):
    """POST /assets/{id}/pyramid on an image without one starts a build (202) and the play map
    gets meta once it lands; asking again then answers 200 with the meta."""
    import asyncio as _asyncio
    import cv2 as _cv2

    img = np.zeros((600, 900, 3), np.uint8)
    img[:, :450] = (40, 120, 200)
    ok_png, buf = _cv2.imencode(".png", img)
    up = await client.post("/assets/upload", params={"asset_type": "map"}, files={"file": ("floor.png", buf.tobytes(), "image/png")})
    asset = await ok(up, 201)
    first = await client.post(f"/assets/{asset['id']}/pyramid")
    assert first.status_code == 202
    for _ in range(100):
        meta = await client.get(f"/assets/{asset['id']}/pyramid")
        if meta.status_code == 200:
            break
        await _asyncio.sleep(0.05)
    assert meta.status_code == 200 and meta.json()["width"] == 900
    again = await client.post(f"/assets/{asset['id']}/pyramid")
    assert again.status_code == 200 and again.json()["levels"] == meta.json()["levels"]
    assert (await client.post("/assets/00000000-0000-0000-0000-000000000000/pyramid")).status_code == 404
