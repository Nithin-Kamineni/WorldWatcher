"""Map editor stamp catalogue (Phase 4): browse/search, atlas pages, thumbs, favourites, custom
uploads and the community-pack rescan."""
import io
import json
import os
import shutil
import sys
import uuid
from pathlib import Path

import psycopg2
import pytest
from PIL import Image

from app.core.config import settings

REPO = Path(__file__).resolve().parents[2]


def _png(w=8, h=8, colour=(200, 40, 40, 255)) -> bytes:
    buf = io.BytesIO()
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    im.paste(colour, (1, 1, w - 1, h - 1))
    # a random pixel so every call is a distinct sha256
    im.putpixel((0, 0), (uuid.uuid4().bytes[0], 0, 0, 255))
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


def _image_row(storage_path="editor/x.png") -> str:
    return _sql(
        "INSERT INTO assets (filename, storage_path, asset_type, sha256, source) VALUES (%s, %s, 'editor_asset', %s, 'wonderdraft') RETURNING id",
        (os.path.basename(storage_path), storage_path, uuid.uuid4().hex),
    )[0][0]


def _editor_row(source, name, *, kind="stamp", category="symbols", pack="default", set_name="test", tags=(),
                raw=None, custom_colours=0) -> str:
    return str(_sql(
        """INSERT INTO editor_assets (source, kind, pack, set_name, category, name, tags, asset_id, width, height,
                                      custom_colours, raw_data)
           VALUES (%s, %s, %s, %s, %s, %s, %s::text[], %s, 64, 32, %s, %s::jsonb) RETURNING id""",
        (source, kind, pack, set_name, category, name, list(tags), _image_row(), custom_colours, json.dumps(raw or {})),
    )[0][0])


@pytest.fixture
def atlas_dir(tmp_path, monkeypatch):
    """A one-page atlas set default/fixture-set with two frames, in a temp assets dir."""
    monkeypatch.setattr(settings, "ww_assets_dir", os.fspath(tmp_path))
    d = tmp_path / "editor" / "atlases" / "default"
    d.mkdir(parents=True)
    page = Image.new("RGBA", (64, 32), (0, 0, 0, 0))
    page.paste((255, 0, 0, 255), (2, 2, 18, 18))
    page.save(d / "fixture-set.png")
    doc = {"pack": "default", "set": "fixture-set", "set_name": "fixture_set",
           "pages": [{"index": 0, "file": "fixture-set.png", "width": 64, "height": 32}],
           "frames": [{"name": "red", "page": 0, "x": 2, "y": 2, "w": 16, "h": 16, "trim_x": 3, "trim_y": 4,
                       "sourceW": 22, "sourceH": 24, "radius": 9}]}
    (d / "fixture-set.json").write_text(json.dumps(doc), encoding="utf-8")
    return tmp_path


async def test_atlas_stamps_resolve_to_a_page_rect_and_serve_page_and_thumb(client, ok, atlas_dir):
    rid = _editor_row("wonderdraft", f"red-{uuid.uuid4().hex[:6]}", set_name="fixture_set", custom_colours=3,
                      raw={"atlas": {"pack": "default", "set": "fixture-set", "page": 0, "frame": "red"},
                           "draw_mode": "custom_colors"})
    [row] = await ok(await client.post("/editor-assets/batch", json={"ids": [rid, str(uuid.uuid4())]}))
    img = row["image"]
    assert img == {"kind": "atlas", "url": "/editor-assets/atlas/default/fixture-set/0", "page_width": 64,
                   "page_height": 32, "x": 2, "y": 2, "w": 16, "h": 16, "trim_x": 3, "trim_y": 4}
    assert row["mask"] == img and row["mask_source"] == "self"
    assert row["radius"] == 9 and row["draw_mode"] == "custom_colors" and row["atlas_set"] == "fixture-set"
    page = await client.get("/editor-assets/atlas/default/fixture-set/0")
    assert page.status_code == 200 and page.headers["content-type"] == "image/png"
    assert (await client.get("/editor-assets/atlas/default/fixture-set/1")).status_code == 404
    assert (await client.get("/editor-assets/atlas/default/..%2Fdefault%2Ffixture-set/0")).status_code == 404
    thumb = await client.get(f"/editor-assets/{rid}/thumb")
    assert thumb.status_code == 200
    im = Image.open(io.BytesIO(thumb.content))
    assert im.mode == "RGBA" and im.size == (16, 16) and im.getpixel((8, 8)) == (255, 0, 0, 255)
    # filter by the atlas set slug
    res = await ok(await client.get("/editor-assets", params={"set": "fixture-set"}))
    assert [r["id"] for r in res["items"]] == [rid]


