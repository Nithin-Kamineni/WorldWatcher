import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import func

from app.core.database import get_db
from app.models import ItemUsage
from app.schemas.item_usage import ItemUsageRead, ItemUsageRecord

router = APIRouter(prefix="/item-usage", tags=["item-usage"])


def _scope(campaign_id: Optional[uuid.UUID], world_id: Optional[uuid.UUID]):
    """Rows of ONE scope: a campaign's, or (no campaign) a world's own world-scoped rows. A
    world's scope never includes its campaigns' rows - those rank Play windows, not atlas maps."""
    if campaign_id is not None:
        return ItemUsage.campaign_id == campaign_id
    if world_id is not None:
        return (ItemUsage.world_id == world_id) & ItemUsage.campaign_id.is_(None)
    raise HTTPException(status_code=422, detail="campaign_id or world_id is required")


@router.get("", response_model=list[ItemUsageRead])
async def list_item_usage(
    campaign_id: Optional[uuid.UUID] = None,
    world_id: Optional[uuid.UUID] = None,
    kind: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
):
    """Every usage row for a campaign (or, with `world_id` and no campaign, a world's own rows -
    the atlas name generator's) - the client loads this once and ranks in memory.

    Deliberately not paginated: this is at most a few hundred rows per campaign (one per item
    the DM has ever opened) and the ranker needs all of them at once to sort anything, so a page
    boundary would just mean the client immediately asking for the rest."""
    stmt = select(ItemUsage).where(_scope(campaign_id, world_id))
    if kind is not None:
        stmt = stmt.where(ItemUsage.kind == kind)
    return list((await db.execute(stmt)).scalars().all())


@router.post("", response_model=ItemUsageRead)
async def record_item_usage(payload: ItemUsageRecord, db: AsyncSession = Depends(get_db)):
    """Folds one observation into the running counters.

    An upsert with a server-side increment, not a read-modify-write: two Play windows recording
    an open of the same table at the same moment must both count, and the unique constraint on
    (campaign_id, kind, item_id) is what makes that safe to express in a single statement. A
    world-scoped row (no campaign) upserts on the partial unique index
    uq_item_usage_world_kind_item (world_id, kind, item_id) WHERE campaign_id IS NULL instead."""
    rolls = payload.count if payload.event == "use" else 0
    opens = payload.count if payload.event == "open" else 0
    update = {
        "rolls": ItemUsage.rolls + rolls,
        "opens": ItemUsage.opens + opens,
        "last_used_at": func.now(),
        "updated_at": func.now(),
    }
    insert = pg_insert(ItemUsage).values(
        campaign_id=payload.campaign_id,
        world_id=payload.world_id,
        kind=payload.kind,
        item_id=payload.item_id,
        rolls=rolls,
        opens=opens,
        last_used_at=func.now(),
    )
    if payload.campaign_id is not None:
        stmt = insert.on_conflict_do_update(constraint="uq_item_usage_campaign_kind_item", set_=update)
    else:
        # A partial index is matched by its columns + predicate, not by name.
        stmt = insert.on_conflict_do_update(
            index_elements=["world_id", "kind", "item_id"], index_where=text("campaign_id IS NULL"), set_=update
        )
    row = (await db.execute(stmt.returning(ItemUsage))).scalar_one()
    await db.commit()
    return row


@router.delete("", status_code=204)
async def clear_item_usage(
    campaign_id: Optional[uuid.UUID] = None,
    world_id: Optional[uuid.UUID] = None,
    db: AsyncSession = Depends(get_db),
):
    """Forgets everything this campaign (or world scope) has learned - the server half of
    "reset my rankings"."""
    rows = (await db.execute(select(ItemUsage).where(_scope(campaign_id, world_id)))).scalars().all()
    for row in rows:
        await db.delete(row)
    await db.commit()
