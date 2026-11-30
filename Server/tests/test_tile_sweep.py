"""ED1a: editor tile sweeps beyond the PATCH GC - on project open (GET, background, throttled)
and the periodic pass over every project (unreferenced rows, untracked files, orphan folders)."""
import os
import time
import uuid

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import settings
from app.services import tile_store

from .test_map_projects import _age_tiles, _doc, _patch, _project, _put, _tile, _tile_file


def _sessions():
    engine = create_async_engine(settings.async_database_url, poolclass=NullPool)
    return engine, async_sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def _age_file(path, seconds=3600):
    t = time.time() - seconds
    os.utime(path, (t, t))


async def test_open_sweeps_tiles_a_crashed_session_never_saved(client, ok, world):
    pid = (await _project(client, ok, world))["id"]
    (d_kept, kept), (d_lost, lost) = _tile(), _tile()
    await ok(await _put(client, pid, d_kept, kept), 201)
    await ok(await _patch(client, pid, 1, {"document": _doc(kept)}))
    # A session uploads a tile, then crashes before the PATCH that would name it.
    await ok(await _put(client, pid, d_lost, lost), 201)
    _age_tiles(pid, [lost])
    tile_store._last_sweep.pop(uuid.UUID(pid), None)
    # Opening the project sweeps it (the background task runs inside the ASGI call here).
    await ok(await client.get(f"/map-projects/{pid}"))
    after = await ok(await client.get(f"/map-projects/{pid}"))
    assert after["tile_hashes"] == [kept]
    assert not os.path.exists(_tile_file(pid, lost)) and os.path.isfile(_tile_file(pid, kept))


async def test_open_sweep_is_throttled(client, ok, world):
    pid = (await _project(client, ok, world))["id"]
    d, h = _tile()
    await ok(await _put(client, pid, d, h), 201)
    tile_store._last_sweep.pop(uuid.UUID(pid), None)
    await ok(await client.get(f"/map-projects/{pid}"))  # sweeps (nothing old enough yet)
    _age_tiles(pid, [h])
    await ok(await client.get(f"/map-projects/{pid}"))  # inside the throttle: no sweep
    assert (await ok(await client.get(f"/map-projects/{pid}")))["tile_hashes"] == [h]


async def test_sweep_removes_untracked_files_and_tmp_leftovers_after_the_grace(client, ok, world):
    pid = (await _project(client, ok, world))["id"]
    d, h = _tile()
    await ok(await _put(client, pid, d, h), 201)
    await ok(await _patch(client, pid, 1, {"document": _doc(h)}))
    folder = os.path.dirname(_tile_file(pid, h))
    stray_old = os.path.join(folder, "a" * 64)
    stray_new = os.path.join(folder, "b" * 64)
    tmp_old = os.path.join(folder, f"{'c' * 64}.{uuid.uuid4().hex}.tmp")
    other = os.path.join(folder, "notes.txt")
    for p in (stray_old, stray_new, tmp_old, other):
        with open(p, "wb") as fh:
            fh.write(b"x")
    for p in (stray_old, tmp_old, other):
        _age_file(p)
    _age_file(_tile_file(pid, h))

    engine, sessions = _sessions()
    try:
        async with sessions() as db:
            result = await tile_store.sweep_project(db, uuid.UUID(pid))
    finally:
        await engine.dispose()
    assert result == {"rows": 0, "files": 2}
    assert not os.path.exists(stray_old) and not os.path.exists(tmp_old)
    # fresh stray (an upload in flight), the tracked tile and non-tile files stay
    assert os.path.exists(stray_new) and os.path.exists(other) and os.path.isfile(_tile_file(pid, h))


async def test_periodic_sweep_every_project_and_orphan_folders(client, ok, world):
    pid = (await _project(client, ok, world))["id"]
    d, h = _tile()
    await ok(await _put(client, pid, d, h), 201)
    _age_tiles(pid, [h])  # never saved into the document
    root = os.path.join(os.path.abspath(settings.assets_dir), tile_store.TILES_DIRNAME)
    orphan = os.path.join(root, str(uuid.uuid4()))
    fresh_orphan = os.path.join(root, str(uuid.uuid4()))
    templates = os.path.join(root, "_templates", str(uuid.uuid4()))
    for folder in (orphan, fresh_orphan, templates):
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, "d" * 64), "wb") as fh:
            fh.write(b"x")
    _age_file(orphan)
    _age_file(os.path.join(root, "_templates"))

    engine, sessions = _sessions()
    try:
        totals = await tile_store.sweep_all_projects(sessions)
    finally:
        await engine.dispose()
    assert totals["projects"] >= 1 and totals["rows"] >= 1 and totals["dirs"] >= 1
    assert (await ok(await client.get(f"/map-projects/{pid}")))["tile_hashes"] == []
    assert not os.path.exists(orphan)
    # younger than the grace (could be a project being created right now) and templates stay
    assert os.path.isdir(fresh_orphan) and os.path.isdir(templates)


async def test_sweep_never_raises(monkeypatch):
    monkeypatch.setattr(settings, "ww_editor_tile_gc_grace_s", "nope")
    seen = uuid.uuid4()
    tile_store._last_sweep[seen] = time.monotonic()
    assert tile_store.sweep_due(seen) is False

    class Broken:
        def __call__(self):
            raise RuntimeError("no database")

    totals = await tile_store.sweep_all_projects(Broken())
    assert totals == {"projects": 0, "rows": 0, "files": 0, "dirs": 0}