async def test_source_priority_orders_community_then_custom_then_wonderdraft(client, ok, atlas_dir):
    tag = f"prio{uuid.uuid4().hex[:6]}"
    wd = _editor_row("wonderdraft", "a-wd", tags=[tag])
    gen = _editor_row("generated", "a-gen", tags=[tag])
    cu = _editor_row("custom", "z-custom", tags=[tag])
    co = _editor_row("wd-pack:Some Pack", "z-community", tags=[tag])
    res = await ok(await client.get("/editor-assets", params={"tag": tag}))
    assert [r["id"] for r in res["items"]] == [co, cu, wd, gen]
    assert res["total"] == 4
    only = await ok(await client.get("/editor-assets", params={"tag": tag, "source": "community"}))
    assert [r["id"] for r in only["items"]] == [co]
    paged = await ok(await client.get("/editor-assets", params={"tag": tag, "limit": 2, "offset": 2}))
    assert [r["id"] for r in paged["items"]] == [wd, gen] and paged["total"] == 4


async def test_search_tags_and_favourites(client, ok, atlas_dir):
    marker = uuid.uuid4().hex[:8]
    a = _editor_row("wonderdraft", f"oak {marker}", category="trees", tags=["trees", "inked", marker])
    b = _editor_row("wonderdraft", f"pine {marker}", category="trees", tags=["trees", "hatch", marker])
    res = await ok(await client.get("/editor-assets", params={"q": f"{marker} inked"}))
    assert [r["id"] for r in res["items"]] == [a]
    res = await ok(await client.get("/editor-assets", params=[("tag", marker), ("tag", "hatch")]))
    assert [r["id"] for r in res["items"]] == [b]
    fav = await ok(await client.patch(f"/editor-assets/{b}", json={"is_favorite": True}))
    assert fav["is_favorite"] is True
    res = await ok(await client.get("/editor-assets", params={"tag": marker, "favorites": "true"}))
    assert [r["id"] for r in res["items"]] == [b]
    # catalogue rows can't be renamed (a re-seed would undo it)
    assert (await client.patch(f"/editor-assets/{a}", json={"name": "mine"})).status_code == 400
    facets = await ok(await client.get("/editor-assets/facets"))
    assert any(f["value"] == "trees" for f in facets["categories"])


