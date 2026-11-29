"""Godot 3 binary Variant reader (`File.store_var`, core/io/marshalls.cpp encode_variant).

Ported from the Phase 0A research parser (importer/wonderdraft/mapfile.py). u32 header: low 16
bits = Variant::Type, bit 16 = ENCODE_FLAG_64 (int/real stored as 64-bit). Strings and pool byte
arrays are padded to 4 bytes. Containers: u32 count (bit 31 = shared flag), then items /
key,value pairs. Objects are encoded with their properties (full-object mode), which is how the
map's rasters arrive as `Image` objects.

Large pools (the 32 MiB rasters) come back as `Raw` holding a MEMORYVIEW into the decompressed
buffer - no copy - so `numpy.frombuffer` can view them in place.

Decoded shapes: Vector2 -> `Vec2(x, y)`, Color -> `Color(r, g, b, a)` (floats 0..1), Rect2 ->
tuple, Object -> `GodotObject(cls, props)`, Dictionary -> dict, Array -> list.
"""
from __future__ import annotations

import struct
from typing import Any, NamedTuple, Optional

TYPES = ["NIL", "BOOL", "INT", "REAL", "STRING", "VECTOR2", "RECT2", "VECTOR3", "TRANSFORM2D",
         "PLANE", "QUAT", "AABB", "BASIS", "TRANSFORM", "COLOR", "NODE_PATH", "RID", "OBJECT",
         "DICTIONARY", "ARRAY", "POOL_BYTE_ARRAY", "POOL_INT_ARRAY", "POOL_REAL_ARRAY",
         "POOL_STRING_ARRAY", "POOL_VECTOR2_ARRAY", "POOL_VECTOR3_ARRAY", "POOL_COLOR_ARRAY"]
FLAG_64 = 1 << 16


class VariantError(ValueError):
    pass


class Vec2(NamedTuple):
    x: float
    y: float


class Color(NamedTuple):
    r: float
    g: float
    b: float
    a: float


