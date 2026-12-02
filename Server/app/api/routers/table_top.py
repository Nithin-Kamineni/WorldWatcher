"""Plan 12 S10 "At the table": the world calendar, each campaign's table state and the travel
planner's terrain grid. Client contract: `Client/src/types/tableTop.ts`.

- `GET|PUT /worlds/{world_id}/calendar`: `worlds.calendar` (NULL = the client's default
  calendar). Stored as given - the client normalises it. <= 64 kB.
- `GET|PUT /campaigns/{campaign_id}/table-state`: `campaigns.table_state` (clock, party, journey,
  weather seed), opaque JSON the client normalises. <= 512 kB.
- `GET /worlds/{world_id}/table-states`: every campaign of the world that has a table state (the
  editor finds party trails on a map with it).
- `GET /atlas/projects/{project_id}/terrain`: GM ONLY, no player variant -
  services/terrain_grid.py.
"""
import json
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import null, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.api.utils import get_or_404
from app.core.database import get_db
from app.models import Campaign, World
from app.models.map_projects import MapProject
from app.services import terrain_grid

router = APIRouter(tags=["table-top"])

CALENDAR_MAX_BYTES = 64 * 1024
TABLE_STATE_MAX_BYTES = 512 * 1024


class CalendarWrite(BaseModel):
    calendar: Optional[Dict[str, Any]]


class CalendarRead(BaseModel):
    world_id: uuid.UUID
    calendar: Optional[Dict[str, Any]] = None


class TableStateWrite(BaseModel):
    state: Optional[Dict[str, Any]]


class TableStateRead(BaseModel):
    campaign_id: uuid.UUID
    world_id: uuid.UUID
    state: Optional[Dict[str, Any]] = None
    updated_at: Optional[datetime] = None


class WorldTableState(BaseModel):
    campaign_id: uuid.UUID
    campaign_name: str
    state: Dict[str, Any]


def _cap(value: Optional[dict], limit: int, what: str) -> None:
    if value is None:
        return
    size = len(json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
    if size > limit:
        raise HTTPException(status_code=413, detail=f"{what} is {size} bytes; the limit is {limit}")


def _obj(v: Any) -> Optional[dict]:
    return v if isinstance(v, dict) else None


@router.get("/worlds/{world_id}/calendar", response_model=CalendarRead)
async def get_calendar(world_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    w = await get_or_404(db, World, world_id)
    return CalendarRead(world_id=w.id, calendar=_obj(w.calendar))


@router.put("/worlds/{world_id}/calendar", response_model=CalendarRead)
async def put_calendar(world_id: uuid.UUID, payload: CalendarWrite, db: AsyncSession = Depends(get_db)):
    w = await get_or_404(db, World, world_id)
    _cap(payload.calendar, CALENDAR_MAX_BYTES, "calendar")
    w.calendar = payload.calendar if payload.calendar is not None else null()  # SQL NULL, not JSON null
    await db.commit()
    return CalendarRead(world_id=world_id, calendar=payload.calendar)


def _state_read(c: Campaign) -> TableStateRead:
    return TableStateRead(campaign_id=c.id, world_id=c.world_id, state=_obj(c.table_state), updated_at=c.table_state_updated_at)


@router.get("/campaigns/{campaign_id}/table-state", response_model=TableStateRead)
async def get_table_state(campaign_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    return _state_read(await get_or_404(db, Campaign, campaign_id))


@router.put("/campaigns/{campaign_id}/table-state", response_model=TableStateRead)
async def put_table_state(campaign_id: uuid.UUID, payload: TableStateWrite, db: AsyncSession = Depends(get_db)):
    c = await get_or_404(db, Campaign, campaign_id)
    _cap(payload.state, TABLE_STATE_MAX_BYTES, "table state")
    now = datetime.now(timezone.utc)
    c.table_state = payload.state if payload.state is not None else null()
    c.table_state_updated_at = now
    world_id = c.world_id
    await db.commit()
    return TableStateRead(campaign_id=campaign_id, world_id=world_id, state=payload.state, updated_at=now)


@router.get("/worlds/{world_id}/table-states", response_model=List[WorldTableState])
async def world_table_states(world_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    await get_or_404(db, World, world_id)
    rows = (
        await db.execute(
            select(Campaign.id, Campaign.name, Campaign.table_state)
            .where(Campaign.world_id == world_id, Campaign.table_state.isnot(None))
            .order_by(Campaign.name)
        )
    ).all()
    return [WorldTableState(campaign_id=r[0], campaign_name=r[1], state=r[2]) for r in rows if isinstance(r[2], dict)]


@router.get("/atlas/projects/{project_id}/terrain")
async def project_terrain(project_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    """The travel planner's terrain grid (services/terrain_grid.py). GM ONLY: it reads every
    layer, GM-only and blacked-out ones included - never give it a player variant."""
    p = await get_or_404(db, MapProject, project_id)
    if p.mode != "atlas":
        raise HTTPException(status_code=404, detail="not an atlas map")
    return await run_in_threadpool(terrain_grid.terrain_grid, p.id, p.document or {}, p.revision)
