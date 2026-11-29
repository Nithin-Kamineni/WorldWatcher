"""The asset bank (map editor Phase 8): bank fonts in the font listing with their group, style class
and a preview face; bank textures under /editor-textures/bank; the icon seed
(Database/Maintainance/scripts/seed_asset_bank.py) on a tiny fixture; and the fetch script's
offline --self-test. Nothing here touches the network."""
import hashlib
import io
import json
import os
import sys

import pytest

from app.core.config import settings

SCRIPTS = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "Database", "Maintainance", "scripts")
if SCRIPTS not in sys.path:
    sys.path.insert(0, SCRIPTS)

import fetch_asset_bank  # noqa: E402
import seed_asset_bank  # noqa: E402


def _jpeg(colour=(120, 140, 60), size=(32, 32)) -> bytes:
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", size, colour).save(buf, "JPEG")
    return buf.getvalue()


# ------------------------------------------------------------------------------ fonts


def _seed_fonts(tmp_path, monkeypatch, png_bytes):
    editor = tmp_path / "editor"
    fonts = editor / "fonts"
    fonts.mkdir(parents=True)
    bank = editor / "bank" / "fonts" / "cinzel"
    bank.mkdir(parents=True)
    (bank / "cinzel-regular.ttf").write_bytes(b"\x00\x01\x00\x00fake-ttf")
    for fid in ("cinzel", "aladin", "default", "escape"):
        (fonts / f"{fid}.json").write_text("{}")
        (fonts / f"{fid}.png").write_bytes(png_bytes)
    (tmp_path / "secret.ttf").write_bytes(b"not for you")
    (fonts / "index.json").write_text(json.dumps({"fonts": [
        {"id": "aladin", "family": "Aladin", "group": "wonderdraft", "styleClass": "display"},
        {"id": "default", "family": "default", "group": "wonderdraft"},
        {"id": "cinzel", "family": "Cinzel", "group": "bank", "styleClass": "serif", "source": "bank/fonts/cinzel/cinzel-regular.ttf"},
        {"id": "escape", "family": "Escape", "group": "bank", "styleClass": "comic", "source": "../secret.ttf"},
    ]}))
    monkeypatch.setattr(settings, "ww_assets_dir", os.fspath(tmp_path))


async def test_bank_fonts_are_listed_with_group_class_and_preview(client, tmp_path, monkeypatch, png_bytes):
    _seed_fonts(tmp_path, monkeypatch, png_bytes)
    listing = (await client.get("/editor-fonts")).json()
    assert listing["fonts"] == ["aladin", "cinzel", "default", "escape"]
    details = {d["id"]: d for d in listing["details"]}
    assert details["cinzel"] == {"id": "cinzel", "family": "Cinzel", "group": "bank", "styleClass": "serif", "preview": True}
    assert details["aladin"]["group"] == "wonderdraft" and details["aladin"]["styleClass"] == "display"
    assert details["default"]["group"] == "fallback"
    # An unknown style class is dropped, and a source outside <assets>/editor is never a preview.
    assert details["escape"]["styleClass"] is None and details["escape"]["preview"] is False


async def test_the_preview_face_is_served_only_from_inside_the_editor_assets(client, tmp_path, monkeypatch, png_bytes):
    _seed_fonts(tmp_path, monkeypatch, png_bytes)
    res = await client.get("/editor-fonts/cinzel.ttf")
    assert res.status_code == 200 and res.content.endswith(b"fake-ttf")
    assert res.headers["content-type"] == "font/ttf"
    assert (await client.get("/editor-fonts/escape.ttf")).status_code == 404
    assert (await client.get("/editor-fonts/aladin.ttf")).status_code == 404  # no source recorded
    assert (await client.get("/editor-fonts/nope.ttf")).status_code == 404


# ------------------------------------------------------------------------------ textures


async def test_bank_textures_and_previews_are_served(client, tmp_path, monkeypatch):
    folder = tmp_path / "editor" / "bank" / "textures"
    (folder / "_thumbs").mkdir(parents=True)
    jpg = _jpeg()
    (folder / "cobbles.jpg").write_bytes(jpg)
    (folder / "_thumbs" / "cobbles.jpg").write_bytes(_jpeg(size=(8, 8)))
    (folder / "no-thumb.jpg").write_bytes(jpg)
    (folder / "half.jpg.part").write_bytes(b"partial download")
    (tmp_path / "secret.jpg").write_bytes(b"not for you")
    monkeypatch.setattr(settings, "ww_assets_dir", os.fspath(tmp_path))

    assert (await client.get("/editor-textures")).json()["bank"] == ["cobbles", "no-thumb"]
    res = await client.get("/editor-textures/bank/cobbles")
    assert res.status_code == 200 and res.content == jpg and res.headers["content-type"] == "image/jpeg"
    thumb = await client.get("/editor-textures/bank/cobbles/thumb")
    assert thumb.status_code == 200 and thumb.headers["content-type"] == "image/jpeg"
    assert (await client.get("/editor-textures/bank/no-thumb/thumb")).status_code == 404
    assert (await client.get("/editor-textures/bank/missing")).status_code == 404
    assert (await client.get("/editor-textures/bank/..%2F..%2F..%2Fsecret")).status_code == 404