async def test_custom_upload_is_one_global_library_and_deletes_cleanly(client, ok, atlas_dir):
    data = _png(10, 20)
    row = await ok(await client.post(
        "/editor-assets/upload", files={"file": ("my crate.png", data, "image/png")},
        params={"category": "Props", "tags": "crate, wood"},
    ), 201)
    assert row["source"] == "custom" and row["name"] == "my crate" and row["category"] == "props"
    assert (row["width"], row["height"]) == (10, 20)
    assert set(row["tags"]) >= {"crate", "wood", "custom", "props"}
    assert row["image"] == {"kind": "single", "url": f"/assets/{row['asset_id']}/file"}
    assert (await client.get(f"/assets/{row['asset_id']}/file")).content == data
    assert (await client.get(f"/editor-assets/{row['id']}/thumb")).status_code == 200
    again = await ok(await client.post("/editor-assets/upload", files={"file": ("other.png", data, "image/png")}), 201)
    assert again["id"] == row["id"]
    renamed = await ok(await client.patch(f"/editor-assets/{row['id']}", json={"name": "Crate", "anchor_y": 1}))
    assert renamed["name"] == "Crate" and renamed["anchor_y"] == 1
    # wrong types
    assert (await client.post("/editor-assets/upload", files={"file": ("x.png", b"GIF89a....", "image/gif")})).status_code == 415
    assert (await client.post("/editor-assets/upload", files={"file": ("x.webp", data, "image/png")})).status_code == 415
    assert (await client.post("/editor-assets/upload", files={"file": ("x.png", b"\x89PNG\r\n\x1a\nbroken", "image/png")})).status_code == 415
    # delete: row, image row and file go
    stored = Path(settings.assets_dir) / "uploads" / "editor_asset"
    assert any(stored.iterdir())
    gone = await ok(await client.delete(f"/editor-assets/{row['id']}"))
    assert gone == {"id": row["id"], "mode": "hard", "used_by": 0}
    assert (await client.post("/editor-assets/batch", json={"ids": [row["id"]]})).json() == []
    assert (await client.get(f"/assets/{row['asset_id']}")).status_code == 404
    assert not any(stored.iterdir())
    wd = _editor_row("wonderdraft", "keep me")
    assert (await client.delete(f"/editor-assets/{wd}")).status_code == 400


async def test_rescan_imports_community_packs_idempotently_and_prunes(client, ok, atlas_dir, tmp_path, monkeypatch):
    sys.path.insert(0, str(REPO / "Database" / "Maintainance"))
    from importer.wonderdraft.tests.community_fixture import FOLDER_PACK, ZIP_PACK, build

    packs = tmp_path / "wd-assets"
    build(str(packs))
    monkeypatch.setenv("WW_WONDERDRAFT_ASSETS", str(packs))
    first = await ok(await client.post("/editor-assets/rescan-packs"))
    assert first["ok"], first
    assert {p["name"] for p in first["packs"]} == {FOLDER_PACK, ZIP_PACK}
    assert first["inserted"] == 9 and len(first["problems"]) == 1
    fixture_sources = f"wd-pack:{FOLDER_PACK},wd-pack:{ZIP_PACK}"
    res = await ok(await client.get("/editor-assets", params={"source": fixture_sources, "limit": 50}))
    assert res["total"] == 9
    by_name = {r["name"]: r for r in res["items"]}
    assert by_name["oak_01"]["mask_source"] == "asset" and by_name["oak_02"]["mask"] is None
    assert by_name["banner"]["custom_colours"] == 3
    assert by_name["peak_01"]["source"] == f"wd-pack:{ZIP_PACK}"
    # community rows rank before everything else
    everything = await ok(await client.get("/editor-assets", params={"limit": 9}))
    assert all(r["source"].startswith("wd-pack:") for r in everything["items"])
    await ok(await client.patch(f"/editor-assets/{by_name['barrel_01']['id']}", json={"is_favorite": True}))

    second = await ok(await client.post("/editor-assets/rescan-packs"))
    assert (second["inserted"], second["updated"], second["unchanged"]) == (0, 0, 9)
    [barrel] = await ok(await client.post("/editor-assets/batch", json={"ids": [by_name["barrel_01"]["id"]]}))
    assert barrel["is_favorite"] is True

    shutil.rmtree(packs / FOLDER_PACK)
    third = await ok(await client.post("/editor-assets/rescan-packs"))
    assert third["pruned"] == 6
    left = await ok(await client.get("/editor-assets", params={"source": fixture_sources}))
    assert left["total"] == 3

    # A missing folder never prunes.
    monkeypatch.setenv("WW_WONDERDRAFT_ASSETS", str(tmp_path / "nope"))
    fourth = await ok(await client.post("/editor-assets/rescan-packs"))
    assert fourth["pruned"] == 0 and fourth["root"] is None
    assert (await ok(await client.get("/editor-assets", params={"source": fixture_sources})))["total"] == 3


