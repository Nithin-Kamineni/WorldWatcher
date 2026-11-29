"""Wonderdraft `.wonderdraft_map` import (map editor Phase 8, Q6): the pure converter on the user's
real backup (copied to a temp dir - Wonderdraft's own folder is never touched), the missing-asset
policy, and the job API end to end against the throwaway DB.

The fixture is `%APPDATA%\\Wonderdraft\\maps\\backup\\backup_1795892015.wonderdraft_map`
(4096x2048: wizard landmass, a lake, ground paint, 24 symbols, 1 territory, 1 label, grid, frame,
1 windrose); `WW_WD_FIXTURE_DIR` points elsewhere. Tests that need it skip when it is absent.
"""
import asyncio
import hashlib
import os
import re
import shutil
import uuid
import zlib
from pathlib import Path

import numpy as np
import pytest

from app.services.wd_import import themes as T
from app.services.wd_import.convert import (CATEGORIES, AssetIndex, FontRegistry, convert_map, font_class, load_root,
                                            peek_size)
from app.services.wd_import.policy import DEFAULT_ON_MISSING, placeholder_asset_id, resolve_missing
from app.services.wd_import.variant import image_of

REPO = Path(__file__).resolve().parents[2]
SRC_DIR = Path(os.environ.get("WW_WD_FIXTURE_DIR") or Path(os.environ.get("APPDATA", "")) / "Wonderdraft" / "maps" / "backup")
MAIN = "backup_1795892015.wonderdraft_map"
SMALL = "backup_1785811495.wonderdraft_map"


def _copy(tmp_path_factory, name):
    src = SRC_DIR / name
    if not src.is_file():
        pytest.skip(f"Wonderdraft fixture {src} not present")
    dst = tmp_path_factory.mktemp("wd") / name
    shutil.copyfile(src, dst)  # never open Wonderdraft's own file for anything but this read
    return dst


@pytest.fixture(scope="module")
def main_map(tmp_path_factory):
    return _copy(tmp_path_factory, MAIN)


@pytest.fixture(scope="module")
def small_map(tmp_path_factory):
    return _copy(tmp_path_factory, SMALL)


def _fake_index(path):
    """A catalogue that knows every texture the map uses, the way seed_editor_assets.py keys them."""
    root, _ = load_root(str(path))
    rows = []
    for tex in sorted({s["texture"] for s in root["symbols"]}):
        cat = re.search(r"/sprites/([^/]+)/", tex).group(1)
        rows.append({"id": str(uuid.uuid5(uuid.NAMESPACE_URL, tex)), "name": tex.rsplit("/", 1)[-1], "kind": "stamp",
                     "category": cat, "default_scale": 1.0, "custom_colours": 0,
                     "raw_data": {"pck_path": tex + ".wonderdraft_image", "draw_mode": "sample_color" if cat != "symbols" else "normal"}})
    return AssetIndex(rows), root


@pytest.fixture(scope="module")
def converted(main_map):
    index, root = _fake_index(main_map)
    doc, tiles, report = convert_map(str(main_map), index, "placeholder")
    return root, doc, tiles, report


def _inflate(data, size):
    out = zlib.decompressobj(-15).decompress(data, size + 1)
    return out


def test_decode_contents(main_map):
    root, info = load_root(str(main_map))
    assert info["leftover"] == 0 and info["footer_magic_ok"]
    assert root["version"] == 15 and (root["map_width"], root["map_height"]) == (4096.0, 2048.0)
    assert len(root["symbols"]) == 24
    assert len(root["territories"]["territories"]) == 1
    assert len(root["labels"]) == 1 and root["labels"][0]["text"] == "HighcastleENTER"
    assert root["grid"]["pattern"] == 2 and root["frame"]["texture"] == "celtic_dotted"
    assert image_of(root["mask"])[:3] == (4096, 2048, "RGBA8")


def test_peek_size(main_map, small_map):
    assert peek_size(main_map) == (4096, 2048)
    assert peek_size(small_map) == (3040, 1480)


