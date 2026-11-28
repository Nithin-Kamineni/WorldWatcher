"""Read a ``.wonderdraft_map`` (research parser, Phase 0A; the real import is Phase 8).

    .wonderdraft_map = GCPF (FileAccessCompressed, FastLZ, 4 KiB blocks)  -> gcpf.py
      └ decompressed = File.store_var(): u32 byte length + one binary Variant
          └ Variant = Dictionary (Godot 3 marshalls.cpp encode_variant)

Variant encoding (Godot 3.0 core/io/marshalls.cpp): u32 header, low 16 bits = Variant::Type,
bit 16 = ENCODE_FLAG_64 (int/real stored as 64-bit). Strings and pool byte arrays are padded
to 4 bytes. Containers: u32 count (bit 31 = shared flag), then items / key,value pairs.

    python -m importer.wonderdraft.mapfile <file.wonderdraft_map> [--out dir]

writes <name>.structure.txt (the tree with every large array summarised) and
<name>.summary.json, and any PNG/WebP blobs it finds to <name>_blobs/.
"""
from __future__ import annotations

import argparse
import json
import os
import struct
import sys
from typing import Any

from .gcpf import read_gcpf

TYPES = ["NIL", "BOOL", "INT", "REAL", "STRING", "VECTOR2", "RECT2", "VECTOR3", "TRANSFORM2D",
         "PLANE", "QUAT", "AABB", "BASIS", "TRANSFORM", "COLOR", "NODE_PATH", "RID", "OBJECT",
         "DICTIONARY", "ARRAY", "POOL_BYTE_ARRAY", "POOL_INT_ARRAY", "POOL_REAL_ARRAY",
         "POOL_STRING_ARRAY", "POOL_VECTOR2_ARRAY", "POOL_VECTOR3_ARRAY", "POOL_COLOR_ARRAY"]
FLAG_64 = 1 << 16


class Raw:
    """A large binary value kept out of the tree: type + length + the bytes."""

    def __init__(self, kind: str, data: bytes, count: int):
        self.kind, self.data, self.count = kind, data, count

    def __repr__(self):
        return f"<{self.kind} x{self.count}, {len(self.data)} bytes>"


class Obj:
    def __init__(self, cls: str, props: dict):
        self.cls, self.props = cls, props


class VariantReader:
    def __init__(self, buf: bytes, pos: int = 0):
        self.b, self.p = buf, pos

    def u32(self) -> int:
        v = struct.unpack_from("<I", self.b, self.p)[0]
        self.p += 4
        return v

    def f32(self, n=1):
        v = struct.unpack_from("<%df" % n, self.b, self.p)
        self.p += 4 * n
        return v if n > 1 else v[0]

    def string(self) -> str:
        n = self.u32()
        s = self.b[self.p:self.p + n].decode("utf-8", "replace")
        self.p += n + ((4 - n % 4) % 4)
        return s

    def read(self) -> Any:
        head = self.u32()
        t, flags = head & 0xFFFF, head & 0xFFFF0000
        name = TYPES[t] if t < len(TYPES) else f"?{t}"
        if name == "NIL":
            return None
        if name == "BOOL":
            return bool(self.u32())
        if name == "INT":
            if flags & FLAG_64:
                v = struct.unpack_from("<q", self.b, self.p)[0]; self.p += 8
            else:
                v = struct.unpack_from("<i", self.b, self.p)[0]; self.p += 4
            return v
        if name == "REAL":
            if flags & FLAG_64:
                v = struct.unpack_from("<d", self.b, self.p)[0]; self.p += 8
            else:
                v = self.f32()
            return v
        if name == "STRING":
            return self.string()
        if name == "VECTOR2":
            return {"$v2": list(self.f32(2))}
        if name == "RECT2":
            return {"$rect2": list(self.f32(4))}
        if name == "VECTOR3":
            return {"$v3": list(self.f32(3))}
        if name == "TRANSFORM2D":
            return {"$xform2d": list(self.f32(6))}
        if name in ("PLANE", "QUAT"):
            return {"$" + name.lower(): list(self.f32(4))}
        if name == "AABB":
            return {"$aabb": list(self.f32(6))}
        if name == "BASIS":
            return {"$basis": list(self.f32(9))}
        if name == "TRANSFORM":
            return {"$xform": list(self.f32(12))}
        if name == "COLOR":
            return {"$color": [round(x, 6) for x in self.f32(4)]}
        if name == "NODE_PATH":
            raise ValueError("NODE_PATH not expected in a map file")
        if name == "OBJECT":
            # 3.0 with full objects: class name, prop count, (name, value)*; null object = empty name
            cls = self.string()
            if not cls:
                return {"$object": None}
            props = {}
            for _ in range(self.u32()):
                k = self.string()
                props[k] = self.read()
            return {"$object": cls, "props": props}
        if name == "DICTIONARY":
            n = self.u32() & 0x7FFFFFFF
            d = {}
            for _ in range(n):
                k = self.read()
                d[k if isinstance(k, (str, int, float, bool)) or k is None else json.dumps(k)] = self.read()
            return d
        if name == "ARRAY":
            n = self.u32() & 0x7FFFFFFF
            return [self.read() for _ in range(n)]
        if name == "POOL_BYTE_ARRAY":
            n = self.u32()
            data = self.b[self.p:self.p + n]
            self.p += n + ((4 - n % 4) % 4)
            return Raw(name, data, n)
        if name in ("POOL_INT_ARRAY", "POOL_REAL_ARRAY"):
            n = self.u32()
            data = self.b[self.p:self.p + 4 * n]
            self.p += 4 * n
            return Raw(name, data, n)
        if name == "POOL_STRING_ARRAY":
            return [self.string() for _ in range(self.u32())]
        if name in ("POOL_VECTOR2_ARRAY", "POOL_VECTOR3_ARRAY", "POOL_COLOR_ARRAY"):
            n = self.u32()
            w = {"POOL_VECTOR2_ARRAY": 8, "POOL_VECTOR3_ARRAY": 12, "POOL_COLOR_ARRAY": 16}[name]
            data = self.b[self.p:self.p + w * n]
            self.p += w * n
            return Raw(name, data, n)
        raise ValueError(f"unknown Variant type {t} at offset {self.p - 4}")


