"""A tiny community Wonderdraft pack, generated (no third-party art): one folder pack and one
zip pack, laid out the way %APPDATA%\\Wonderdraft\\assets holds them.

    Database/Maintainance/.venv/Scripts/python.exe -m importer.wonderdraft.tests.community_fixture <out dir>

writes ``<out>/WW Fixture Folder Pack/...`` and ``<out>/WW Fixture Zip Pack.zip`` (run from
Database/Maintainance). Tests call ``build(root)`` with a temp dir.
"""
from __future__ import annotations

import io
import json
import os
import sys
import zipfile

from PIL import Image, ImageDraw

FOLDER_PACK = "WW Fixture Folder Pack"
ZIP_PACK = "WW Fixture Zip Pack"


def png(w: int, h: int, colour, shape: str = "ellipse", fmt: str = "PNG") -> bytes:
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    box = (1, 1, w - 2, h - 2)
    if shape == "ellipse":
        d.ellipse(box, fill=colour)
    elif shape == "tri":
        d.polygon([(w // 2, 1), (w - 2, h - 2), (1, h - 2)], fill=colour)
    else:
        d.rectangle(box, fill=colour)
    buf = io.BytesIO()
    im.save(buf, format=fmt)
    return buf.getvalue()


def keyed_symbol() -> bytes:
    """A custom-colour symbol: pure R / G / B regions, like Wonderdraft's custom_colors art."""
    im = Image.new("RGBA", (24, 24), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rectangle((0, 0, 11, 23), fill=(255, 0, 0, 255))
    d.rectangle((12, 0, 23, 11), fill=(0, 255, 0, 255))
    d.rectangle((12, 12, 23, 23), fill=(0, 0, 255, 255))
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def folder_files() -> dict:
    tree = png(20, 32, (40, 120, 40, 255), "tri")
    return {
        "sprites/symbols/Barrels/barrel_01.png": png(16, 16, (120, 80, 40, 255)),
        "sprites/symbols/Barrels/barrel_02.webp": png(16, 16, (110, 70, 30, 255), fmt="WEBP"),
        "sprites/symbols/Barrels/.wonderdraft_symbols": json.dumps(
            {"barrel_01": {"name": "Barrel", "radius": 6, "offset_x": 0, "offset_y": 4, "draw_mode": "normal"}}
        ).encode(),
        "sprites/symbols/Banners custom_colors/banner.png": keyed_symbol(),
        "sprites/trees/Fixture Oaks/oak_01.png": tree,
        "sprites/trees/Fixture Oaks/oak_02.png": png(20, 32, (30, 100, 30, 255), "tri"),
        # oak_01's mask differs from the sprite (a real mask); oak_02's is an identical copy.
        "textures/trees/Fixture Oaks/oak_01.png": png(20, 32, (255, 255, 255, 255), "tri"),
        "textures/trees/Fixture Oaks/oak_02.png": png(20, 32, (30, 100, 30, 255), "tri"),
        "textures/ground/Fixture Sand.png": png(32, 32, (200, 180, 120, 255), "rect"),
        "themes/fixture.wonderdraft_theme": b"{}",
        "readme.txt": b"generated fixture pack",
        "sprites/symbols/Barrels/broken.png": b"\x89PNG\r\n\x1a\nnot really",
    }


def zip_files() -> dict:
    return {
        "sprites/mountains/Fixture Peaks/peak_01.png": png(40, 30, (90, 90, 100, 255), "tri"),
        "sprites/mountains/Fixture Peaks/peak_02.png": png(40, 30, (80, 80, 95, 255), "tri"),
        "brushes/fixture_brush.png": png(16, 16, (255, 255, 255, 255)),
    }


def build(root: str) -> dict:
    """Write both packs under ``root``; returns {pack name: path}."""
    os.makedirs(root, exist_ok=True)
    folder = os.path.join(root, FOLDER_PACK)
    for rel, data in folder_files().items():
        full = os.path.join(folder, *rel.split("/"))
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "wb") as fh:
            fh.write(data)
    zpath = os.path.join(root, f"{ZIP_PACK}.zip")
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as zf:
        for rel, data in zip_files().items():
            zf.writestr(f"{ZIP_PACK}/{rel}", data)
    return {FOLDER_PACK: folder, ZIP_PACK: zpath}


if __name__ == "__main__":
    out = sys.argv[1] if len(sys.argv) > 1 else "."
    for name, path in build(out).items():
        print(f"{name}: {path}")