# ------------------------------------------------------------------------------ paging + style (Plan/09 5.1 / 5.6)

def _ids(res):
    return [r["id"] for r in res["items"]]


def test_source_kind_mapping():
    from app.api.routers.editor_assets import source_kind

    assert source_kind("wd-pack:Trees") == "community" and source_kind("community") == "community"
    assert source_kind("custom") == "custom" and source_kind("generated") == "generated"
    assert source_kind("art-pack:forgotten-adventures") == "artpack" and source_kind("dd-pack:x") == "artpack"
    for s in ("bank:kma", "bank:sanson-1688", "bank:kenney", "bank:wuggy"):
        assert source_kind(s) == "symbols"
    assert source_kind("bank:game-icons") == "bank"
    assert source_kind("wonderdraft") == "wonderdraft" and source_kind("something-else") == "wonderdraft"


async def test_source_kinds_filter_and_rank_per_mode(client, ok):
    m = f"kinds{uuid.uuid4().hex[:6]}"
    sym = _editor_row("bank:kma", "a", tags=[m])
    icon = _editor_row("bank:game-icons", "a", tags=[m])
    fa = _editor_row("art-pack:forgotten-adventures", "a", tags=[m])
    dd = _editor_row("dd-pack:dungeon", "b", tags=[m])
    co = _editor_row("wd-pack:Pack", "a", tags=[m])
    cu = _editor_row("custom", "a", tags=[m])
    gen = _editor_row("generated", "a", tags=[m])
    wd = _editor_row("wonderdraft", "a", tags=[m])
    other = _editor_row("something-else", "b", tags=[m])

    async def ids(**params):
        return _ids(await ok(await client.get("/editor-assets", params={"tag": m, **params})))

    assert await ids(source="symbols") == [sym]
    assert await ids(source="bank") == [icon]  # the symbol banks are no longer plain "bank"
    assert set(await ids(source="artpack")) == {fa, dd}
    assert set(await ids(source="wonderdraft")) == {wd, other}
    assert set(await ids(source="community,custom")) == {co, cu}
    assert await ids(source="bank:game-icons") == [icon]  # exact raw sources still work
    assert await ids(source="bank:kma,generated") == [sym, gen]

    assert await ids() == [sym, co, cu, wd, other, gen, fa, dd, icon]  # atlas is the default
    assert await ids(mode="battlemap") == [fa, dd, co, cu, gen, sym, wd, other, icon]
    assert (await client.get("/editor-assets", params={"mode": "nope"})).status_code == 422