def test_document_shape(converted):
    _root, doc, _tiles, report = converted
    assert doc["mode"] == "atlas" and doc["schemaVersion"] == 1
    assert (doc["canvas"]["width"], doc["canvas"]["height"]) == (4096, 2048)
    assert [g["id"] for g in doc["groups"]] == ["water", "terrain", "paths", "objects", "regions", "effects", "labels", "overlay"]
    layers = {l["id"]: l for g in doc["groups"] for l in g["layers"]}
    assert layers["land"]["kind"] == "land" and layers["freshwater"]["kind"] == "freshwater"
    assert layers["colourPaint_wdground"]["params"]["format"] == "rgba"
    # symbols: one Default stamps layer with all 24, each on a known asset at the WD position
    objs = doc["objects"]["stamps_wd_0"]
    assert len(objs) == 24 and layers["stamps_wd_0"]["kind"] == "stamps"
    assert objs[0]["x"] == pytest.approx(1005.382) and objs[0]["y"] == pytest.approx(1071.476)
    assert all(not o["asset"].startswith("wd") for o in objs)
    assert report["counts"]["symbols"]["imported"] == 24
    # territory, label, grid, frame, windrose
    assert len(doc["regions"]) == 1 and doc["regions"][0]["borderStyle"] == "dash" and len(doc["regions"][0]["points"]) == 10
    assert doc["regions"][0]["points"][:2] == [1958.63, 594.851]
    lab = doc["labels"][0]
    assert lab["text"] == "HighcastleENTER" and lab["font"] == "IM Fell DW Pica" and lab["curve"] == pytest.approx(0.62)
    grid = doc["canvas"]["grid"]
    assert grid["kind"] == "hex" and grid["hexOrientation"] == "flat" and grid["pxPerSquare"] == 128 and grid["opacity"] == 0.5
    kinds = sorted(o["kind"] for o in doc["overlays"])
    assert kinds == ["frame", "windrose"]
    assert doc["themeId"] == "adventure"
    assert {p["id"] for p in doc["labelPresets"]} == {"town", "city", "water", "region"}


def test_land_coverage_matches_wd_threshold(converted):
    root, doc, tiles, report = converted
    a = np.frombuffer(image_of(root["mask"])[3], np.uint8).reshape(2048, 4096, 4)
    wd_frac = float((a[..., 3].astype(np.float32) / 255 > root["water_level"]).mean())
    # rebuild the land mask from the stored tiles
    mask = np.zeros((1024, 2048), np.uint8)
    for t in doc["raster"]["tiles"]:
        if t["layer"] != "land":
            continue
        tx, ty = t["key"] % 65536, t["key"] // 65536
        raw = _inflate(tiles[t["hash"]], 512 * 512)
        mask[ty * 512:(ty + 1) * 512, tx * 512:(tx + 1) * 512] = np.frombuffer(raw, np.uint8).reshape(512, 512)
    ours = float((mask >= 128).mean())
    assert abs(ours - wd_frac) < 0.01, (ours, wd_frac)
    assert report["stats"]["wd_land_fraction"] == pytest.approx(wd_frac, abs=1e-5)
    # a soft ramp, not a hard threshold
    assert np.count_nonzero((mask > 0) & (mask < 255)) > 1000


def test_tiles_are_what_the_client_stores(converted):
    _root, doc, tiles, _report = converted
    refs = doc["raster"]["tiles"]
    assert refs and len({(t["layer"], t["key"]) for t in refs}) == len(refs)
    sizes = {"land": 512 * 512, "freshwater": 512 * 512, "colourPaint_wdground": 512 * 512 * 4}
    seen = set()
    for t in refs:
        data = tiles[t["hash"]]
        assert hashlib.sha256(data).hexdigest() == t["hash"]
        raw = _inflate(data, sizes[t["layer"]])
        assert len(raw) == sizes[t["layer"]], t
        assert any(raw), "empty tiles are never stored"
        seen.add(t["layer"])
    assert seen == {"land", "freshwater", "colourPaint_wdground"}
    # tile grid: land 4x2 at 1:2, ground 2x1 at 1:4
    assert {t["key"] for t in refs if t["layer"] == "land"} <= {ty * 65536 + tx for tx in range(4) for ty in range(2)}
    assert {t["key"] for t in refs if t["layer"] == "colourPaint_wdground"} <= {0, 1}
    # premultiplied: no channel above alpha
    for t in refs:
        if t["layer"] == "colourPaint_wdground":
            px = np.frombuffer(_inflate(tiles[t["hash"]], 512 * 512 * 4), np.uint8).reshape(-1, 4)
            assert (px[:, :3] <= px[:, 3:4]).all()