# ------------------------------------------------------------------------------ icon seed


SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path d="M0 0h512v512H0z"/><path fill="#fff" d="M{0} 100h200v300H{0}z"/></svg>'


def _icon_fixture(tmp_path, names):
    bank = tmp_path / "bank"
    icons = {}
    for key in names:
        author, name = key.split("/")
        d = bank / "icons" / "game-icons" / author
        d.mkdir(parents=True, exist_ok=True)
        data = SVG.format(100 + len(icons)).encode()
        (d / f"{name}.svg").write_bytes(data)
        icons[key] = hashlib.sha256(data).hexdigest()
    manifest = {"icons": {
        "name": "game-icons.net", "licence": "CC-BY-3.0", "source_url": "https://github.com/game-icons/icons",
        "attribution": "x", "icons": icons,
        "authors": {"lorc": {"name": "Lorc", "url": "http://lorcblog.blogspot.com", "licence": "CC-BY-3.0", "count": 1},
                    "zeromancer": {"name": "Zeromancer", "url": None, "licence": "CC0-1.0", "count": 1}},
    }}
    return manifest, os.fspath(bank)


def _stub_rasterise(svg: bytes, size: int) -> bytes:
    """A Pillow stand-in for resvg (not installed in Server/.venv): a white square, alpha by content."""
    from PIL import Image

    assert b"M0 0h512v512H0z" not in svg, "the black background square must be stripped first"
    im = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    seed = int(hashlib.sha256(svg).hexdigest()[:2], 16) % 40
    for x in range(size // 4 + seed, size * 3 // 4):
        for y in range(size // 4, size * 3 // 4):
            im.putpixel((x, y), (255, 255, 255, 255))
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def _render(svg: bytes) -> bytes:
    return seed_asset_bank.render_icon(svg, rasterise=_stub_rasterise)


def test_render_icon_is_a_white_glyph_with_a_dark_outline():
    from PIL import Image

    png = _render(SVG.format(100).encode())
    im = Image.open(io.BytesIO(png))
    assert im.mode == "RGBA" and im.size == (512, 512)
    assert im.getpixel((256, 256)) == (255, 255, 255, 255)  # glyph
    assert im.getpixel((0, 0))[3] == 0  # transparent corner
    # Just outside the glyph's left edge: the dark outline.
    left = next(x for x in range(512) if im.getpixel((x, 256)) == (255, 255, 255, 255))
    r, g, b, a = im.getpixel((left - 4, 256))
    assert a > 128 and max(r, g, b) < 80


def test_icon_categories_and_tags():
    cat = seed_asset_bank.icon_category
    assert cat("castle-ruins") == "buildings"
    assert cat("dragon-head") == "creatures"  # body parts don't win
    assert cat("dragon-shield") == "armour"  # the head noun comes last
    assert cat("crossed-swords") == "weapons"
    assert cat("crystal-ball") == "magic"
    assert cat("pine-tree") == "nature"
    assert cat("zzz-unknown") == "icons"
    assert seed_asset_bank.icon_tags("castle-ruins", "buildings") == ["icon", "buildings", "castle", "ruin"]


async def test_seed_registers_icons_idempotently_and_ranks_them_last(client, tmp_path):
    manifest, bank_root = _icon_fixture(tmp_path, ["lorc/castle-ruins", "lorc/crossed-swords", "zeromancer/heart-plus"])
    assets_dir = settings.assets_dir  # the session's temp assets dir, which the API serves from
    first = seed_asset_bank.run(manifest, bank_root, assets_dir, render=_render, progress=False)
    assert first["ok"], first
    assert (first["icons"], first["inserted"], first["rendered"]) == (3, 3, 3)

    again = seed_asset_bank.run(manifest, bank_root, assets_dir, render=_render, progress=False)
    assert (again["inserted"], again["updated"], again["unchanged"], again["rendered"]) == (0, 0, 3, 0)

    page = (await client.get("/editor-assets", params={"source": "bank", "limit": 50})).json()
    assert page["total"] == 3
    by_name = {r["name"]: r for r in page["items"]}
    castle = by_name["castle-ruins"]
    assert castle["source"] == "bank:game-icons" and castle["kind"] == "stamp" and castle["pack"] == "game-icons"
    assert castle["category"] == "buildings" and castle["set_name"] == "lorc"
    assert "castle" in castle["tags"] and castle["width"] == 512
    assert castle["image"]["url"].endswith("/file")
    assert by_name["heart-plus"]["set_name"] == "zeromancer"
    thumb = await client.get(castle["thumb_url"])
    assert thumb.status_code == 200 and thumb.headers["content-type"] == "image/png"

    # Source ranking: a Wonderdraft-sourced row sorts before every bank row.
    import psycopg2
    from seed_editor_assets import db_settings

    def sql(query, params=()):
        conn = psycopg2.connect(**db_settings())  # WW_DB_NAME is the throwaway test DB (conftest)
        try:
            cur = conn.cursor()
            cur.execute(query, params)
            out = cur.fetchone() if cur.description else None
            conn.commit()
            return out
        finally:
            conn.close()

    asset_id = sql("SELECT asset_id FROM editor_assets WHERE source = 'bank:game-icons' AND name = 'castle-ruins'")[0]
    sql("INSERT INTO editor_assets (source, kind, pack, name, asset_id) VALUES ('wonderdraft', 'stamp', 'zzz', 'zz_castle', %s)", (asset_id,))
    try:
        everything = (await client.get("/editor-assets", params={"q": "castle", "limit": 50})).json()["items"]
        assert [r["source"] for r in everything][:1] == ["wonderdraft"]
        assert all(r["source"] == "bank:game-icons" for r in everything[1:])

        # Prune: an icon gone from the manifest is removed with its unused image.
        del manifest["icons"]["icons"]["lorc/crossed-swords"]
        pruned = seed_asset_bank.run(manifest, bank_root, assets_dir, render=_render, prune=True, progress=False)
        assert pruned["pruned"] == 1
        assert (await client.get("/editor-assets", params={"source": "bank"})).json()["total"] == 2
    finally:
        sql("DELETE FROM editor_assets WHERE (source = 'wonderdraft' AND pack = 'zzz') OR source = 'bank:game-icons'")


# ------------------------------------------------------------------------------ fetch --self-test


def _bank_files(tmp_path):
    root = tmp_path / "bankroot"
    font = root / "fonts" / "cinzel" / "cinzel-regular.ttf"
    font.parent.mkdir(parents=True)
    font.write_bytes(b"font bytes")
    tex = root / "textures" / "cobbles.jpg"
    tex.parent.mkdir(parents=True)
    tex.write_bytes(b"jpeg bytes")
    svg = root / "icons" / "game-icons" / "lorc" / "castle.svg"
    svg.parent.mkdir(parents=True)
    svg.write_bytes(b"<svg/>")
    sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()  # noqa: E731
    manifest = {
        "fonts": [{"id": "cinzel", "name": "Cinzel", "kind": "font", "styleClass": "serif", "source_url": "https://x/Cinzel.ttf",
                   "licence": "OFL-1.1", "attribution": "Copyright The Cinzel Project Authors", "file": "fonts/cinzel/cinzel-regular.ttf",
                   "sha256": sha(font)}],
        "icons": {"source_url": "https://github.com/game-icons/icons", "licence": "CC-BY-3.0", "attribution": "x",
                  "authors": {"lorc": {"name": "Lorc", "licence": "CC-BY-3.0"}}, "icons": {"lorc/castle": sha(svg)}},
        "textures": [{"name": "cobbles", "kind": "texture", "source_url": "https://x/c.jpg", "licence": "CC0-1.0",
                      "attribution": "Cobbles, Poly Haven", "file": "textures/cobbles.jpg", "sha256": sha(tex), "flat": "#808080"}],
    }
    return manifest, os.fspath(root)


def test_fetch_self_test_accepts_a_good_manifest_and_catches_bad_ones(tmp_path):
    manifest, root = _bank_files(tmp_path)
    assert fetch_asset_bank.self_test(manifest, bank_root=root, check_client=False) == []

    bad = json.loads(json.dumps(manifest))
    bad["fonts"][0]["licence"] = "Proprietary"
    bad["textures"][0]["sha256"] = "0" * 64
    bad["icons"]["icons"]["nobody/thing"] = "0" * 64
    del bad["textures"][0]["attribution"]
    bad["fonts"].append({**manifest["fonts"][0], "id": "aladin", "name": "Aladin"})  # a Wonderdraft font
    problems = "\n".join(fetch_asset_bank.self_test(bad, bank_root=root, check_client=False))
    assert "Proprietary" in problems
    assert "cobbles.jpg sha256 mismatch" in problems
    assert "missing attribution" in problems
    assert "nobody/thing: author has no attribution" in problems
    assert "duplicates a Wonderdraft font" in problems


def test_the_committed_manifest_is_valid_and_matches_the_client_lists():
    """The real manifest (committed): free licences and attribution everywhere, and the client's
    static font / material lists agree with it. Files on disk are not required here."""
    manifest = fetch_asset_bank.load_manifest()
    if not manifest:
        pytest.skip("asset_bank/manifest.json not fetched yet")
    problems = [p for p in fetch_asset_bank.self_test(manifest, bank_root=os.fspath(os.path.join(os.sep, "nonexistent-bank")))
                if "not on disk" not in p]
    assert problems == []