async def test_style_filter_prefer_style_and_read_fields(client, ok):
    m = f"style{uuid.uuid4().hex[:6]}"
    fa = _editor_row("art-pack:forgotten-adventures", "barrel", tags=[m, "style:fa-painted"],
                     raw={"style": "fa-painted", "pxPerSquare": 200, "footprint": {"w": 2, "h": 1}})
    ink = _editor_row("bank:kma", "tower", tags=[m, "style:kma-ink"], raw={"footprint": "3x3"})
    wd = _editor_row("wonderdraft", "hill", tags=[m])

    async def get(**params):
        return await ok(await client.get("/editor-assets", params={"tag": m, **params}))

    # an unstyled row (wd here; custom uploads) passes every style filter; another style does not
    res = await get(style="fa-painted")
    assert _ids(res) == [wd, fa] and res["total"] == 2
    assert set(_ids(await get(style="fa-painted,kma-ink"))) == {fa, ink, wd}
    custom = _editor_row("custom", "my crate", tags=[m])
    inked = _editor_row("wonderdraft", "inked hill", tags=[m, "style:wd-inked", "not-style:x"])
    assert set(_ids(await get(style="kma-ink"))) == {ink, wd, custom}
    assert inked in _ids(await get(style="wd-inked"))
    facets = await ok(await client.get("/editor-assets/facets", params={"tag": m, "style": "fa-painted"}))
    assert facets["total"] == 3  # fa, wd, custom
    assert {s["value"]: s["count"] for s in facets["styles"]} == {"fa-painted": 1, "kma-ink": 1, "wd-inked": 1}
    for rid in (custom, inked):
        _sql("DELETE FROM editor_assets WHERE id = %s", (rid,))
    assert _ids(await get()) == [ink, wd, fa]  # atlas: symbols, wonderdraft, artpack
    # style beats source rank; the unstyled wd row counts as a match, only the off-style ink row sinks
    assert _ids(await get(prefer_style="fa-painted")) == [wd, fa, ink]
    assert _ids(await get(prefer_style="kma-ink")) == [ink, wd, fa]
    assert _ids(await get(prefer_style="fa-painted,kma-ink")) == [ink, wd, fa]

    by_id = {r["id"]: r for r in (await get())["items"]}
    assert (by_id[fa]["style"], by_id[fa]["px_per_square"], by_id[fa]["footprint"]) == ("fa-painted", 200.0, "2x1")
    assert (by_id[ink]["style"], by_id[ink]["px_per_square"], by_id[ink]["footprint"]) == ("kma-ink", None, "3x3")
    assert (by_id[wd]["style"], by_id[wd]["px_per_square"], by_id[wd]["footprint"]) == (None, None, None)
    [batch] = await ok(await client.post("/editor-assets/batch", json={"ids": [fa]}))
    assert batch["footprint"] == "2x1" and batch["style"] == "fa-painted"


async def test_q_relevance_then_favourites(client, ok):
    m = f"rel{uuid.uuid4().hex[:6]}"
    contains = _editor_row("wonderdraft", "Dark-Oak", tags=[m])
    tag_only = _editor_row("wonderdraft", "acorn", tags=[m, "oak"])
    starts = _editor_row("wonderdraft", "oak_tree", tags=[m])
    exact = _editor_row("wonderdraft", "OAK", tags=[m])
    starts_fav = _editor_row("wonderdraft", "oak_wood", tags=[m])
    await ok(await client.patch(f"/editor-assets/{starts_fav}", json={"is_favorite": True}))
    res = await ok(await client.get("/editor-assets", params={"tag": m, "q": "oak"}))
    assert _ids(res) == [exact, starts_fav, starts, contains, tag_only]
    # "oak tree" is an exact match for "oak_tree": _ and - read as spaces
    res = await ok(await client.get("/editor-assets", params={"tag": m, "q": "oak tree"}))
    assert _ids(res) == [starts]


async def test_gore_is_hidden_unless_asked_for(client, ok):
    m = f"gore{uuid.uuid4().hex[:6]}"
    plain = _editor_row("art-pack:forgotten-adventures", "crate", tags=[m])
    gore = _editor_row("art-pack:forgotten-adventures", "corpse", tags=[m, "content:gore"])
    assert _ids(await ok(await client.get("/editor-assets", params={"tag": m}))) == [plain]
    shown = await ok(await client.get("/editor-assets", params={"tag": m, "include_hidden": "true"}))
    assert set(_ids(shown)) == {plain, gore} and shown["total"] == 2
    asked = await ok(await client.get("/editor-assets", params=[("tag", m), ("tag", "content:gore")]))
    assert _ids(asked) == [gore]
    facets = await ok(await client.get("/editor-assets/facets", params={"tag": m}))
    assert facets["total"] == 1
    assert (await ok(await client.get("/editor-assets/facets", params={"tag": m, "include_hidden": "true"})))["total"] == 2