def test_report_lists_everything(converted):
    _root, doc, _tiles, report = converted
    assert doc["raw"]["wonderdraft"] is report
    assert report["onMissing"] == "placeholder" and report["source"]["fileName"] == MAIN
    for c in CATEGORIES:
        assert c in report["counts"], c
        assert any(i["category"] == c for i in report["report"]), c
    unknown = report["unknown"]
    for k in ("mask.G", "mask.B", "water_flip_x", "water_flip_y", "water_offset", "water_stain", "sharpen_labels",
              "included_default_packs", "included_packs", "load_default_symbols", "load_default_not_symbols",
              "coastline_style mapping", "grid pattern inference"):
        assert k in unknown, k
    assert unknown["coastline_style mapping"] == {"wd": 5, "ours": "hatch"}
    statuses = {i["status"] for i in report["report"]}
    assert statuses <= {"imported", "substituted", "placeholder", "skipped", "inferred", "unknown", "info"}
    assert any(i["category"] == "grid" and i["status"] == "inferred" for i in report["report"])


def test_missing_asset_policies(main_map):
    doc, _t, rep = convert_map(str(main_map), [], "placeholder")
    objs = doc["objects"]["stamps_wd_0"]
    assert len(objs) == 24 and rep["counts"]["symbols"]["placeholder"] == 24
    tex = "res://sprites/trees/_hd_oak/tree_oak_06"
    assert placeholder_asset_id(tex) in {o["asset"] for o in objs}
    assert rep["unknown"]["placeholder assets"][placeholder_asset_id(tex)] == tex
    uuid.UUID(objs[0]["asset"])  # a uuid, so the client's catalogue batch never 422s on it

    doc, _t, rep = convert_map(str(main_map), [], "skip")
    assert "stamps_wd_0" not in doc["objects"] and rep["counts"]["symbols"]["skipped"] == 24

    index = AssetIndex([{"id": "11111111-1111-4111-8111-111111111111", "name": "tree_oak_99", "kind": "stamp", "category": "trees", "raw_data": {"pck_path": "res://sprites/trees/x/tree_oak_99.wonderdraft_image"}}])
    doc, _t, rep = convert_map(str(main_map), index, "substitute")
    subs = [o for o in doc["objects"]["stamps_wd_0"] if o["asset"] == "11111111-1111-4111-8111-111111111111"]
    assert len(subs) == 10 and rep["counts"]["symbols"]["substituted"] == 10  # the 10 oaks; mountains/castle have no candidate
    assert rep["counts"]["symbols"]["placeholder"] == 14


def test_substitute_is_the_default(main_map):
    assert DEFAULT_ON_MISSING == "substitute"
    _doc, _t, rep = convert_map(str(main_map), [])
    assert rep["onMissing"] == "substitute"


def _tree_bank(n=6, shuffle_seed=None):
    rows = [{"id": f"00000000-0000-4000-8000-{i:012d}", "name": f"oak_{i}", "set_name": "oaks", "kind": "stamp",
             "category": "trees", "source": "wonderdraft", "width": 300, "height": 300, "raw_data": {"pck_path": f"res://sprites/trees/oaks/oak_{i}.wonderdraft_image"}}
            for i in range(n)]
    rows.append({"id": "99999999-0000-4000-8000-000000000000", "name": "tree", "kind": "stamp", "category": "nature",
                 "source": "bank:game-icons", "tags": ["tree", "oak"], "width": 512, "height": 512, "raw_data": {}})
    if shuffle_seed is not None:
        import random
        random.Random(shuffle_seed).shuffle(rows)
    return rows


