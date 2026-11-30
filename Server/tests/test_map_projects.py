"""Map editor projects: CRUD, If-Match concurrency, content-addressed tiles + GC, snapshots."""
import hashlib
import os
import struct
import uuid

import psycopg2

from app.core.config import settings


def _doc(*hashes, **extra):
    return {
        "schemaVersion": 1,
        "mode": "atlas",
        "raster": {"tileSize": 512, "tiles": [{"layer": "land", "x": i, "y": 0, "hash": h} for i, h in enumerate(hashes)]},
        **extra,
    }


def _tile(seed=None):
    data = (seed or uuid.uuid4().hex).encode() * 50
    return data, hashlib.sha256(data).hexdigest()


async def _project(client, ok, world, name="Sword Coast", **kw):
    body = {"world_id": world["id"], "mode": "atlas", "name": name, "width": 2048, "height": 1024, "document": _doc()}
    body.update(kw)
    return await ok(await client.post("/map-projects", json=body), 201)


async def _put(client, project_id, data, h):
    return await client.put(
        f"/map-projects/{project_id}/tiles/{h}", content=data, headers={"Content-Type": "application/octet-stream"}
    )


async def _patch(client, project_id, revision, body):
    headers = {} if revision is None else {"If-Match": str(revision)}
    return await client.patch(f"/map-projects/{project_id}", json=body, headers=headers)


def _sql(sql, params=()):
    conn = psycopg2.connect(
        host=settings.ww_db_host, port=settings.ww_db_port, user=settings.ww_db_user,
        password=settings.ww_db_password, dbname=settings.ww_db_name,
    )
    conn.autocommit = True
    try:
        cur = conn.cursor()
        cur.execute(sql, params)
        return cur.fetchall() if cur.description else None
    finally:
        conn.close()


def _age_tiles(project_id, hashes, seconds=3600):
    _sql(
        "UPDATE map_project_tiles SET created_at = now() - make_interval(secs => %s) "
        "WHERE project_id = %s AND hash = ANY(%s)",
        (seconds, project_id, list(hashes)),
    )


def _tile_file(project_id, h):
    return os.path.join(settings.assets_dir, "_editor_tiles", project_id, h)


# ---------------------------------------------------------------- projects


async def test_create_list_get(client, ok, world, campaign):
    created = await _project(client, ok, world, campaign_id=campaign["id"])
    assert created["revision"] == 1 and created["slug"] == "sword-coast"
    assert created["document"]["schemaVersion"] == 1 and created["tile_hashes"] == []
    assert created["mode"] == "atlas" and created["width"] == 2048

    other = await _project(client, ok, world, name="Undermountain", mode="battlemap")
    listed = await ok(await client.get("/map-projects", params={"world_id": world["id"]}))
    assert [p["id"] for p in listed["items"]] == [other["id"], created["id"]]  # newest updated first
    assert "document" not in listed["items"][0] and listed["meta"]["total"] == 2

    only_battle = await ok(await client.get("/map-projects", params={"world_id": world["id"], "mode": "battlemap"}))
    assert [p["id"] for p in only_battle["items"]] == [other["id"]]
    by_campaign = await ok(await client.get("/map-projects", params={"campaign_id": campaign["id"]}))
    assert [p["id"] for p in by_campaign["items"]] == [created["id"]]

    got = await ok(await client.get(f"/map-projects/{created['id']}"))
    assert got["id"] == created["id"] and got["document"] == created["document"]

    # A same-named project in the same world gets a suffixed slug.
    twin = await _project(client, ok, world)
    assert twin["slug"] == "sword-coast-2"


async def test_create_validation(client, ok, world):
    base = {"world_id": world["id"], "mode": "atlas", "name": "x", "width": 1024, "height": 1024, "document": {}}
    assert (await client.post("/map-projects", json={**base, "mode": "dungeon"})).status_code == 422
    assert (await client.post("/map-projects", json={**base, "width": 100})).status_code == 422
    assert (await client.post("/map-projects", json={**base, "height": 20000})).status_code == 422
    assert (await client.post("/map-projects", json={**base, "world_id": str(uuid.uuid4())})).status_code == 404


async def test_patch_needs_if_match_and_bumps_revision(client, ok, world):
    p = await _project(client, ok, world)
    pid = p["id"]
    assert (await _patch(client, pid, None, {"name": "Renamed"})).status_code == 428

    stale = await _patch(client, pid, 7, {"name": "Renamed"})
    assert stale.status_code == 409
    assert stale.json()["current_revision"] == 1 and "detail" in stale.json()

    saved = await ok(await _patch(client, pid, 1, {"name": "Renamed", "document": _doc(note="hello")}))
    assert saved["revision"] == 2 and saved["name"] == "Renamed" and saved["slug"] == "renamed"
    assert saved["document"]["note"] == "hello" and saved["updated_at"] >= p["updated_at"]

    # The old revision is now stale; quoted ETag form is accepted too.
    assert (await _patch(client, pid, 1, {"name": "Again"})).status_code == 409
    again = await client.patch(f"/map-projects/{pid}", json={"width": 4096}, headers={"If-Match": '"2"'})
    assert again.status_code == 200 and again.json()["revision"] == 3 and again.json()["width"] == 4096
    assert again.headers["etag"] == '"3"'


