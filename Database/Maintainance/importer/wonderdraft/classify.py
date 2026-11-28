"""Steps 6 + 7: classify every pack entry and tag the images (Plan/05 §4.2).

Two outputs per entry:

* ``entry_type(path)`` - what the bytes *are* (image container, script, shader, font, ...).
  Non-image types are "non-image by design" in the report.
* ``classify_image(path)`` - for image entries: kind / category / set / tags / paintable /
  custom_colours, from the folder table in Plan/05 §4.2 plus the set's
  ``.wonderdraft_symbols`` file (its ``draw_mode`` is Wonderdraft's own paintable flag).
"""
from __future__ import annotations

import json
import os
import re
from typing import Dict, Optional, Tuple

# ----------------------------------------------------------------------------- entry types

NON_IMAGE_TYPES = {
    ".gdc": "script (compiled GDScript, GDSC)",
    ".remap": "remap (points a source path at its exported resource)",
    ".import": "import metadata (Godot ConfigFile)",
    ".res": "resource (binary RSRC: scene / theme / stylebox / font settings)",
    ".shader": "shader (Godot shading language source)",
    ".material": "material (text resource)",
    ".ttf": "font (TrueType)",
    ".otf": "font (OpenType)",
    ".sample": "audio (imported WAV sample)",
    ".csv": "data (name-generator CSV)",
    ".pem": "certificate bundle (CA certs for HTTPS)",
    ".binary": "project settings (ECFG)",
    ".wonderdraft_theme": "Wonderdraft theme (JSON)",
}
SPECIAL_NAMES = {
    ".wonderdraft_symbols": "symbol-set metadata (JSON: name, radius, offset, draw_mode)",
    ".wonderdraft_9patch": "9-patch metadata (JSON: name, margins)",
}
IMAGE_EXTS = {".wonderdraft_image": "wonderdraft_image", ".stex": "stex", ".png": "png"}


def entry_type(rel: str) -> Tuple[str, str]:
    """Return (group, description). group is 'image:<container>' or the non-image key."""
    base = rel.rsplit("/", 1)[-1]
    if base in SPECIAL_NAMES:
        return base.lstrip("."), SPECIAL_NAMES[base]
    ext = os.path.splitext(base)[1].lower()
    if ext in IMAGE_EXTS:
        return "image:" + IMAGE_EXTS[ext], "image"
    if ext in NON_IMAGE_TYPES:
        return ext.lstrip("."), NON_IMAGE_TYPES[ext]
    return "unknown", f"unrecognised extension {ext!r}"


def non_image_category(rel: str, group: str) -> str:
    """Report bucket for a non-image entry: the folder it lives in, coarsely."""
    top = rel.split("/", 1)[0]
    if group in ("wonderdraft_symbols", "wonderdraft_9patch"):
        return "asset metadata"
    if group == "import":
        return "import metadata"
    if group == "remap":
        return "remaps"
    if group == "gdc":
        return "scripts"
    if group == "shader":
        return "shaders"
    if group in ("ttf", "otf"):
        return "fonts"
    if group == "res":
        return "scenes" if top == "scenes" else "resources"
    if group == "sample":
        return "audio"
    if group == "wonderdraft_theme":
        return "themes"
    return "other data"


# ----------------------------------------------------------------------------- symbol metadata

def load_lenient_json(text: str):
    """The pack's JSON has tabs and the odd trailing comma; Godot's parser tolerates both."""
    text = re.sub(r",\s*([}\]])", r"\1", text)
    return json.loads(text)


def set_metadata(meta_text: Optional[str]) -> Tuple[Optional[dict], Dict[str, dict]]:
    """Split a .wonderdraft_symbols file into (whole-set meta, per-file meta).

    Two shapes exist: one object for the whole set ({"name":..., "draw_mode":...}), or an
    object keyed by image file stem.
    """
    if not meta_text:
        return None, {}
    data = load_lenient_json(meta_text)
    if isinstance(data, dict) and "name" in data and not isinstance(data["name"], dict):
        return data, {}
    if isinstance(data, dict):
        return None, {k: v for k, v in data.items() if isinstance(v, dict)}
    return None, {}


# ----------------------------------------------------------------------------- tags

_TOKEN_FIX = {
    "hiils": "hills", "tansparent": "transparent", "color": "colored", "colour": "colored",
    "comics": "comic", "monocolor": "mono", "hd": "hd",
}
STYLE_TOKENS = {
    "inked", "penned", "penciled", "brushed", "hatch", "playful", "toon", "hd", "line",
    "paper", "sketch", "comic", "swirl", "fluffy", "colored", "mono", "paintable", "leafy",
    "modern", "sci-fi", "opaque", "transparent", "vignette",
}


def tokens(name: str) -> list:
    raw = re.split(r"[\s_]+", name.lower().strip("~_ "))
    out = []
    for t in raw:
        if not t or t.isdigit():
            continue
        t = _TOKEN_FIX.get(t, t)
        if t not in out:
            out.append(t)
    return out


def _stem(rel: str) -> str:
    return os.path.splitext(rel.rsplit("/", 1)[-1])[0]


# ----------------------------------------------------------------------------- classification

