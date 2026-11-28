"""map tokens: fix legacy token sizes and the Sunken Grotto stage (checklist MP7, MAP3-8, MP9)

Revision ID: c6f1a3e8b2d4
Revises: b4e8d1f6a2c3
Create Date: 2026-11-27 00:00:00.000000

Two pieces of stored map data predate the rules the client now draws by.

MP9 - Sunken Grotto Floor 1 pinned authoredStage 4693x2912: it was first opened
by a Playwright session at 33% zoom. Everything that lives in raw stage pixels
on that floor - token positions and sizes, the grid - was authored against that
giant canvas, and everything drawn at a FIXED stage size (labels, strokes, the
grid line) renders at ~0.2x once the stage transform maps it back onto a real
window. The floor is scaled uniformly by k = 14/80 (so the map's grid lands on
a whole number): stage, token x/y/size and grid_size all multiply by k. A
uniform scale keeps every token on the same spot of the image and the grid in
the same phase; walls and fog are in image pixels and do not change.

MP7 / MAP3-8 - tokens placed before MP4/MAP3-1 store a diameter from the old
rule (relative size x a fixed 20px), not today's (squares x grid x 0.75), so a
Medium token on a 20px grid read as 1.35 squares and on a 70px grid as 0.38.
Each such token is resized to its intended footprint: its creature's 5e size
category when it has one, otherwise the old relative size (stored / 20) rounded
to a quarter square. A token already on today's rule (a quarter-square multiple
of grid x 0.75) is left alone, which is what keeps tokens placed since then -
and any size the DM set - untouched.

Grid sizes themselves are not changed (except Sunken Grotto's scale above):
a map's grid is tuned by hand to the squares painted on its image, and nothing
here can know that alignment. A grid stored above the slider's 50px maximum
still works; it just cannot be dragged back up past 50 once lowered.

Every old value is stashed in raw_data (pre_mp7) so downgrade() restores it.
"""
from __future__ import annotations

import json
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "c6f1a3e8b2d4"
down_revision: Union[str, Sequence[str], None] = "b4e8d1f6a2c3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

STASH = "pre_mp7"
FILL = 0.75          # types/token.ts TOKEN_SQUARE_FILL
LEGACY_PX = 20.0     # the fixed square every pre-MP4 token was sized against
SIZE_SCALE = {        # types/token.ts SIZE_CATEGORY_SCALE
    "fine": 0.25, "diminutive": 0.25, "tiny": 0.5, "small": 1, "medium": 1,
    "large": 2, "huge": 3, "gargantuan": 4, "colossal": 4, "varies": 1,
}
GROTTO_STAGE_WIDTH = 4693.203125  # the 33%-zoom stage MP9 describes; only that floor is rescaled


def _category_scale(size: str | None) -> float | None:
    first = (size or "").split("/")[0].strip().lower()
    return SIZE_SCALE.get(first)


def _quarter(value: float) -> float:
    return min(4.0, max(0.25, round(value * 4) / 4))


def _on_current_rule(size: float, grid: float) -> bool:
    squares = size / (grid * FILL)
    return abs(squares * 4 - round(squares * 4)) < 0.02


