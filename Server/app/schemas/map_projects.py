"""Map editor request/response shapes (Plan/phase1-api-contract.md)."""
import uuid
from datetime import datetime
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

MapProjectMode = Literal["atlas", "battlemap"]

#: Canvas bounds in image pixels (Plan/05 §1.1: <= 8192, 16384 experimental).
MIN_SIDE = 256
MAX_SIDE = 16384


class MapProjectSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    world_id: uuid.UUID
    campaign_id: Optional[uuid.UUID] = None
    parent_project_id: Optional[uuid.UUID] = None
    mode: MapProjectMode
    name: str
    slug: Optional[str] = None
    width: int
    height: int
    thumbnail_asset_id: Optional[uuid.UUID] = None
    rendered_asset_id: Optional[uuid.UUID] = None
    #: Phase 8: the render without GM-only layers (players see only this one).
    player_asset_id: Optional[uuid.UUID] = None
    linked_map_id: Optional[uuid.UUID] = None
    #: Phase 7: the library map (campaign_id NULL) "Save to library" made / updates.
    library_map_id: Optional[uuid.UUID] = None
    revision: int
    created_at: datetime
    updated_at: datetime


class MapProjectRead(MapProjectSummary):
    document: dict[str, Any]
    tile_hashes: list[str] = []


class MapProjectCreate(BaseModel):
    world_id: uuid.UUID
    campaign_id: Optional[uuid.UUID] = None
    parent_project_id: Optional[uuid.UUID] = None
    mode: MapProjectMode
    name: str = Field(min_length=1)
    width: int = Field(ge=MIN_SIDE, le=MAX_SIDE)
    height: int = Field(ge=MIN_SIDE, le=MAX_SIDE)
    document: dict[str, Any]


class MapProjectUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1)
    document: Optional[dict[str, Any]] = None
    campaign_id: Optional[uuid.UUID] = None
    thumbnail_asset_id: Optional[uuid.UUID] = None
    width: Optional[int] = Field(default=None, ge=MIN_SIDE, le=MAX_SIDE)
    height: Optional[int] = Field(default=None, ge=MIN_SIDE, le=MAX_SIDE)


class TileHashList(BaseModel):
    hashes: list[str] = Field(default_factory=list, max_length=100_000)


class TileBatchRequest(BaseModel):
    hashes: list[str] = Field(max_length=2048)


class MissingTiles(BaseModel):
    missing: list[str]


class SnapshotCreate(BaseModel):
    name: str = Field(min_length=1)


class SnapshotRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    name: str
    created_at: datetime


# ---- jobs ----


class ExportJobCreate(BaseModel):
    project_id: uuid.UUID
    width: int = Field(ge=1, le=MAX_SIDE)
    height: int = Field(ge=1, le=MAX_SIDE)
    chunk_size: int = Field(ge=256, le=4096)
    #: Phase 8 publish (services/map_publish.py): which column the render fills - `gm`
    #: rendered_asset_id (the default; every plain export), `player` player_asset_id, `both`.
    #: `file` (Phase 7 VTT export, routers/vtt.py): just the PNG - no project column, no pyramid.
    variant: Literal["gm", "player", "both", "file", "floor"] = "gm"
    #: A PUBLISH sends the revision + render key(s) it rendered (recorded as "published at N").
    revision: Optional[int] = Field(default=None, ge=1)
    render_key: Optional[str] = Field(default=None, max_length=128)
    player_render_key: Optional[str] = Field(default=None, max_length=128)


class JobCreated(BaseModel):
    job_id: str


JobStatus = Literal["receiving", "encoding", "pyramid", "done", "failed", "cancelled"]


class JobRead(BaseModel):
    id: str
    kind: str
    status: JobStatus
    progress: float
    message: Optional[str] = None
    result: Optional[dict[str, Any]] = None
    variant: str = "gm"


class PyramidRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    levels: int
    tile_size: int
    width: int
    height: int


class PublishSide(BaseModel):
    revision: int
    key: Optional[str] = None
    at: Optional[str] = None


class PublishStateRead(BaseModel):
    """GET /map-projects/{id}/publish (services/map_publish.py)."""
    project_id: uuid.UUID
    revision: int
    rendered_asset_id: Optional[uuid.UUID] = None
    player_asset_id: Optional[uuid.UUID] = None
    gm: Optional[PublishSide] = None
    player: Optional[PublishSide] = None
    edited_since_publish: bool
    player_edited_since_publish: bool


class PublishStamp(BaseModel):
    """"Revision N still renders exactly like the published render(s)": the editor checked the
    render key(s) and found them unchanged (a pin-only edit). `both` = no GM-only layer: the GM
    render is also the player render."""
    variant: Literal["gm", "player", "both"]
    revision: int = Field(ge=1)
    render_key: str = Field(max_length=128)
    player_render_key: Optional[str] = Field(default=None, max_length=128)