def load_map(path: str) -> "tuple[dict, Any]":
    with open(path, "rb") as f:
        raw = f.read()
    info, data = read_gcpf(raw)
    (length,) = struct.unpack_from("<I", data, 0)
    r = VariantReader(data, 4)
    root = r.read()
    info.update(store_var_length=length, variant_end=r.p, leftover=len(data) - r.p)
    return info, root


# ---------------------------------------------------------------------------- dumping

def sniff_blob(b: bytes) -> str:
    if b[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        return "webp"
    if b[:4] == b"GCPF":
        return "gcpf"
    return "raw"


def dump(node: Any, out: list, indent: int = 0, key: str = "", max_items: int = 6, blobs: list = None,
         path: str = "") -> None:
    pad = "  " * indent
    label = f"{key}: " if key != "" else ""
    if isinstance(node, Raw):
        extra = ""
        if node.kind == "POOL_BYTE_ARRAY":
            s = sniff_blob(node.data)
            extra = f" [{s}]"
            if blobs is not None:
                blobs.append((path, node))
            if s == "png":
                w, h = struct.unpack_from(">II", node.data, 16)
                extra += f" {w}x{h}"
        elif node.kind == "POOL_VECTOR2_ARRAY" and node.count:
            pts = struct.unpack_from("<%df" % min(node.count * 2, 6), node.data)
            extra = f" first {[round(x, 1) for x in pts]}"
        out.append(f"{pad}{label}{node!r}{extra}")
    elif isinstance(node, dict) and not any(k.startswith("$") for k in node if isinstance(k, str)):
        out.append(f"{pad}{label}{{dict, {len(node)} keys}}")
        for i, (k, v) in enumerate(node.items()):
            if i >= max_items * 8 and indent > 1:
                out.append(f"{pad}  … {len(node) - i} more keys")
                break
            dump(v, out, indent + 1, str(k), max_items, blobs, f"{path}/{k}")
    elif isinstance(node, list):
        out.append(f"{pad}{label}[array, {len(node)} items]")
        for i, v in enumerate(node[:max_items]):
            dump(v, out, indent + 1, f"[{i}]", max_items, blobs, f"{path}[{i}]")
        if len(node) > max_items:
            # still collect blobs from the rest
            if blobs is not None:
                for i, v in enumerate(node[max_items:], max_items):
                    _collect(v, blobs, f"{path}[{i}]")
            out.append(f"{pad}  … {len(node) - max_items} more")
    else:
        s = json.dumps(to_jsonable(node), ensure_ascii=False)[:300] if not isinstance(node, str) else json.dumps(node[:120], ensure_ascii=False)
        out.append(f"{pad}{label}{s}")


def _collect(node, blobs, path):
    if isinstance(node, Raw) and node.kind == "POOL_BYTE_ARRAY":
        blobs.append((path, node))
    elif isinstance(node, dict):
        for k, v in node.items():
            _collect(v, blobs, f"{path}/{k}")
    elif isinstance(node, list):
        for i, v in enumerate(node):
            _collect(v, blobs, f"{path}[{i}]")


def to_jsonable(node: Any, depth: int = 0) -> Any:
    if isinstance(node, Raw):
        return {"$raw": node.kind, "count": node.count, "bytes": len(node.data), "sniff": sniff_blob(node.data)}
    if isinstance(node, dict):
        return {str(k): to_jsonable(v, depth + 1) for k, v in node.items()}
    if isinstance(node, list):
        return [to_jsonable(v, depth + 1) for v in node]
    return node


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("map")
    ap.add_argument("--out", default=None)
    ap.add_argument("--max-items", type=int, default=6)
    a = ap.parse_args(argv)
    out_dir = a.out or os.path.dirname(os.path.abspath(a.map))
    name = os.path.splitext(os.path.basename(a.map))[0]
    info, root = load_map(a.map)
    lines = [f"# {a.map}", f"# container: {json.dumps(info)}", ""]
    blobs: list = []
    dump(root, lines, 0, "", a.max_items, blobs, "")
    with open(os.path.join(out_dir, name + ".structure.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    blob_dir = os.path.join(out_dir, name + "_blobs")
    if blobs:
        os.makedirs(blob_dir, exist_ok=True)
    index = []
    for i, (p, raw) in enumerate(blobs):
        kind = sniff_blob(raw.data)
        fn = f"{i:04d}_{p.strip('/').replace('/', '.').replace('[', '_').replace(']', '')[:80]}.{ 'png' if kind == 'png' else 'webp' if kind == 'webp' else 'bin'}"
        with open(os.path.join(blob_dir, fn), "wb") as f:
            f.write(raw.data)
        index.append({"path": p, "file": fn, "bytes": len(raw.data), "sniff": kind})
    with open(os.path.join(out_dir, name + ".summary.json"), "w", encoding="utf-8") as f:
        json.dump({"container": info, "blobs": index, "tree": to_jsonable(root)}, f, indent=1, ensure_ascii=False)
    rasters = export_images(root, os.path.join(out_dir, name + "_rasters"))
    with open(os.path.join(out_dir, name + ".rasters.json"), "w", encoding="utf-8") as f:
        json.dump(rasters, f, indent=1)
    print(f"{a.map}: {info}; {len(blobs)} loose byte blobs; {len(rasters)} Image rasters")
    return 0


def find_images(node: Any, path: str = ""):
    """Yield (path, width, height, format, bytes) for every embedded Godot Image object."""
    if isinstance(node, dict):
        if node.get("$object") == "Image":
            d = node["props"].get("data") or {}
            raw = d.get("data")
            yield path, d.get("width"), d.get("height"), d.get("format"), d.get("mipmaps"), raw.data if isinstance(raw, Raw) else b""
            return
        for k, v in node.items():
            yield from find_images(v, f"{path}/{k}")
    elif isinstance(node, list):
        for i, v in enumerate(node):
            yield from find_images(v, f"{path}[{i}]")


def export_images(root: Any, out_dir: str, preview: int = 1024) -> list:
    """Save each Image raster as a full PNG plus a per-channel preview, with channel stats."""
    from PIL import Image

    from .stex import decode_raw
    os.makedirs(out_dir, exist_ok=True)
    out = []
    for path, w, h, fmt, mips, data in find_images(root):
        name = path.strip("/").replace("/", ".") or "root"
        row = {"path": path, "width": w, "height": h, "format": fmt, "mipmaps": mips, "bytes": len(data)}
        try:
            img = decode_raw(fmt, data, w, h)
        except Exception as exc:  # noqa: BLE001
            row["error"] = str(exc)
            out.append(row)
            continue
        img.save(os.path.join(out_dir, name + ".png"))
        stats = {}
        for band in img.getbands():
            ch = img.getchannel(band)
            hist = ch.histogram()
            nz = [i for i, c in enumerate(hist) if c]
            stats[band] = {"min": nz[0], "max": nz[-1], "distinct": len(nz),
                           "zero_share": round(hist[0] / (w * h), 4),
                           "full_share": round(hist[255] / (w * h), 4),
                           "top_values": sorted(((c, i) for i, c in enumerate(hist) if c), reverse=True)[:5]}
            small = ch.copy()
            small.thumbnail((preview, preview))
            small.save(os.path.join(out_dir, f"{name}.{band}.preview.png"))
        row["channels"] = stats
        out.append(row)
    return out


if __name__ == "__main__":
    sys.exit(main())
