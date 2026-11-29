"""Theme textures (map editor Phase 2) are served by name from the extracted art folders only."""
import json
import os

from app.core.config import settings


def _seed(tmp_path, monkeypatch, png_bytes):
    folder = tmp_path / "editor" / "wonderdraft" / "png" / "textures" / "water"
    folder.mkdir(parents=True)
    (folder / "Paper.png").write_bytes(png_bytes)
    (tmp_path / "secret.png").write_bytes(b"not for you")
    monkeypatch.setattr(settings, "ww_assets_dir", os.fspath(tmp_path))


async def test_a_named_texture_is_listed_and_served(client, tmp_path, monkeypatch, png_bytes):
    _seed(tmp_path, monkeypatch, png_bytes)
    listing = (await client.get("/editor-textures")).json()
    assert listing == {"water": ["Paper"], "ground": [], "patterns": [], "paths": [], "borders": [], "frames": [], "boxes": [], "bank": []}
    res = await client.get("/editor-textures/water/Paper")
    assert res.status_code == 200 and res.content == png_bytes
    assert res.headers["content-type"] == "image/png"


async def test_unknown_kinds_names_and_traversal_are_404(client, tmp_path, monkeypatch, png_bytes):
    _seed(tmp_path, monkeypatch, png_bytes)
    assert (await client.get("/editor-textures/water/Feudal")).status_code == 404
    assert (await client.get("/editor-textures/brushes/Paper")).status_code == 404
    assert (await client.get("/editor-textures/water/..%2F..%2F..%2F..%2F..%2Fsecret")).status_code == 404


async def test_nine_patch_textures_and_margins(client, tmp_path, monkeypatch, png_bytes):
    """Phase 6: frames / boxes are served like any texture, and `_meta` gives each extracted one's
    9-patch margins plus its PNG size (names without a PNG are left out)."""
    monkeypatch.setattr(settings, "ww_assets_dir", os.fspath(tmp_path))
    png = tmp_path / "editor" / "wonderdraft" / "png" / "textures" / "boxes"
    png.mkdir(parents=True)
    (png / "fancy_paper.png").write_bytes(png_bytes)
    raw = tmp_path / "editor" / "wonderdraft" / "raw" / "textures" / "boxes"
    raw.mkdir(parents=True)
    (raw / ".wonderdraft_9patch").write_text(json.dumps({
        "fancy_paper": {"name": "Fancy Paper", "margin": {"top": 16, "bottom": 16, "left": 17, "right": 17}},
        "not_extracted": {"name": "Gone", "margin": {"top": 1, "bottom": 1, "left": 1, "right": 1}},
    }))
    assert (await client.get("/editor-textures")).json()["boxes"] == ["fancy_paper"]
    res = await client.get("/editor-textures/boxes/fancy_paper")
    assert res.status_code == 200 and res.content == png_bytes
    meta = (await client.get("/editor-textures/boxes/_meta")).json()
    assert list(meta) == ["fancy_paper"]
    entry = meta["fancy_paper"]
    assert entry["name"] == "Fancy Paper"
    assert entry["margin"] == {"top": 16, "bottom": 16, "left": 17, "right": 17}
    assert entry["width"] > 0 and entry["height"] > 0
    # No margins file yet: an empty answer, not an error. Other kinds have no 9-patch meta.
    assert (await client.get("/editor-textures/frames/_meta")).json() == {}
    assert (await client.get("/editor-textures/water/_meta")).status_code == 404
