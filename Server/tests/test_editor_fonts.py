"""Label font atlases (map editor Phase 6) are served by id from the fonts folder only."""
import os

from app.core.config import settings


def _seed(tmp_path, monkeypatch, png_bytes):
    folder = tmp_path / "editor" / "fonts"
    folder.mkdir(parents=True)
    (folder / "aladin.json").write_text('{"atlas":{"type":"mtsdf"}}')
    (folder / "aladin.png").write_bytes(png_bytes)
    (folder / "half-built.json").write_text("{}")  # no PNG: not listed
    (folder / "index.json").write_text("{}")
    (tmp_path / "secret.json").write_text("not for you")
    monkeypatch.setattr(settings, "ww_assets_dir", os.fspath(tmp_path))


async def test_a_built_font_is_listed_and_served(client, tmp_path, monkeypatch, png_bytes):
    _seed(tmp_path, monkeypatch, png_bytes)
    listing = (await client.get("/editor-fonts")).json()
    assert listing["fonts"] == ["aladin"]
    # index.json from before Phase 8 has no groups: every font counts as Wonderdraft's.
    assert listing["details"] == [{"id": "aladin", "family": "aladin", "group": "wonderdraft", "styleClass": None, "preview": False}]
    res = await client.get("/editor-fonts/aladin.json")
    assert res.status_code == 200 and res.json() == {"atlas": {"type": "mtsdf"}}
    assert res.headers["content-type"].startswith("application/json")
    assert "max-age" in res.headers["cache-control"]
    res = await client.get("/editor-fonts/aladin.png")
    assert res.status_code == 200 and res.content == png_bytes
    assert res.headers["content-type"] == "image/png"


async def test_unknown_ids_extensions_and_traversal_are_404(client, tmp_path, monkeypatch, png_bytes):
    _seed(tmp_path, monkeypatch, png_bytes)
    assert (await client.get("/editor-fonts/bilbo.json")).status_code == 404
    assert (await client.get("/editor-fonts/half-built.json")).status_code == 404
    assert (await client.get("/editor-fonts/aladin.ttf")).status_code == 404
    assert (await client.get("/editor-fonts/aladin")).status_code == 404
    assert (await client.get("/editor-fonts/..%2Fsecret.json")).status_code == 404
    assert (await client.get("/editor-fonts/..%2F..%2F..%2Fsecret.json")).status_code == 404


async def test_no_fonts_built_is_an_empty_list(client, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "ww_assets_dir", os.fspath(tmp_path))
    assert (await client.get("/editor-fonts")).json() == {"fonts": [], "details": []}