def upgrade() -> None:
    bind = op.get_bind()

    # --- MP9: uniform rescale of the oversized floor.
    floor = bind.execute(sa.text("""
        SELECT f.id, f.map_id, f.raw_data, m.grid_size
        FROM map_floors f JOIN maps m ON m.id = f.map_id
        WHERE (f.raw_data->'authoredStage'->>'width')::numeric = :w
    """), {"w": GROTTO_STAGE_WIDTH}).mappings().first()
    if floor:
        old_grid = floor["grid_size"]
        stage = floor["raw_data"]["authoredStage"]
        # Aim for an ordinary ~829px-wide stage, rounded so the grid stays an integer.
        new_grid = max(5, round(old_grid * 829.125 / stage["width"]))
        k = new_grid / old_grid
        new_stage = {"width": stage["width"] * k, "height": stage["height"] * k}
        bind.execute(sa.text("""
            UPDATE map_floors SET raw_data = raw_data
              || jsonb_build_object('authoredStage', CAST(:stage AS jsonb))
              || jsonb_build_object(:stash, CAST(:old AS jsonb))
            WHERE id = :id
        """), {"stage": json.dumps(new_stage), "stash": STASH,
               "old": json.dumps({"authoredStage": stage, "grid_size": old_grid, "k": k}), "id": floor["id"]})
        bind.execute(sa.text("UPDATE maps SET grid_size = :g WHERE id = :id"), {"g": new_grid, "id": floor["map_id"]})
        bind.execute(sa.text("""
            UPDATE map_tokens SET
              raw_data = coalesce(raw_data, '{}'::jsonb) || jsonb_build_object(:stash, jsonb_build_object('x', x, 'y', y, 'size', size)),
              x = x * :k, y = y * :k, size = size * :k
            WHERE map_floor_id = :id
        """), {"k": k, "id": floor["id"], "stash": STASH})
        # Shapes are stage pixels too, but this floor has none (checked 2026-11-27) and scaling a
        # shape's `points` array is its own job - refuse rather than leave shapes half-scaled.
        shapes = bind.execute(sa.text("SELECT count(*) FROM map_shapes WHERE map_floor_id = :id"), {"id": floor["id"]}).scalar()
        if shapes:
            raise RuntimeError("MP9 floor has shapes; scale them (x, y, radius, width, height, points) before migrating")

    # --- MP7 / MAP3-8: legacy token diameters -> today's rule.
    rows = bind.execute(sa.text("""
        SELECT t.id, t.size, t.raw_data, m.grid_size, c.size AS creature_size
        FROM map_tokens t
        JOIN map_floors f ON f.id = t.map_floor_id
        JOIN maps m ON m.id = f.map_id
        LEFT JOIN creatures c ON c.id = t.creature_id
    """)).mappings().all()
    for r in rows:
        grid = float(r["grid_size"] or LEGACY_PX)
        size = float(r["size"])
        if _on_current_rule(size, grid):
            continue
        # The legacy rule is relative x 20px - and on the Grotto floor that 20px was itself scaled.
        stashed = (r["raw_data"] or {}).get(STASH) or {}
        legacy_size = float(stashed.get("size", size))
        squares = _category_scale(r["creature_size"]) or _quarter(legacy_size / LEGACY_PX)
        bind.execute(sa.text("""
            UPDATE map_tokens SET
              raw_data = coalesce(raw_data, '{}'::jsonb)
                || jsonb_build_object(:stash, coalesce(raw_data->:stash, '{}'::jsonb) || jsonb_build_object('mp7_size', CAST(:old AS numeric))),
              size = :new
            WHERE id = :id
        """), {"stash": STASH, "old": size, "new": squares * grid * FILL, "id": r["id"]})


def downgrade() -> None:
    op.execute(f"""
        UPDATE map_tokens SET size = (raw_data->'{STASH}'->>'mp7_size')::numeric
        WHERE raw_data->'{STASH}' ? 'mp7_size'
    """)
    bind = op.get_bind()
    floor = bind.execute(sa.text(f"SELECT id, map_id, raw_data->'{STASH}' AS old FROM map_floors WHERE raw_data ? '{STASH}'")).mappings().first()
    if floor:
        old = floor["old"]
        bind.execute(sa.text("UPDATE maps SET grid_size = :g WHERE id = :id"), {"g": old["grid_size"], "id": floor["map_id"]})
        bind.execute(sa.text(f"""
            UPDATE map_floors SET raw_data = (raw_data - '{STASH}')
              || jsonb_build_object('authoredStage', CAST(:stage AS jsonb))
            WHERE id = :id
        """), {"stage": json.dumps(old["authoredStage"]), "id": floor["id"]})
    op.execute(f"""
        UPDATE map_tokens SET
          x = coalesce((raw_data->'{STASH}'->>'x')::numeric, x),
          y = coalesce((raw_data->'{STASH}'->>'y')::numeric, y),
          size = coalesce((raw_data->'{STASH}'->>'size')::numeric, size),
          raw_data = raw_data - '{STASH}'
        WHERE raw_data ? '{STASH}'
    """)
