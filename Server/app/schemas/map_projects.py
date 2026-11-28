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
    linked_map_id: Optional[uuid.UUID] = None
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


class PyramidRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    levels: int
    tile_size: int
    width: int
    height: int
