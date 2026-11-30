"""Folder packs (FA-shaped) and Dungeondraft packs -> catalogue rows; the script's dry run."""
from __future__ import annotations

import json
import os
import sys

from importer.art_packs import catalogue as cat
from importer.art_packs import dungeondraft as dd
from importer.art_packs.tests import fixtures

MANIFEST = {"packs": [{"key": "forgotten-adventures", "name": "FA Core", "folder": "forgotten-adventures",
                       "source": "art-pack:forgotten-adventures", "style": "fa-painted", "naming": "fa",
                       "pxPerSquare": 200, "credit": "Forgotten Adventures - forgotten-adventures.net",
                       "licence": "FA-License-Agreement", "licence_url": "https://example.invalid/licence",
                       "licence_checked": "2026-11-29", "source_url": "https://example.invalid/pack"}]}


def _fa_rows(tmp_path, **kw):
    fixtures.build_fa(str(tmp_path))
    packs = cat.discover(str(tmp_path), MANIFEST)
    assert [p.profile.key for p in packs] == ["forgotten-adventures"]  # _downloads is not a pack
    pack = packs[0]
    rows = cat.catalogue(pack, **kw)
    return pack, {r.key: r for r in rows}


def test_missing_root_has_no_packs(tmp_path):
    assert cat.discover(str(tmp_path / "missing"), MANIFEST) == []
    assert cat.discover("", MANIFEST) == []


def test_fa_rows_categories_footprints_and_raw_data(tmp_path):
    pack, rows = _fa_rows(tmp_path, base_variants_only=False)
    k = "forgotten-adventures/!Core_Settlements/Decor/Storage/Barrels/Barrel_Wood_Dark_A1_1x1"
    barrel = rows[k]
    assert barrel.ext == ".webp"  # the PNG copy of the same file lost
    assert (barrel.category, barrel.sub, barrel.footprint, barrel.kind) == ("containers", "barrel", (1, 1), "stamp")
    assert (barrel.anchor_x, barrel.anchor_y) == (0.5, 0.5)
    assert {"containers", "style:fa-painted", "sub:barrel", "fa"} <= set(barrel.tags)
    raw = barrel.raw("editor/art-packs/x.webp")
    assert raw["pack_key"] == k and raw["style"] == "fa-painted" and raw["pxPerSquare"] == 200
    assert raw["footprint"] == {"w": 1, "h": 1} and raw["file"] == "editor/art-packs/x.webp"
    assert raw["credit"] == "Forgotten Adventures - forgotten-adventures.net"
    assert raw["licence_checked"] == "2026-11-29" and raw["source_url"] and raw["licence_url"]
    assert barrel.source == "art-pack:forgotten-adventures"
    sconce = rows["forgotten-adventures/!Core_Settlements/Lightsources/Interior_Wall_Lights/Wall_Light_Metal_Rusty_Lit_E1_1x1"]
    assert (sconce.category, sconce.sub) == ("lighting", "sconce")
    tree = rows["forgotten-adventures/Woodlands/!Wilderness/Flora/Trees/Bare_Trees/Tree_Bare_Dark_A3_4x4"]
    assert tree.category == "nature" and "biome:woodlands" in tree.tags and tree.footprint == (4, 4)
    assert not any("Textures" in k or "_Path" in k for k in rows)
    assert pack.skipped["texture or not an image"] == 1 and pack.skipped["path strip"] == 1
    assert pack.skipped["duplicate (other format)"] == 1
    assert len(rows) == 9


def test_base_variants_only_drops_recolours_and_keeps_variants(tmp_path):
    pack, rows = _fa_rows(tmp_path)  # default: base variants only
    tables = sorted(k.rsplit("/", 1)[1] for k, r in rows.items() if r.category == "furniture")
    assert tables == ["Table_Wood_Walnut_Round_A1_2x2", "Table_Wood_Walnut_Round_A2_2x2"]
    crystals = [r for r in rows.values() if r.category == "rocks"]
    assert len(crystals) == 1 and crystals[0].set_name == "crystal large"
    assert pack.skipped["other variant (base variants only)"] == 2
    t = [r for r in rows.values() if r.category == "furniture"]
    assert {r.set_name for r in t} == {"table wood round"}


def test_max_per_set(tmp_path):
    _pack, rows = _fa_rows(tmp_path, max_per_set=1)
    assert sum(1 for r in rows.values() if r.category == "furniture") == 1


def test_measure_reads_size_and_hash(tmp_path):
    _pack, rows = _fa_rows(tmp_path)
    r = next(iter(rows.values()))
    assert cat.measure(r, with_hash=True) is None
    assert (r.width, r.height) == (40, 40) and len(r.sha256) == 64


def test_unknown_folder_pack_imports_without_licence_claims(tmp_path):
    fixtures.build_fa(str(tmp_path), folder="Someone Elses Props")
    pack = cat.discover(str(tmp_path), {"packs": []})[0]
    assert (pack.profile.key, pack.profile.style, pack.profile.licence) == ("someone-elses-props", "custom", None)
    rows = cat.catalogue(pack)
    assert rows and all("credit" not in r.raw() for r in rows)


