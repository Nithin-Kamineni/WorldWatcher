"""services/png_encode.py: the multi-core PNG encoder must decode to exactly the input pixels."""
import os
import threading
import zlib

import cv2
import numpy as np
import pytest

from app.services import png_encode


def _image(h, w, c, seed=0):
    rng = np.random.default_rng(seed)
    base = cv2.resize(rng.integers(0, 256, (16, 16, c), dtype=np.uint8), (w, h), interpolation=cv2.INTER_CUBIC)
    return np.ascontiguousarray(base.reshape(h, w, c) + rng.integers(0, 8, (h, w, c), dtype=np.uint8))


def test_adler32_combine_matches_zlib():
    for a, b in ((b"", b"x"), (b"hello", b""), (os.urandom(70000), os.urandom(123457)), (b"\xff" * 99999, b"\xfe" * 65521)):
        assert png_encode.adler32_combine(zlib.adler32(a), zlib.adler32(b), len(b)) == zlib.adler32(a + b)


@pytest.mark.parametrize("channels", [3, 4])
@pytest.mark.parametrize("h,w,strip", [(1, 1, 256), (257, 300, 256), (1000, 513, 64), (64, 64, 64)])
def test_round_trip_bgr(channels, h, w, strip):
    img = _image(h, w, channels)
    png = png_encode.encode_png(img, bgr=True, strip_rows=strip, workers=4)
    decoded = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_UNCHANGED)
    if decoded.ndim == 2:
        decoded = decoded[..., None]
    assert decoded.shape == img.shape
    assert np.array_equal(decoded, img)  # cv2 decodes to BGR[A], the same order we passed


def test_rgb_input_and_pillow_agrees():
    from PIL import Image
    import io

    img = _image(300, 200, 4, seed=3)
    png = png_encode.encode_png(img, bgr=False, strip_rows=37)
    with Image.open(io.BytesIO(png)) as im:
        im.load()  # a second, independent decoder (verifies CRCs and the Adler-32 trailer)
        assert im.mode == "RGBA"
        assert np.array_equal(np.asarray(im), img)


def test_cancel_and_bad_input():
    ev = threading.Event()
    ev.set()
    with pytest.raises(png_encode.Cancelled):
        png_encode.encode_png(_image(512, 64, 3), cancel=ev)
    with pytest.raises(ValueError):
        png_encode.encode_png(np.zeros((4, 4), np.uint8))
