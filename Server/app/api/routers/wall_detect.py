"""POST /wall-detect - OpenCV wall detection on an UPLOADED image (map editor Phase 7).

The play map's "Detect walls" (`POST /map-floors/{id}/detect-walls`) traces a floor's stored
background image. The map editor has no stored image to point at - its picture is whatever the
document renders to right now - so "Detect walls from render" sends a render of the floor here and
gets the same polylines back (in that image's pixel space) to append as wall candidates. Same
pipeline (`services/wall_detect.py`), same "first draft, the DM corrects it" contract: nothing is
written anywhere.
"""
from __future__ import annotations

import os
import tempfile
from typing import Literal

from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from starlette.concurrency import run_in_threadpool

from app.schemas.maps import WallDetectResponse
from app.services.wall_detect import WallDetectUnavailable, detect_walls

router = APIRouter(prefix="/wall-detect", tags=["wall-detect"])

#: A downscaled render is a few MB at most; refuse anything absurd.
MAX_UPLOAD_BYTES = 64 * 1024 * 1024


@router.post("", response_model=WallDetectResponse)
async def detect_walls_in_image(
    file: UploadFile = File(...),
    mode: Literal["painted", "lineart"] = Query("painted"),
    sensitivity: int = Query(50, ge=5, le=95),
):
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if not data:
        raise HTTPException(status_code=422, detail="Empty image")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Image too large")
    fd, path = tempfile.mkstemp(suffix=".png", prefix="ww-wall-detect-")
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        try:
            width, height, polylines = await run_in_threadpool(detect_walls, path, mode, sensitivity)
        except WallDetectUnavailable as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
    finally:
        try:
            os.remove(path)
        except OSError:
            pass
    return WallDetectResponse(image_width=width, image_height=height, polylines=polylines)