class Raw:
    """A pool array kept as bytes: `kind` (POOL_*), `data` (memoryview), `count` (elements)."""

    __slots__ = ("kind", "data", "count")

    def __init__(self, kind: str, data, count: int):
        self.kind, self.data, self.count = kind, data, count

    def floats(self) -> list:
        return list(struct.unpack_from("<%df" % (len(self.data) // 4), self.data))

    def vec2s(self) -> "list[Vec2]":
        f = self.floats()
        return [Vec2(f[i], f[i + 1]) for i in range(0, len(f) - 1, 2)]

    def colors(self) -> "list[Color]":
        f = self.floats()
        return [Color(*f[i:i + 4]) for i in range(0, len(f) - 3, 4)]

    def __repr__(self):
        return f"<{self.kind} x{self.count}>"


class GodotObject:
    __slots__ = ("cls", "props")

    def __init__(self, cls: Optional[str], props: dict):
        self.cls, self.props = cls, props

    def __repr__(self):
        return f"<Object {self.cls}>"


class VariantReader:
    def __init__(self, buf, pos: int = 0):
        self.b = buf
        self.mv = memoryview(buf)
        self.p = pos

    def u32(self) -> int:
        v = struct.unpack_from("<I", self.b, self.p)[0]
        self.p += 4
        return v

    def f32(self, n: int = 1):
        v = struct.unpack_from("<%df" % n, self.b, self.p)
        self.p += 4 * n
        return v if n > 1 else v[0]

    def string(self) -> str:
        n = self.u32()
        s = bytes(self.mv[self.p:self.p + n]).decode("utf-8", "replace")
        self.p += n + ((4 - n % 4) % 4)
        return s

    def _pool(self, kind: str, width: int, pad: bool = False) -> Raw:
        n = self.u32()
        size = width * n
        if self.p + size > len(self.b):
            raise VariantError(f"{kind} of {n} runs past the end of the file")
        data = self.mv[self.p:self.p + size]
        self.p += size + (((4 - size % 4) % 4) if pad else 0)
        return Raw(kind, data, n)

    def read(self) -> Any:
        head = self.u32()
        t, flags = head & 0xFFFF, head & 0xFFFF0000
        if t >= len(TYPES):
            raise VariantError(f"unknown Variant type {t} at offset {self.p - 4}")
        name = TYPES[t]
        if name == "NIL":
            return None
        if name == "BOOL":
            return bool(self.u32())
        if name == "INT":
            if flags & FLAG_64:
                v = struct.unpack_from("<q", self.b, self.p)[0]
                self.p += 8
            else:
                v = struct.unpack_from("<i", self.b, self.p)[0]
                self.p += 4
            return v
        if name == "REAL":
            if flags & FLAG_64:
                v = struct.unpack_from("<d", self.b, self.p)[0]
                self.p += 8
                return v
            return self.f32()
        if name == "STRING":
            return self.string()
        if name == "VECTOR2":
            return Vec2(*self.f32(2))
        if name == "RECT2":
            return tuple(self.f32(4))
        if name == "VECTOR3":
            return tuple(self.f32(3))
        if name == "TRANSFORM2D":
            return tuple(self.f32(6))
        if name in ("PLANE", "QUAT"):
            return tuple(self.f32(4))
        if name == "AABB":
            return tuple(self.f32(6))
        if name == "BASIS":
            return tuple(self.f32(9))
        if name == "TRANSFORM":
            return tuple(self.f32(12))
        if name == "COLOR":
            return Color(*self.f32(4))
        if name == "NODE_PATH":
            raise VariantError("NODE_PATH not expected in a map file")
        if name == "RID":
            return None
        if name == "OBJECT":
            cls = self.string()
            if not cls:
                return GodotObject(None, {})
            props = {}
            for _ in range(self.u32()):
                k = self.string()
                props[k] = self.read()
            return GodotObject(cls, props)
        if name == "DICTIONARY":
            n = self.u32() & 0x7FFFFFFF
            d = {}
            for _ in range(n):
                k = self.read()
                if not isinstance(k, (str, int, float, bool)) and k is not None:
                    k = repr(k)
                d[k] = self.read()
            return d
        if name == "ARRAY":
            n = self.u32() & 0x7FFFFFFF
            return [self.read() for _ in range(n)]
        if name == "POOL_BYTE_ARRAY":
            return self._pool(name, 1, pad=True)
        if name in ("POOL_INT_ARRAY", "POOL_REAL_ARRAY"):
            return self._pool(name, 4)
        if name == "POOL_STRING_ARRAY":
            return [self.string() for _ in range(self.u32())]
        if name == "POOL_VECTOR2_ARRAY":
            return self._pool(name, 8)
        if name == "POOL_VECTOR3_ARRAY":
            return self._pool(name, 12)
        if name == "POOL_COLOR_ARRAY":
            return self._pool(name, 16)
        raise VariantError(f"unhandled Variant type {name}")


def read_store_var(data) -> "tuple[Any, dict]":
    """`File.store_var` payload: u32 byte length, then one Variant."""
    if len(data) < 8:
        raise VariantError("payload too short")
    (length,) = struct.unpack_from("<I", data, 0)
    r = VariantReader(data, 4)
    root = r.read()
    return root, {"store_var_length": length, "variant_end": r.p, "leftover": len(data) - r.p}


def image_of(node: Any) -> "Optional[tuple[int, int, str, memoryview]]":
    """(width, height, format, bytes) of a Godot Image object, or None."""
    if not isinstance(node, GodotObject) or node.cls != "Image":
        return None
    d = node.props.get("data") or {}
    raw = d.get("data")
    if not isinstance(raw, Raw):
        return None
    return int(d.get("width") or 0), int(d.get("height") or 0), str(d.get("format") or ""), raw.data