def test_substitution_is_deterministic_and_marked(main_map):
    doc1, _t, rep1 = convert_map(str(main_map), AssetIndex(_tree_bank()), "substitute")
    doc2, _t, rep2 = convert_map(str(main_map), AssetIndex(_tree_bank(shuffle_seed=7)), "substitute")
    a1 = {o["id"]: o["asset"] for o in doc1["objects"]["stamps_wd_0"]}
    a2 = {o["id"]: o["asset"] for o in doc2["objects"]["stamps_wd_0"]}
    assert a1 == a2, "same file + same catalogue (any row order) -> same substitutes"
    assert rep1["substituted"] == rep2["substituted"]
    subs = rep1["substituted"]
    assert len(subs) == 10 and rep1["counts"]["symbols"]["substituted"] == 10  # the oaks; mountains / castle: nothing close
    assert set(subs[0]) == {"objectId", "layer", "original", "assetId"}
    ids = {o["id"] for o in doc1["objects"]["stamps_wd_0"]}
    for s in subs:
        assert s["objectId"] in ids and s["layer"] == "stamps_wd_0" and s["original"].startswith("res://sprites/trees/")
        assert a1[s["objectId"]] == s["assetId"] and not s["assetId"].startswith("9999")  # WD oaks beat the bank icon
    # the hash spreads different textures over equally ranked candidates
    assert len({s["assetId"] for s in subs}) > 1
    # with only the bank icon left, it is the fallback
    doc3, _t, rep3 = convert_map(str(main_map), AssetIndex(_tree_bank(0)), "substitute")
    assert {s["assetId"] for s in rep3["substituted"]} == {"99999999-0000-4000-8000-000000000000"}
    for o in doc1["objects"]["stamps_wd_0"]:
        assert set(o) <= {"id", "asset", "x", "y", "rot", "scale", "flipX", "flipY", "z", "colours", "hsv", "tint", "outline", "shadow", "group"}


def test_font_class_fallback(main_map):
    assert font_class("IM FELL DW Pica") == "serif"
    assert font_class("Great Vibes Script") == "script"
    assert font_class("UnifrakturMaguntia Fraktur") == "blackletter"
    assert font_class("Zzyzx") is None
    reg = FontRegistry([{"id": "merriweather", "family": "Merriweather", "group": "wonderdraft", "styleClass": None},
                        {"id": "great-vibes", "family": "Great Vibes", "group": "bank", "styleClass": "script"},
                        {"id": "default", "family": "default", "group": "fallback"}])
    assert reg.match("merriweather bold") == "Merriweather" and reg.match("IM FELL DW Pica") is None
    assert reg.class_default("serif") == "Merriweather" and reg.class_default("script") == "Great Vibes"
    # a registry without the map's font: same-class substitute, reported
    doc, _t, rep = convert_map(str(main_map), [], "substitute", fonts=reg.fonts)
    assert doc["labels"][0]["font"] == "Merriweather"
    assert all(p["font"] == "Merriweather" for p in doc["labelPresets"])
    fonts = [i for i in rep["report"] if i["category"] == "fonts"]
    assert len(fonts) == 1 and fonts[0]["status"] == "substituted" and "serif" in fonts[0]["detail"]
    assert rep["summary"]["fontsSubstituted"] == 1 and rep["summary"]["fontsMatched"] == 0
    # nothing recognisable -> the default font
    reg2 = FontRegistry([{"id": "great-vibes", "family": "Great Vibes", "styleClass": "script"}])
    doc, _t, rep = convert_map(str(main_map), [], "substitute", fonts=reg2.fonts)
    assert doc["labels"][0]["font"] == "IM Fell DW Pica"


def test_summary_shape(converted):
    _root, _doc, _tiles, report = converted
    s = report["summary"]
    for k in ("symbolsMatched", "symbolsSubstituted", "symbolsPlaceholder", "symbolsSkipped", "fontsMatched",
              "fontsSubstituted", "texturesSubstituted"):
        assert isinstance(s[k], int), k
    assert s["symbolsMatched"] == 24 and s["symbolsSubstituted"] == 0 and s["fontsMatched"] == 1
    assert s["symbolsMatched"] + s["symbolsSubstituted"] + s["symbolsPlaceholder"] + s["symbolsSkipped"] == 24
    assert report["substituted"] == []