async def test_facets_count_each_group_without_its_own_filter(client, ok):
    m = f"facet{uuid.uuid4().hex[:6]}"
    s1, s2 = f"{m}-s1", f"{m}-s2"
    _editor_row("art-pack:forgotten-adventures", "a", category=f"{m}-trees", pack=f"{m}-p1", set_name=s1,
                tags=[m, f"{m}-x", "style:fa-painted"])
    _editor_row("bank:kma", "b", category=f"{m}-rocks", pack=f"{m}-p2", set_name=s2, tags=[m, "style:kma-ink"])
    _editor_row("wonderdraft", "c", category=f"{m}-trees", pack=f"{m}-p1", set_name=s1,
                tags=[m, "style:kma-ink", "content:gore"])
    _editor_row("wonderdraft", "d", category=f"{m}-trees", pack=f"{m}-p1", set_name=s1, tags=[m, "style:kma-ink"])

    def as_dict(group):
        return {f["value"]: f["count"] for f in group}

    f = await ok(await client.get("/editor-assets/facets", params={"tag": m, "category": f"{m}-trees"}))
    assert f["total"] == 2  # a, d (c is gore)
    assert as_dict(f["categories"]) == {f"{m}-trees": 2, f"{m}-rocks": 1}  # ignores category
    assert as_dict(f["sources"]) == {"artpack": 1, "wonderdraft": 1}  # kinds, not raw sources
    assert as_dict(f["styles"]) == {"fa-painted": 1, "kma-ink": 1}
    assert as_dict(f["packs"]) == {f"{m}-p1": 2}
    assert as_dict(f["sets"]) == {s1: 2}

    f = await ok(await client.get("/editor-assets/facets", params={"tag": m, "style": "kma-ink"}))
    assert f["total"] == 2  # b, d
    assert as_dict(f["styles"]) == {"fa-painted": 1, "kma-ink": 2}  # ignores style
    assert as_dict(f["sources"]) == {"symbols": 1, "wonderdraft": 1}
    assert as_dict(f["categories"]) == {f"{m}-trees": 1, f"{m}-rocks": 1}

    f = await ok(await client.get("/editor-assets/facets", params={"tag": m, "source": "symbols"}))
    assert f["total"] == 1
    assert as_dict(f["sources"]) == {"artpack": 1, "symbols": 1, "wonderdraft": 1}  # ignores source
    assert as_dict(f["sets"]) == {s2: 1}

    # tags ignore the tag filter; style: and content: tags are never listed
    f = await ok(await client.get("/editor-assets/facets", params={"tag": m, "set": s1, "include_hidden": "true"}))
    assert f["total"] == 3
    tags = as_dict(f["tags"])
    assert tags.get(m) == 3 and tags.get(f"{m}-x") == 1
    assert not any(t.startswith(("style:", "content:")) for t in tags)


async def test_facets_cache_never_serves_a_stale_answer(client, ok):
    """Facets are cached per filter set behind a table fingerprint: inserts, updates and deletes
    made anywhere (here raw SQL, like the seed scripts) show at once."""
    m = f"fc{uuid.uuid4().hex[:6]}"
    a = _editor_row("custom", "one", tags=[m], category="furniture")
    first = await ok(await client.get("/editor-assets/facets", params={"tag": m}))
    assert first["total"] == 1
    again = await ok(await client.get("/editor-assets/facets", params={"tag": m}))
    assert again == first
    _editor_row("custom", "two", tags=[m], category="furniture")
    assert (await ok(await client.get("/editor-assets/facets", params={"tag": m})))["total"] == 2
    _sql("UPDATE editor_assets SET category = 'rocks' WHERE id = %s", (a,))
    cats = {c["value"]: c["count"] for c in (await ok(await client.get("/editor-assets/facets", params={"tag": m})))["categories"]}
    assert cats == {"furniture": 1, "rocks": 1}
    _sql("DELETE FROM editor_assets WHERE id = %s", (a,))
    assert (await ok(await client.get("/editor-assets/facets", params={"tag": m})))["total"] == 1
