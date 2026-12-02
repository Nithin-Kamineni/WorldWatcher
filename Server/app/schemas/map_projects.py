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
    #: Phase 9: an automatic snapshot (before restore / resize / re-pull); 10 kept per project.
    auto: bool = False


class SnapshotUpdate(BaseModel):
    name: str = Field(min_length=1)


class SnapshotRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    name: str
    auto: bool = False
    created_at: datetime


# ---- Phase 9: duplicate, templates, themes ----


class DuplicateRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1)
    #: Default: the source's world / campaign.
    world_id: Optional[uuid.UUID] = None
    campaign_id: Optional[uuid.UUID] = None


class TemplateFromProject(BaseModel):
    name: str = Field(min_length=1)
    description: Optional[str] = None


class TemplateUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1)
    description: Optional[str] = None


class TemplateRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    name: str
    mode: MapProjectMode
    width: int
    height: int
    description: Optional[str] = None
    thumbnail_asset_id: Optional[uuid.UUID] = None
    source_project_id: Optional[uuid.UUID] = None
    created_at: datetime
    updated_at: datetime


class TemplateInstantiate(BaseModel):
    world_id: uuid.UUID
    campaign_id: Optional[uuid.UUID] = None
    name: str = Field(min_length=1)


class ThemeWrite(BaseModel):
    name: str = Field(min_length=1)
    data: dict[str, Any]


class ThemeRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    name: str
    data: dict[str, Any]
    created_at: datetime
    updated_at: datetime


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
    #: Phase 9 export options (services/export_jobs.py): the file format, its quality (JPEG /
    #: WebP), whether to build the play-map pyramid (None = the variant's default: yes for a
    #: project render, no for `file`), a credit line drawn bottom-right (CC BY icons, ED8a 5), and
    #: the 16K "experimental" switch - refused when free disk < 3 GB or another export is running.
    format: Literal["png", "jpeg", "webp"] = "png"
    quality: int = Field(default=92, ge=1, le=100)
    pyramid: Optional[bool] = None
    attribution: Optional[str] = Field(default=None, max_length=400)
    experimental: bool = False


class ExportEstimate(BaseModel):
    width: int
    height: int
    needed_bytes: int
    free_bytes: int
    min_free_bytes: int
    seconds: float
    ok: bool
    reason: Optional[str] = None


class PrintJobCreate(BaseModel):
    """`POST /jobs/print` (services/print_tiles.py): an exported image -> ONE multi-page PDF."""
    asset_id: uuid.UUID
    paper: Literal["a4", "a3", "letter"] = "a4"
    overlap_mm: float = Field(default=10, ge=0, le=20)
    margin_mm: float = Field(default=6, ge=0, le=25)
    #: `scale`: a fixed print scale (battlemaps: px_per_inch = one 5 ft square per inch);
    #: `fit`: fit the image to pages_x x pages_y pages (atlas).
    mode: Literal["scale", "fit"] = "fit"
    px_per_inch: Optional[float] = Field(default=None, gt=0, le=10000)
    pages_x: int = Field(default=2, ge=1, le=20)
    pages_y: int = Field(default=2, ge=1, le=20)
    orientation: Literal["auto", "portrait", "landscape"] = "auto"
    crop_marks: bool = True
    labels: bool = True
    overview: bool = True
    title: Optional[str] = Field(default=None, max_length=200)


class PrintJobRead(BaseModel):
    asset_id: uuid.UUID
    url: str
    pages: int
    tiles: int
    plan: dict[str, Any]


#: Base64 of a 12 MB PNG is 16 MB of text; anything longer is refused before decoding.
_B64_MAX = 17_000_000


class AtlasBookMap(BaseModel):
    project_id: uuid.UUID
    #: Base64 PNG (no `data:` prefix) of this map's legend.
    legend_png: Optional[str] = Field(default=None, max_length=_B64_MAX)


class AtlasBookView(BaseModel):
    """A "map view" page: `overlay_png` (RGBA, stretched over the whole map) on the render."""
    project_id: uuid.UUID
    title: str = Field(min_length=1, max_length=120)
    overlay_png: str = Field(max_length=_B64_MAX)
    opacity: float = Field(default=0.7, ge=0, le=1)
    legend_png: Optional[str] = Field(default=None, max_length=_B64_MAX)


class AtlasBookCreate(BaseModel):
    """`POST /jobs/atlas-book` (F21, services/atlas_book.py): the world's atlas as ONE PDF.
    `maps` are printed in the order given; every view's project must be in `maps`."""
    world_id: uuid.UUID
    title: str = Field(min_length=1, max_length=120)
    subtitle: Optional[str] = Field(default=None, max_length=200)
    player: bool = False
    paper: Literal["a4", "letter", "a3"] = "a4"
    index: bool = True
    maps: list[AtlasBookMap] = Field(default_factory=list)
    views: list[AtlasBookView] = Field(default_factory=list)


class AtlasBookRead(BaseModel):
    asset_id: uuid.UUID
    url: str
    pages: int
    maps: int
    index_entries: int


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
