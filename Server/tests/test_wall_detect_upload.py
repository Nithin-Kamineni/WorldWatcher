"""POST /wall-detect: OpenCV wall detection on an uploaded render (map editor Phase 7)."""
import cv2
import numpy as np


def _room_png() -> bytes:
    # A light floor with a dark-ink room outline: what "lineart" mode is for.
    img = np.full((600, 800, 3), 235, np.uint8)
    cv2.rectangle(img, (150, 120), (650, 480), (20, 20, 20), 8)
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


async def test_detects_a_room_in_an_uploaded_image(client, ok):
    res = await ok(
        await client.post(
            "/wall-detect",
            files={"file": ("render.png", _room_png(), "image/png")},
            params={"mode": "lineart", "sensitivity": 50},
        )
    )
    assert res["image_width"] == 800 and res["image_height"] == 600
    assert res["polylines"], "the room outline should trace"
    xs = [v for pl in res["polylines"] for v in pl[0::2]]
    ys = [v for pl in res["polylines"] for v in pl[1::2]]
    # The traced outline sits on the drawn rectangle (within the stroke width).
    assert min(xs) >= 130 and max(xs) <= 670
    assert min(ys) >= 100 and max(ys) <= 500


async def test_rejects_garbage_and_bad_args(client):
    bad = await client.post("/wall-detect", files={"file": ("x.png", b"not an image", "image/png")})
    assert bad.status_code == 422
    empty = await client.post("/wall-detect", files={"file": ("x.png", b"", "image/png")})
    assert empty.status_code == 422
    sens = await client.post("/wall-detect", files={"file": ("r.png", _room_png(), "image/png")}, params={"sensitivity": 999})
    assert sens.status_code == 422
