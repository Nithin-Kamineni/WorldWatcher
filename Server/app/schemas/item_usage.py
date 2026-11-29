import uuid
from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator


class ItemUsageRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    # Exactly one of the two is set: a campaign's row, or a world's (atlas maps have no campaign,
    # checklist ED6a 13).
    campaign_id: Optional[uuid.UUID] = None
    world_id: Optional[uuid.UUID] = None
    kind: str
    item_id: str
    rolls: int
    opens: int
    last_used_at: datetime


class ItemUsageRecord(BaseModel):
    """One observation. The client posts what HAPPENED, not the new totals - two Play windows
    (or two devices) recording the same open would otherwise race and one would clobber the
    other's count. The server increments.

    Scope: `campaign_id` (the Play window, a campaign's battlemap) or, with no campaign,
    `world_id` (the editor's name generator on an atlas map). A campaign wins when both are
    sent - a campaign row never carries a world_id."""

    campaign_id: Optional[uuid.UUID] = None
    world_id: Optional[uuid.UUID] = None
    kind: str
    item_id: str
    # 'use' is the strong signal (rolled/ran/read open), 'open' the weak one.
    event: Literal["use", "open"] = "open"
    # How many events to fold in at once - lets the client flush a batch it collected while
    # offline rather than posting one request per click.
    count: int = Field(default=1, ge=1, le=1000)

    @model_validator(mode="after")
    def _one_scope(self) -> "ItemUsageRecord":
        if self.campaign_id is None and self.world_id is None:
            raise ValueError("campaign_id or world_id is required")
        if self.campaign_id is not None:
            self.world_id = None
        return self
