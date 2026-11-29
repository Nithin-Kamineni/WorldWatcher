"""Theme textures (map editor Phase 2) are served by name from the extracted art folders only."""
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
    assert listing == {"water": ["Paper"], "ground": [], "patterns": [], "paths": [], "borders": []}
    res = await client.get("/editor-textures/water/Paper")
    assert res.status_code == 200 and res.content == png_bytes
    assert res.headers["content-type"] == "image/png"


async def test_unknown_kinds_names_and_traversal_are_404(client, tmp_path, monkeypatch, png_bytes):
    _seed(tmp_path, monkeypatch, png_bytes)
    assert (await client.get("/editor-textures/water/Feudal")).status_code == 404
    assert (await client.get("/editor-textures/brushes/Paper")).status_code == 404
    assert (await client.get("/editor-textures/water/..%2F..%2F..%2F..%2F..%2Fsecret")).status_code == 404