def test_resolve_missing_is_one_function():
    r = resolve_missing("substitute", "font", "IM Fel DW Pica", [("IM Fell DW Pica", "IM Fell DW Pica"), ("Aladin", "Aladin")])
    assert r.status == "substituted" and r.value == "IM Fell DW Pica"
    assert resolve_missing("skip", "font", "X", default="D").value == "D"
    assert resolve_missing("skip", "stamp", "X", item=True).value is None
    assert resolve_missing("placeholder", "frame", "fancy").value == "fancy"


def test_second_fixture(small_map):
    doc, tiles, rep = convert_map(str(small_map), [], "placeholder")
    assert (doc["canvas"]["width"], doc["canvas"]["height"]) == (3040, 1480)
    assert abs(rep["stats"]["our_land_fraction"] - rep["stats"]["wd_land_fraction"]) < 0.01
    assert {t["layer"] for t in doc["raster"]["tiles"]} == {"land"}
    assert doc["objects"] == {} and doc["regions"] == [] and doc["labels"] == []


def test_theme_table_matches_client():
    src = (REPO / "Client" / "src" / "editor" / "core" / "theme" / "builtins.ts").read_text(encoding="utf-8")
    ids = re.findall(r"id: '([a-z-]+)'", src)
    assert ids == [t["id"] for t in T.BUILTIN_THEMES]
    for t in T.BUILTIN_THEMES:
        block = src.split(f"id: '{t['id']}'", 1)[1].split("id: '", 1)[0]
        assert f"coastlineStyle: {t['coastlineStyle']}," in block, t["id"]
        assert f"waterTexture: '{t['waterTexture']}'" in block, t["id"]
        assert f"vignetteStrength: {t['vignette']:g}," in block, t["id"]


# ---------------------------------------------------------------- API


@pytest.fixture
def wd_folder(tmp_path, monkeypatch):
    root = tmp_path / "maps"
    (root / "backup").mkdir(parents=True)
    monkeypatch.setenv("WW_WONDERDRAFT_MAPS", str(root))
    return root


async def _poll(client, job_id, timeout=120):
    for _ in range(int(timeout / 0.1)):
        r = await client.get(f"/jobs/wonderdraft-import/{job_id}")
        assert r.status_code == 200, r.text
        body = r.json()
        if body["state"] != "running":
            return body
        await asyncio.sleep(0.1)
    raise AssertionError("import job did not finish")


async def test_list_maps(client, ok, wd_folder):
    assert await ok(await client.get("/wonderdraft/maps")) == []
    src = SRC_DIR / SMALL
    if not src.is_file():
        pytest.skip("fixture absent")
    shutil.copyfile(src, wd_folder / "backup" / SMALL)
    (wd_folder / "notes.txt").write_text("x")
    rows = await ok(await client.get("/wonderdraft/maps"))
    assert len(rows) == 1
    r = rows[0]
    assert r["folder"] == "backup" and r["name"] == SMALL[: -len(".wonderdraft_map")]
    assert (r["width"], r["height"]) == (3040, 1480) and r["size_bytes"] > 0 and "T" in r["modified"]


async def test_missing_folder_lists_nothing(client, ok, tmp_path, monkeypatch):
    monkeypatch.setenv("WW_WONDERDRAFT_MAPS", str(tmp_path / "nope"))
    assert await ok(await client.get("/wonderdraft/maps")) == []