async def test_patch_refuses_unknown_tile_hashes(client, ok, world):
    pid = (await _project(client, ok, world))["id"]
    data, h = _tile()
    _, unknown = _tile()
    await ok(await _put(client, pid, data, h), 201)

    refused = await _patch(client, pid, 1, {"document": _doc(h, unknown)})
    assert refused.status_code == 422 and refused.json()["missing"] == [unknown]
    assert (await ok(await client.get(f"/map-projects/{pid}")))["revision"] == 1  # nothing saved

    saved = await ok(await _patch(client, pid, 1, {"document": _doc(h)}))
    assert saved["revision"] == 2 and saved["tile_hashes"] == [h]


async def test_delete_removes_tile_directory(client, ok, world):
    pid = (await _project(client, ok, world))["id"]
    data, h = _tile()
    await ok(await _put(client, pid, data, h), 201)
    assert os.path.isfile(_tile_file(pid, h))
    await ok(await client.delete(f"/map-projects/{pid}"), 204)
    assert not os.path.exists(os.path.join(settings.assets_dir, "_editor_tiles", pid))
    assert (await client.get(f"/map-projects/{pid}")).status_code == 404


# ---------------------------------------------------------------- tiles


async def test_tile_put_checks_hash_and_is_idempotent(client, ok, world):
    pid = (await _project(client, ok, world))["id"]
    data, h = _tile()
    assert (await _put(client, pid, data, "0" * 64)).status_code == 400  # wrong hash
    assert (await _put(client, pid, data, h.upper())).status_code == 400  # not lowercase
    assert (await _put(client, pid, data, "abc")).status_code == 400
    assert (await _put(client, pid, data, h)).status_code == 201
    assert (await _put(client, pid, data, h)).status_code == 200
    with open(_tile_file(pid, h), "rb") as fh:
        assert fh.read() == data
    assert (await _put(client, str(uuid.uuid4()), data, h)).status_code == 404


async def test_tile_put_size_limit(client, ok, world, monkeypatch):
    pid = (await _project(client, ok, world))["id"]
    monkeypatch.setattr(settings, "ww_editor_tile_max_mb", 1)
    big = b"x" * (1024 * 1024 + 1)
    assert (await _put(client, pid, big, hashlib.sha256(big).hexdigest())).status_code == 413


async def test_missing_and_batch_round_trip(client, ok, world):
    pid = (await _project(client, ok, world))["id"]
    tiles = [_tile() for _ in range(3)]
    for data, h in tiles[:2]:
        await ok(await _put(client, pid, data, h), 201)
    hashes = [h for _, h in tiles]

    missing = await ok(await client.post(f"/map-projects/{pid}/tiles/missing", json={"hashes": hashes + [hashes[2]]}))
    assert missing == {"missing": [hashes[2]]}

    unknown = await client.post(f"/map-projects/{pid}/tiles/batch", json={"hashes": hashes})
    assert unknown.status_code == 404 and unknown.json()["missing"] == [hashes[2]]

    resp = await client.post(f"/map-projects/{pid}/tiles/batch", json={"hashes": [hashes[1], hashes[0]]})
    assert resp.status_code == 200 and resp.headers["content-type"] == "application/octet-stream"
    buf = resp.content
    assert buf[:4] == b"WWT1"
    (count,) = struct.unpack_from("<I", buf, 4)
    pos, out = 8, {}
    for _ in range(count):
        (hl,) = struct.unpack_from("<H", buf, pos)
        pos += 2
        h = buf[pos : pos + hl].decode("ascii")
        pos += hl
        (bl,) = struct.unpack_from("<I", buf, pos)
        pos += 4
        out[h] = buf[pos : pos + bl]
        pos += bl
    assert pos == len(buf) and count == 2
    assert out == {hashes[0]: tiles[0][0], hashes[1]: tiles[1][0]}

    too_many = await client.post(f"/map-projects/{pid}/tiles/batch", json={"hashes": ["a" * 64] * 2049})
    assert too_many.status_code == 422