def test_dungeondraft_pack(tmp_path):
    path = fixtures.build_dd(str(tmp_path))
    p = dd.open_pack(path)
    assert (p.pack_id, p.name, p.author, p.px_per_square) == (fixtures.DD_ID, "WW Fixture DD", "Tester", 256)
    assert p.tags["Furniture"][1] == "textures/objects/furniture/chair_B1_1x1.png"  # res:// prefix stripped
    packs = cat.discover(str(tmp_path), {"packs": []})
    assert [x.kind for x in packs] == ["dungeondraft"]
    pack = packs[0]
    rows = {r.rel: r for r in cat.catalogue(pack, base_variants_only=False)}
    assert sorted(rows) == ["textures/lights/soft_light.png", "textures/objects/barrels/barrel_1x1.png",
                            "textures/objects/furniture/chair_B1_1x1.png", "textures/objects/furniture/rug_round_A_2x2.png",
                            "textures/portals/door_wood_A_1x1.png"]
    rug = rows["textures/objects/furniture/rug_round_A_2x2.png"]
    assert rug.colorable and rug.custom_colours == 1 and "colorable" in rug.tags
    assert rug.raw()["colour_mode"] == "dd-red-hue"
    assert rug.category == "furniture"  # from the DD tag, not the filename ("rug" would say floors)
    assert rug.set_name == "tavern set" and rug.footprint == (2, 2)
    assert rows["textures/portals/door_wood_A_1x1.png"].category == "doors"
    assert rows["textures/lights/soft_light.png"].category == "lighting"
    assert rows["textures/objects/barrels/barrel_1x1.png"].category == "containers"
    assert pack.profile.source == f"dd-pack:{fixtures.DD_ID}" and rug.raw()["pxPerSquare"] == 256
    assert pack.skipped["dungeondraft: terrain"] == 1
    assert cat.measure(rug, with_hash=True) is None and rug.width == 40


def test_not_a_dungeondraft_pack_is_reported_not_fatal(tmp_path):
    (tmp_path / "broken.dungeondraft_pack").write_bytes(b"nope" * 30)
    packs = cat.discover(str(tmp_path), {"packs": []})
    assert len(packs) == 1 and any("unreadable pack" in k for k in packs[0].skipped)
    assert cat.catalogue(packs[0]) == []


def test_script_dry_run_never_needs_a_database(tmp_path, monkeypatch):
    here = os.path.dirname(os.path.abspath(__file__))
    sys.path.insert(0, os.path.join(here, "..", "..", "..", "scripts"))
    import import_art_packs as script

    fixtures.build_fa(str(tmp_path))
    fixtures.build_dd(str(tmp_path))

    def boom(*a, **k):
        raise AssertionError("dry run touched the database")

    monkeypatch.setattr(script, "write_db", boom)
    monkeypatch.setattr(cat, "load_manifest", lambda path=cat.MANIFEST: MANIFEST)
    sheets = tmp_path / "sheets"
    s = script.run(str(tmp_path), str(tmp_path), write=False, base_only=True, max_per_set=0, prune=True,
                   with_hash=False, only=None, sheets=str(sheets))
    assert s["ok"] and s["mode"] == "dry-run" and not s["problems"]
    assert s["report"]["rows"] == 7 + 5
    assert {t["category"] for t in s["report"]["targets"]} >= {"furniture", "ship / dock"}
    assert os.path.isfile(sheets / "contact_containers.png")
    json.dumps(s)  # --json must serialise


def test_storage_in_place_under_the_assets_dir(tmp_path):
    here = os.path.dirname(os.path.abspath(__file__))
    sys.path.insert(0, os.path.join(here, "..", "..", "..", "scripts"))
    import import_art_packs as script

    _pack, rows = _fa_rows(tmp_path / "assets" / "editor" / "art-packs")
    r = next(iter(rows.values()))
    r.sha256 = "ab" * 32
    rel, copy = script.storage_for(r, str(tmp_path / "assets"))
    assert not copy and rel.startswith("editor/art-packs/forgotten-adventures/FA_Assets_Webp/")
    rel2, copy2 = script.storage_for(r, str(tmp_path / "elsewhere"))
    assert copy2 and rel2 == f"editor/art-packs/_store/{'ab' * 32}{r.ext}"


def test_display_name_and_kitbash():
    from importer.art_packs import fa
    assert cat.display_name(fa.parse_name("Coffin_Wood_Walnut_Top_B2_1x2")) == "coffin wood walnut top B2"
    assert cat.display_name(fa.parse_name("Tracks_Dirt_02_Bird_B1_1x1")) == "tracks dirt 02 bird B1"
    assert cat.display_name(fa.parse_name("Wall_BrickWood_A_Corner_G_2x2")) == "wall brick wood A corner G"
    assert "modular" in cat.KITBASH_FOLDERS
