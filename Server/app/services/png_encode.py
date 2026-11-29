"""Multi-core PNG encoder for big export images (Plan/04 §4.4: "PNG encode ... multi-core").

`cv2.imencode('.png')` runs zlib on one core: 6 s for a textured 8K map at level 1, the
largest single stage of an export. A PNG's pixels are ONE zlib stream, but deflate can be
split the way pigz does it: each horizontal strip is filtered and raw-deflated on its own
thread, every strip but the last ends in a SYNC_FLUSH (byte-aligned, not final), and the
pieces concatenate into one valid stream. The zlib trailer is the Adler-32 of all the
filtered bytes, combined from the per-strip checksums. zlib and numpy release the GIL, so
the strips really run in parallel (0.8 s for the same 8K image on 16 threads).

Same choices as OpenCV's encoder (Sub filter, Z_RLE, level 1), so the file is the same size
to within 1%; the pixels are identical (pinned by tests/test_png_encode.py).
"""
from __future__ import annotations

import os
import struct
import threading
import zlib
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

import numpy as np

#: Rows per strip. 256 rows of an 8K RGB image = 6 MB of input per task, so an 8K image is
#: 32 tasks: enough to keep 16 threads busy, few enough that the SYNC_FLUSH overhead is nil.
STRIP_ROWS = 256
_ADLER_BASE = 65521


class Cancelled(Exception):
    pass


def adler32_combine(adler1: int, adler2: int, len2: int) -> int:
    """zlib's adler32_combine (Python's zlib does not expose it): the Adler-32 of A+B from
    adler(A), adler(B) and len(B)."""
    rem = len2 % _ADLER_BASE
    sum1 = adler1 & 0xFFFF
    sum2 = (rem * sum1) % _ADLER_BASE
    sum1 = (sum1 + (adler2 & 0xFFFF) + _ADLER_BASE - 1) % _ADLER_BASE
    sum2 = (sum2 + ((adler1 >> 16) & 0xFFFF) + ((adler2 >> 16) & 0xFFFF) + _ADLER_BASE - rem) % _ADLER_BASE
    return sum1 | (sum2 << 16)


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(data, zlib.crc32(tag)))


def encode_png(
    img: np.ndarray,
    *,
    bgr: bool = True,
    level: int = 1,
    strip_rows: int = STRIP_ROWS,
    workers: Optional[int] = None,
    cancel: Optional[threading.Event] = None,
) -> bytes:
    """PNG bytes of `img` (H x W x 3 or H x W x 4, uint8). `bgr`: the channels are OpenCV's
    BGR[A] order (swapped to RGB[A] strip by strip); False means they are already RGB[A].
    Raises `Cancelled` if `cancel` gets set."""
    if img.dtype != np.uint8 or img.ndim != 3 or img.shape[2] not in (3, 4):
        raise ValueError(f"expected H x W x 3|4 uint8, got {img.shape} {img.dtype}")
    height, width, channels = img.shape
    starts = list(range(0, height, strip_rows))
    swap = [2, 1, 0] if channels == 3 else [2, 1, 0, 3]

    def strip(i: int) -> tuple[bytes, int, int]:
        if cancel is not None and cancel.is_set():
            raise Cancelled()
        y0 = starts[i]
        src = img[y0 : y0 + strip_rows]
        if bgr:
            src = src[..., swap]  # a copy, in RGB[A] order
        rows = src.shape[0]
        out = np.empty((rows, 1 + width * channels), np.uint8)
        out[:, 0] = 1  # filter type Sub: each byte minus the same channel of the pixel to its left
        body = out[:, 1:].reshape(rows, width, channels)
        body[:, 0] = src[:, 0]
        np.subtract(src[:, 1:], src[:, :-1], out=body[:, 1:])  # uint8: wraps mod 256, as PNG wants
        raw = out.reshape(-1)
        comp = zlib.compressobj(level, zlib.DEFLATED, -15, 9, zlib.Z_RLE)
        last = i == len(starts) - 1
        data = comp.compress(raw) + comp.flush(zlib.Z_FINISH if last else zlib.Z_SYNC_FLUSH)
        return data, zlib.adler32(raw), raw.size

    n = workers or min(16, os.cpu_count() or 4)
    with ThreadPoolExecutor(max_workers=max(1, min(n, len(starts)))) as pool:
        parts = list(pool.map(strip, range(len(starts))))
    adler = 1
    for _, a, size in parts:
        adler = adler32_combine(adler, a, size)
    # 0x78 0x01: deflate, 32 KB window, "fastest" level hint (the hint does not affect decoding).
    idat = b"".join([b"\x78\x01", *(p[0] for p in parts), struct.pack(">I", adler)])
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6 if channels == 4 else 2, 0, 0, 0)
    return b"".join([b"\x89PNG\r\n\x1a\n", _png_chunk(b"IHDR", ihdr), _png_chunk(b"IDAT", idat), _png_chunk(b"IEND", b"")])
