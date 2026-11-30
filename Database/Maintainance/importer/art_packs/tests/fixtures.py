"""Generated art-pack fixtures (no third-party art): a tiny Forgotten-Adventures-shaped folder pack
and a tiny ``.dungeondraft_pack`` written with a minimal Godot 3 PCK writer."""
from __future__ import annotations

import hashlib
import io
import json
import os
import struct
from typing import Dict, List, Tuple

from PIL import Image, ImageDraw

FA_FILES: List[str] = [
    "FA_Assets_Webp/!Core_Settlements/Furniture/Tables/Table_Wood_Walnut_Round_A1_2x2.webp",
    "FA_Assets_Webp/!Core_Settlements/Furniture/Tables/Table_Wood_Walnut_Round_A2_2x2.webp",
    "FA_Assets_Webp/!Core_Settlements/Furniture/Tables/Table_Wood_Ashen_Round_A1_2x2.webp",
    "FA_Assets_Webp/!Core_Settlements/Decor/Storage/Barrels/Barrel_Wood_Dark_A1_1x1.webp",
    "FA_Assets_Webp/!Core_Settlements/Decor/Storage/Barrels/Barrel_Wood_Dark_A1_1x1.png",  # same file as PNG
    "FA_Assets_Webp/!Core_Settlements/Lightsources/Torches_and_Sconces/Torch_Metal_Rusty_Lit_B_1x1.webp",
    "FA_Assets_Webp/!Core_Settlements/Lightsources/Interior_Wall_Lights/Wall_Light_Metal_Rusty_Lit_E1_1x1.webp",
    "FA_Assets_Webp/Underdark/!Wilderness/Decor/Crystals/Red/Crystal_Red_Large_B5_1x2.webp",
    "FA_Assets_Webp/Underdark/!Wilderness/Decor/Crystals/Blue/Crystal_Blue_Large_B5_1x2.webp",
    "FA_Assets_Webp/Woodlands/!Wilderness/Flora/Trees/Bare_Trees/Tree_Bare_Dark_A3_4x4.webp",
    "FA_Assets_Webp/!Core_Settlements/Textures/Stone_Floors/Stone_Floor_A.jpg",  # texture: skipped
    "FA_Assets_Webp/Horror/!Wilderness/Walls/Flesh_Wall_C/Flesh_Rotten_Wall_Straight_C1_Path.webp",  # path strip
]


def _image(fmt: str, w: int = 40, h: int = 40, seed: int = 0) -> bytes:
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(im).ellipse([4, 4, w - 5, h - 5], fill=(120 + seed % 100, 80, 40, 255))
    buf = io.BytesIO()
    if fmt == "jpg":
        im.convert("RGB").save(buf, format="JPEG")
    elif fmt == "webp":
        im.save(buf, format="WEBP", lossless=True)
    else:
        im.save(buf, format="PNG")
    return buf.getvalue()


def build_fa(root: str, folder: str = "forgotten-adventures") -> str:
    base = os.path.join(root, folder)
    for i, rel in enumerate(FA_FILES):
        full = os.path.join(base, *rel.split("/"))
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "wb") as fh:
            fh.write(_image(rel.rsplit(".", 1)[1], seed=i))
    os.makedirs(os.path.join(root, "_downloads"), exist_ok=True)
    with open(os.path.join(root, "_downloads", "not-a-pack.zip"), "wb") as fh:
        fh.write(b"PK\x05\x06" + b"\0" * 18)
    return base


# ------------------------------------------------------------------------------ Godot 3 PCK

def write_pck(path: str, files: Dict[str, bytes]) -> None:
    """Minimal GDPC v1 writer (the layout importer/wonderdraft/pck.py reads)."""
    index = []
    for p in files:
        raw = p.encode("utf-8")
        pad = (4 - len(raw) % 4) % 4 or 4  # NUL-terminated, padded to 4
        index.append((p, raw + b"\0" * pad))
    header = struct.pack("<5I", 0x43504447, 1, 3, 2, 3) + b"\0" * 64 + struct.pack("<I", len(files))
    table_size = sum(4 + len(r) + 16 + 16 for _, r in index)
    offset = len(header) + table_size
    table = b""
    blobs = b""
    for (p, raw) in index:
        data = files[p]
        table += struct.pack("<I", len(raw)) + raw + struct.pack("<QQ", offset + len(blobs), len(data))
        table += hashlib.md5(data).digest()
        blobs += data
    with open(path, "wb") as fh:
        fh.write(header + table + blobs)


DD_ID = "ww-fixture-dd"
DD_TAGS = {
    "tags": {
        "Colorable": ["textures/objects/furniture/rug_round_A_2x2.png"],
        "Furniture": ["textures/objects/furniture/rug_round_A_2x2.png", "res://packs/ww-fixture-dd/textures/objects/furniture/chair_B1_1x1.png"],
    },
    "sets": {"Tavern set": ["Furniture"]},
}


def build_dd(root: str, name: str = "fixture.dungeondraft_pack") -> str:
    files = {
        f"res://packs/{DD_ID}.json": json.dumps({"name": "WW Fixture DD", "id": DD_ID, "author": "Tester",
                                                  "version": "1"}).encode(),
        f"res://packs/{DD_ID}/data/default.dungeondraft_tags": json.dumps(DD_TAGS).encode(),
        f"res://packs/{DD_ID}/textures/objects/furniture/rug_round_A_2x2.png": _image("png", seed=1),
        f"res://packs/{DD_ID}/textures/objects/furniture/chair_B1_1x1.png": _image("png", seed=2),
        f"res://packs/{DD_ID}/textures/objects/barrels/barrel_1x1.png": _image("png", seed=3),
        f"res://packs/{DD_ID}/textures/portals/door_wood_A_1x1.png": _image("png", seed=4),
        f"res://packs/{DD_ID}/textures/lights/soft_light.png": _image("png", seed=5),
        f"res://packs/{DD_ID}/textures/terrain/grass.png": _image("png", seed=6),
    }
    path = os.path.join(root, name)
    write_pck(path, files)
    return path