async def test_tile_gc_grace_and_snapshot_protection(client, ok, world, monkeypatch):
    pid = (await _project(client, ok, world))["id"]
    (d_old, old), (d_new, new), (d_snap, snap_h), (d_kept, kept) = [_tile() for _ in range(4)]
    for data, h in ((d_old, old), (d_new, new), (d_snap, snap_h), (d_kept, kept)):
        await ok(await _put(client, pid, data, h), 201)

    # Snapshot a document naming snap_h, then move the document on to name only `kept`.
    rev = (await ok(await _patch(client, pid, 1, {"document": _doc(snap_h)})))["revision"]
    snapshot = await ok(await client.post(f"/map-projects/{pid}/snapshots", json={"name": "before"}), 201)
    _age_tiles(pid, [old, snap_h, kept])  # `new` stays fresh: an upload in flight
    saved = await ok(await _patch(client, pid, rev, {"document": _doc(kept)}))

    # old: unreferenced and past the grace -> swept. new: unreferenced but fresh -> kept.
    # snap_h: only a snapshot references it -> kept. kept: in the document -> kept.
    assert saved["revision"] == rev + 1
    after = await ok(await client.get(f"/map-projects/{pid}"))
    assert sorted(after["tile_hashes"]) == sorted([new, snap_h, kept])
    assert not os.path.exists(_tile_file(pid, old)) and os.path.isfile(_tile_file(pid, new))

    # Deleting the snapshot releases snap_h (already past the grace).
    await ok(await client.delete(f"/map-projects/{pid}/snapshots/{snapshot['id']}"), 204)
    after = await ok(await client.get(f"/map-projects/{pid}"))
    assert sorted(after["tile_hashes"]) == sorted([new, kept])
    assert not os.path.exists(_tile_file(pid, snap_h))

    # The grace is configurable: at 0 s the fresh unreferenced tile goes on the next save.
    monkeypatch.setattr(settings, "ww_editor_tile_gc_grace_s", 0)
    await ok(await _patch(client, pid, after["revision"], {"document": _doc(kept)}))
    assert (await ok(await client.get(f"/map-projects/{pid}")))["tile_hashes"] == [kept]


async def test_gc_failure_never_fails_the_save(client, ok, world, monkeypatch):
    pid = (await _project(client, ok, world))["id"]
    # A grace that blows up inside gc_project_tiles (timedelta(seconds="nope")); it must
    # swallow the error and the save it ran after must still succeed.
    monkeypatch.setattr(settings, "ww_editor_tile_gc_grace_s", "nope")
    saved = await _patch(client, pid, 1, {"document": _doc()})
    assert saved.status_code == 200 and saved.json()["revision"] == 2
    assert (await ok(await client.get(f"/map-projects/{pid}")))["revision"] == 2


# ---------------------------------------------------------------- snapshots


async def test_snapshots_and_restore(client, ok, world):
    pid = (await _project(client, ok, world))["id"]
    rev = (await ok(await _patch(client, pid, 1, {"document": _doc(version="A")})))["revision"]
    snap = await ok(await client.post(f"/map-projects/{pid}/snapshots", json={"name": "Version A"}), 201)
    assert snap["name"] == "Version A" and set(snap) == {"id", "name", "auto", "created_at"}

    rev = (await ok(await _patch(client, pid, rev, {"document": _doc(version="B")})))["revision"]
    second = await ok(await client.post(f"/map-projects/{pid}/snapshots", json={"name": "Version B"}), 201)
    listed = await ok(await client.get(f"/map-projects/{pid}/snapshots"))
    assert [s["id"] for s in listed] == [second["id"], snap["id"]]

    restored = await ok(await client.post(f"/map-projects/{pid}/snapshots/{snap['id']}/restore"))
    assert restored["document"]["version"] == "A" and restored["revision"] == rev + 1

    other = (await _project(client, ok, world, name="Other"))["id"]
    assert (await client.post(f"/map-projects/{other}/snapshots/{snap['id']}/restore")).status_code == 404
    assert (await client.delete(f"/map-projects/{other}/snapshots/{snap['id']}")).status_code == 404

    await ok(await client.delete(f"/map-projects/{pid}/snapshots/{second['id']}"), 204)
    # The restore above saved the replaced state as an automatic snapshot (Phase 9).
    left = await ok(await client.get(f"/map-projects/{pid}/snapshots"))
    assert [s["id"] for s in left if not s["auto"]] == [snap["id"]] and len([s for s in left if s["auto"]]) == 1


# ---------------------------------------------------------------- slugs


async def test_slug_resolve_for_project(client, ok, world):
    p = await _project(client, ok, world, name="Map of Faerûn")
    assert p["slug"] == "map-of-faerun"
    by_slug = await ok(await client.get("/slugs/resolve", params={"world": world["slug"], "project": p["slug"]}))
    assert by_slug["project"] == {"id": p["id"], "slug": p["slug"]}
    by_id = await ok(await client.get("/slugs/resolve", params={"world": world["id"], "project": p["id"]}))
    assert by_id["project"]["slug"] == p["slug"]
    # Scoped to the world: the slug alone, without a world, resolves to nothing.
    assert (await ok(await client.get("/slugs/resolve", params={"project": p["slug"]})))["project"] is None
