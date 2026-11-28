"""map floors: pin the background fit of floors saved at 90/270 (checklist F1.8)

Revision ID: d2a7f4c9e1b3
Revises: c6f1a3e8b2d4
Create Date: 2026-11-27 00:00:00.000000

The client used to contain-fit a floor's background image with its sides swapped
at 90/270, i.e. at a different SCALE per rotation. Tokens, shapes and the grid
live in raw stage pixels inside the same rotating Konva Group, so turning a
floor rescaled the image under them and every token slid off its spot.

The client now fits the UNROTATED image at every rotation. For a floor that is
stored at 90/270 that would change the scale its contents were placed against,
so this pins that older scale in raw_data.authoredStage.fitScale, which the
client honours (utils/mapFit.ts computeBackgroundFit). Nothing moves on screen
for those floors, and from now on rotating them moves nothing either.

fitScale lives INSIDE authoredStage because the client rewrites floor raw_data
on every fog / initiative save and authoredStage is always carried along.

A floor whose background file cannot be read is skipped with a warning: it then
falls under the new rule, which is the right answer if its tokens were placed
while it was at 0 degrees.
"""
from __future__ import annotations

import json
import os
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "d2a7f4c9e1b3"
down_revision: Union[str, Sequence[str], None] = "c6f1a3e8b2d4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _image_size(path: str) -> tuple[int, int] | None:
    """(width, height) of an image file, via OpenCV (already a server dependency) or Pillow."""
    try:
        import cv2  # noqa: PLC0415

        img = cv2.imread(path, cv2.IMREAD_UNCHANGED)
        if img is not None:
            return int(img.shape[1]), int(img.shape[0])
    except ImportError:
        pass
    try:
        from PIL import Image  # noqa: PLC0415

        with Image.open(path) as img:
            return img.size
    except Exception:  # noqa: BLE001 - any failure means "unknown size", handled by the caller
        return None


def upgrade() -> None:
    from app.core.config import settings  # noqa: PLC0415

    bind = op.get_bind()
    floors = bind.execute(sa.text("""
        SELECT f.id, f.rotation, f.raw_data->'authoredStage' AS stage, a.storage_path
        FROM map_floors f JOIN assets a ON a.id = f.background_asset_id
        WHERE f.rotation IN (90, 270)
          AND jsonb_typeof(f.raw_data->'authoredStage') = 'object'
          AND NOT (f.raw_data->'authoredStage' ? 'fitScale')
    """)).mappings().all()
    for floor in floors:
        stage = floor["stage"]
        size = _image_size(os.path.join(settings.assets_dir, floor["storage_path"]))
        if not size or not stage.get("width") or not stage.get("height"):
            print(f"F1.8: skipped floor {floor['id']} - background image size unknown")
            continue
        iw, ih = size
        # The old rule: contain-fit with the image's sides swapped.
        fit_scale = min(stage["width"] / ih, stage["height"] / iw)
        bind.execute(sa.text("""
            UPDATE map_floors
            SET raw_data = jsonb_set(raw_data, '{authoredStage,fitScale}', CAST(:s AS jsonb))
            WHERE id = :id
        """), {"s": json.dumps(fit_scale), "id": floor["id"]})


def downgrade() -> None:
    op.execute("""
        UPDATE map_floors
        SET raw_data = jsonb_set(raw_data, '{authoredStage}', (raw_data->'authoredStage') - 'fitScale')
        WHERE raw_data->'authoredStage' ? 'fitScale'
    """)
