import uuid
from datetime import datetime
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

ArticleVisibility = Literal["gm", "player", "published"]


class ArticleFolderRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    world_id: uuid.UUID
    parent_id: Optional[uuid.UUID] = None
    name: str
    created_at: datetime
    updated_at: datetime


class ArticleFolderCreate(BaseModel):
    id: Optional[uuid.UUID] = None
    world_id: uuid.UUID
    parent_id: Optional[uuid.UUID] = None
    name: str


class ArticleFolderUpdate(BaseModel):
    parent_id: Optional[uuid.UUID] = None
    name: Optional[str] = None


class ArticleRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    world_id: uuid.UUID
    folder_id: Optional[uuid.UUID] = None
    category: str
    name: str
    slug: Optional[str] = None
    cover_image_asset_id: Optional[uuid.UUID] = None
    tags: Optional[Any] = None
    visibility: ArticleVisibility
    field_values: Optional[Any] = None
    body: str
    linked_entity_type: Optional[str] = None
    linked_entity_id: Optional[uuid.UUID] = None
    created_at: datetime
    updated_at: datetime


class ArticleCreate(BaseModel):
    id: Optional[uuid.UUID] = None
    world_id: uuid.UUID
    folder_id: Optional[uuid.UUID] = None
    category: str
    name: str
    cover_image_asset_id: Optional[uuid.UUID] = None
    tags: Optional[Any] = None
    visibility: ArticleVisibility = "gm"
    field_values: Optional[Any] = None
    body: str = ""
    linked_entity_type: Optional[str] = None
    linked_entity_id: Optional[uuid.UUID] = None


class ArticleUpdate(BaseModel):
    folder_id: Optional[uuid.UUID] = None
    category: Optional[str] = None
    name: Optional[str] = None
    cover_image_asset_id: Optional[uuid.UUID] = None
    tags: Optional[Any] = None
    visibility: Optional[ArticleVisibility] = None
    field_values: Optional[Any] = None
    body: Optional[str] = None
    linked_entity_type: Optional[str] = None
    linked_entity_id: Optional[uuid.UUID] = None


class ArticleBacklinkRead(BaseModel):
    """One thing whose body @-mentions an article - see app/services/backlinks.py."""

    kind: Literal["article", "note", "chat"]
    id: uuid.UUID
    name: str
    # Article category, or a note's doc_type; None for chats.
    category: Optional[str] = None
    # Notes and chats live in a campaign; articles in the world.
    campaign_id: Optional[uuid.UUID] = None
    snippet: str = ""
    # Chats only: how many of the log's messages mention it.
    count: Optional[int] = None
    updated_at: datetime


class ArticleAttentionRead(BaseModel):
    """Server-side "Needs attention" signals for a world - see app/services/backlinks.py."""

    unreferenced: list[uuid.UUID]
    dangling_links: list[uuid.UUID]


class ArticleStockItemIn(BaseModel):
    """One shelf entry as the client sends it - the item by id, plus this shop's own facts."""
    item_id: uuid.UUID
    quantity: int = Field(default=1, ge=0)
    price_gp: Optional[float] = Field(default=None, ge=0)


class ArticleStockItemRead(BaseModel):
    """A shelf entry with the referenced item's display fields joined in at read time (never
    stored on the row)."""
    id: uuid.UUID
    article_id: uuid.UUID
    item_id: uuid.UUID
    quantity: int
    price_gp: Optional[float] = None
    sort_order: int
    item_name: str
    item_rarity: str
    item_type: Optional[str] = None