async def test_import_by_path_end_to_end(client, ok, world, wd_folder):
    src = SRC_DIR / MAIN
    if not src.is_file():
        pytest.skip("fixture absent")
    dst = wd_folder / "backup" / MAIN
    shutil.copyfile(src, dst)
    r = await client.post("/jobs/wonderdraft-import", data={"world_id": world["id"], "path": str(dst), "name": "Imported"})
    job_id = (await ok(r, 201))["job_id"]
    body = await _poll(client, job_id)
    assert body["state"] == "done", body
    assert body["progress"] == 1 and body["project_id"]
    report = body["report"]
    # The test DB's catalogue depends on test order (test_asset_bank seeds icon rows): every symbol
    # is either substituted or a placeholder, none matched (no WD stamps here) and none dropped.
    sym = report["counts"]["symbols"]
    assert report["source"]["assetId"] and sym.get("placeholder", 0) + sym.get("substituted", 0) == 24 and not sym.get("matched")

    project = await ok(await client.get(f"/map-projects/{body['project_id']}"))
    assert project["name"] == "Imported" and project["mode"] == "atlas" and project["world_id"] == world["id"]
    assert (project["width"], project["height"]) == (4096, 2048)
    doc = project["document"]
    assert doc["raw"]["wonderdraft"]["source"]["assetId"] == report["source"]["assetId"]
    hashes = sorted({t["hash"] for t in doc["raster"]["tiles"]})
    assert hashes
    missing = await ok(await client.post(f"/map-projects/{body['project_id']}/tiles/missing", json={"hashes": hashes}))
    assert missing["missing"] == []
    asset = await ok(await client.get(f"/assets/{report['source']['assetId']}"))
    assert asset["storage_path"].startswith("uploads/wonderdraft_map/") and asset["filename"] == MAIN
    assert dst.read_bytes() == src.read_bytes()  # the listed file was only read


async def test_import_by_upload(client, ok, world, campaign):
    src = SRC_DIR / SMALL
    if not src.is_file():
        pytest.skip("fixture absent")
    r = await client.post("/jobs/wonderdraft-import", data={"world_id": world["id"], "campaign_id": campaign["id"], "on_missing": "skip"},
                          files={"file": (SMALL, src.read_bytes(), "application/octet-stream")})
    body = await _poll(client, (await ok(r, 201))["job_id"])
    assert body["state"] == "done", body
    project = await ok(await client.get(f"/map-projects/{body['project_id']}"))
    assert project["name"] == "backup_1785811495" and project["campaign_id"] == campaign["id"]
    assert body["report"]["onMissing"] == "skip"


async def test_import_rejects_bad_requests(client, world, wd_folder, tmp_path):
    outside = tmp_path / "evil.wonderdraft_map"
    outside.write_bytes(b"GCPF" + b"\0" * 32)
    bad_paths = [str(outside), str(wd_folder / "backup" / ".." / ".." / "evil.wonderdraft_map"),
                 str(wd_folder / "backup" / "nope.wonderdraft_map"), str(wd_folder / "x.txt"), "C:\\Windows\\win.ini"]
    for p in bad_paths:
        r = await client.post("/jobs/wonderdraft-import", data={"world_id": world["id"], "path": p})
        assert r.status_code == 400, (p, r.text)
    r = await client.post("/jobs/wonderdraft-import", data={"world_id": world["id"]})
    assert r.status_code == 400  # neither file nor path
    r = await client.post("/jobs/wonderdraft-import", data={"world_id": world["id"], "path": str(outside), "on_missing": "nuke"})
    assert r.status_code == 400
    r = await client.post("/jobs/wonderdraft-import", data={"world_id": str(uuid.uuid4()), "path": str(outside)})
    assert r.status_code in (400, 404)
    r = await client.post("/jobs/wonderdraft-import", data={"world_id": world["id"]},
                          files={"file": ("x.wonderdraft_map", b"PK\x03\x04 not a map", "application/octet-stream")})
    assert r.status_code == 400


async def test_job_routes_do_not_collide(client):
    r = await client.get("/jobs/wonderdraft-import/does-not-exist")
    assert r.status_code == 404 and "Import job" in r.json()["detail"]
    r = await client.get("/jobs/does-not-exist")
    assert r.status_code == 404 and "Import job" not in r.json()["detail"]


async def test_corrupt_upload_reports_error(client, ok, world):
    r = await client.post("/jobs/wonderdraft-import", data={"world_id": world["id"]},
                          files={"file": ("broken.wonderdraft_map", b"GCPF" + b"\x00" * 12 + b"junk", "application/octet-stream")})
    body = await _poll(client, (await ok(r, 201))["job_id"])
    assert body["state"] == "error" and body["error"]