def classify_image(rel: str, source_rel: Optional[str] = None) -> dict:
    """Classify an image entry. ``source_rel`` is the resolved source path for a stex."""
    p = (source_rel or rel).split("/")
    stem = _stem(source_rel or rel)
    c = {"kind": "unclassified", "category": "unclassified", "set": None, "tags": [],
         "paintable": False, "custom_colours": False, "draw_mode": None}

    def stamp(category, set_name, extra=()):
        c.update(kind="stamp", category=category, set=set_name)
        c["tags"] = list(dict.fromkeys(list(extra) + tokens(set_name)))

    if p[0] == "sprites" and len(p) >= 3:
        group, set_name = p[1], p[2]
        if group == "mountains":
            stamp("mountains", set_name, ["mountains"] + (["clouds"] if "clouds" in set_name else []))
        elif group == "trees":
            stamp("trees", set_name, ["trees"])
            c["paintable"] = True  # tinted through its colour mask
        elif group == "symbols":
            stamp("symbols", set_name, ["symbols"])
    elif p[0] == "textures" and len(p) >= 2:
        group = p[1]
        if group == "trees" and len(p) >= 3:
            c.update(kind="colour_mask", category="trees", set=p[2])
            c["tags"] = ["trees", "mask"] + tokens(p[2])
            c["paintable"] = True
        elif group in ("ground", "water"):
            c.update(kind="texture", category=group, set=group)
            c["tags"] = ["material", group] + tokens(stem)
        elif group == "paths":
            c.update(kind="path_style", category="paths", set="paths")
            c["tags"] = ["path"] + [t for t in tokens(stem) if t != "path"]
        elif group == "borders":
            c.update(kind="region_border", category="borders", set="borders")
            c["tags"] = ["border", "region"] + [t for t in tokens(stem) if t != "border"]
        elif group == "frames":
            c.update(kind="frame_9patch", category="frames", set="frames")
            c["tags"] = ["frame", "9patch"] + tokens(stem)
        elif group == "boxes":
            c.update(kind="box_9patch", category="boxes", set="boxes")
            c["tags"] = ["box", "9patch"] + tokens(stem)
        elif group == "patterns":
            c.update(kind="coastline_pattern", category="patterns", set="patterns")
            c["tags"] = ["coastline", "water"] + tokens(stem)
        else:  # textures/lines, noise, rivers: engine-internal textures
            c.update(kind="engine_texture", category="engine textures", set=group)
            c["tags"] = ["internal", group] + tokens(stem)
    elif p[0] == "packs" and len(p) >= 5 and p[2] == "sprites":
        pack, group, set_name = p[1], p[3], p[4]
        stamp(pack, set_name, ["pack", group])
    elif p[0] == "brushes":
        c.update(kind="brush", category="brushes", set="brushes")
        c["tags"] = ["brush"] + tokens(stem)
    elif p[0] in ("icons", "cursors"):
        c.update(kind="ui", category="ui " + p[0], set=p[0])
        c["tags"] = ["ui", p[0][:-1]] + tokens(stem)
    elif len(p) == 1:  # splash.png, wonderdraft_icon*.png
        c.update(kind="ui", category="ui branding", set="branding")
        c["tags"] = ["ui", "branding"] + tokens(stem)
    # Set-name fallback (Plan/05 §4.2). Wonderdraft's own per-file flag (draw_mode) replaces
    # this in apply_draw_mode whenever the set's .wonderdraft_symbols gives one.
    set_l = (c["set"] or "").lower()
    if "paintable" in set_l or "custom_colo" in set_l or "sample_colo" in set_l:
        c["paintable"] = True
    if "custom_colo" in set_l:
        c["custom_colours"] = True
    if c["category"] != "unclassified" and c["category"] not in c["tags"]:
        c["tags"].append(c["category"].lower())
    return c


def apply_draw_mode(c: dict, draw_mode: Optional[str]) -> None:
    """Fold a .wonderdraft_symbols draw_mode into the flags.

    normal          -> drawn as-is
    custom_colors   -> red/green/blue-keyed regions recoloured by the user (custom_colors.shader)
    custom_colors_2 -> the newer variant (custom_colors_2.shader)
    sample_color    -> tinted from a sampled colour
    """
    if not draw_mode:
        return
    c["draw_mode"] = draw_mode
    # Wonderdraft's own per-file flag beats the set-name guess made in classify_image:
    # e.g. three files in wall_stone_paintable are 'normal', and the '*_paintable' sets are
    # sample_color (tinted), not custom_colors (recoloured regions).
    c["custom_colours"] = draw_mode.startswith("custom_colors")
    c["paintable"] = draw_mode != "normal" or c["kind"] == "colour_mask" or c["category"] == "trees"
    tag = draw_mode.replace("custom_colors", "custom_colours")
    if tag not in c["tags"]:
        c["tags"].append(tag)


def mask_partner(rel: str) -> Optional[str]:
    """sprites/trees/<set>/<f> <-> textures/trees/<set>/<f>."""
    if rel.startswith("sprites/trees/"):
        return "textures/trees/" + rel[len("sprites/trees/"):]
    if rel.startswith("textures/trees/"):
        return "sprites/trees/" + rel[len("textures/trees/"):]
    return None
