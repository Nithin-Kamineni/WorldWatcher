"""Build the 512² WebP tile pyramid for every map-floor background that has none (Phase P).

The Pixi play map streams a floor's background from its pyramid (low-res first, visible tiles at
the right level) instead of decoding a 2-15 MB original. New exports get one automatically and
the play map asks for one the first time it opens a floor (POST /assets/{id}/pyramid); this does
the whole backlog in one go - library maps included.

    cd Server; .venv/Scripts/python.exe -m scripts.build_floor_pyramids [--limit N] [--workers 4]

Idempotent: floors whose background already has a pyramid are skipped.
"""
import argparse
import asyncio
import time

from sqlalchemy import select

from app.core.database import AsyncSessionLocal, engine
from app.models.map_projects import AssetTilePyramid
from app.models.maps import MapFloor
from app.services.pyramid import build_pyramid


async def main(limit: int, workers: int) -> None:
    async with AsyncSessionLocal() as db:
        done = select(AssetTilePyramid.asset_id)
        rows = (
            await db.execute(
                select(MapFloor.background_asset_id).where(MapFloor.background_asset_id.not_in(done)).distinct()
            )
        ).scalars().all()
    todo = rows[:limit] if limit else rows
    print(f"{len(todo)} floor background(s) without a pyramid")
    sem = asyncio.Semaphore(workers)
    ok = failed = 0
    t0 = time.perf_counter()

    async def one(asset_id) -> None:
        nonlocal ok, failed
        async with sem:
            try:
                meta = await build_pyramid(asset_id)
                ok += 1
                if ok % 25 == 0 or ok == len(todo):
                    print(f"  {ok}/{len(todo)} ({time.perf_counter() - t0:.0f} s) last {meta['width']}x{meta['height']}")
            except Exception as exc:  # noqa: BLE001 - report and carry on
                failed += 1
                print(f"  FAILED {asset_id}: {exc}")

    await asyncio.gather(*(one(a) for a in todo))
    print(f"built {ok}, failed {failed}, {time.perf_counter() - t0:.0f} s")
    await engine.dispose()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--workers", type=int, default=4)
    a = ap.parse_args()
    asyncio.run(main(a.limit, a.workers))
