"""Atlas page / pins / player-safe reads (map editor Phase 8)."""
import uuid
from datetime import datetime
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

PinEntityType = Literal["article", "npc", "faction", "quest", "map", "note", "project"]


class LinkRef(BaseModel):
    type: PinEntityType
    id: str


class LinkResolveRequest(BaseModel):
    world_id: uuid.UUID
    links: list[LinkRef] = Field(default_factory=list, max_length=2000)
    #: Redact what players may not see (services/atlas_links.py).
    player: bool = False


class LinkFact(BaseModel):
    label: str
    value: str


class ResolvedLink(BaseModel):
    type: PinEntityType
    id: str
    missing: bool
    name: Optional[str] = None
    campaign_id: Optional[str] = None
    campaign_name: Optional[str] = None
    subtitle: Optional[str] = None
    image_asset_id: Optional[str] = None
    excerpt: Optional[str] = None
    colour: Optional[str] = None
    player_visible: bool = False
    slug: Optional[str] = None
    facts: Optional[list[LinkFact]] = None


class EntitySearchHit(BaseModel):
    type: PinEntityType
    id: str
    name: str
    subtitle: Optional[str] = None
    campaign_id: Optional[str] = None
    campaign_name: Optional[str] = None


class AtlasProjectCard(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    world_id: uuid.UUID
    parent_project_id: Optional[uuid.UUID] = None
    name: str
    slug: Optional[str] = None
    width: int
    height: int
    thumbnail_asset_id: Optional[uuid.UUID] = None
    rendered_asset_id: Optional[uuid.UUID] = None
    player_asset_id: Optional[uuid.UUID] = None
    updated_at: datetime
    child_count: int = 0
    #: A detail map's crop rect in its parent's canvas px (document.parent.rect), for the
    #: viewer's dashed outline. NULL for a top-level map or one without a rect.
    parent_rect: Optional[dict] = None


class AtlasOverview(BaseModel):
    world_id: uuid.UUID
    #: The world's chosen hero (NULL = not chosen).
    explicit_hero_id: Optional[uuid.UUID] = None
    #: The hero actually shown: the chosen one, else the most recently edited top-level atlas map.
    hero_id: Optional[uuid.UUID] = None
    #: Top-level atlas maps (no parent), most recently edited first.
    maps: list[AtlasProjectCard]


class HeroUpdate(BaseModel):
    project_id: Optional[uuid.UUID] = None


class BreadcrumbItem(BaseModel):
    id: uuid.UUID
    name: str
    slug: Optional[str] = None


class AtlasViewRead(BaseModel):
    """The Atlas viewer's light read: no stamps, paths, labels or raster - those are in the
    render. Pin groups / territory layers (meta only), pins, territories, canvas and the
    render(s). `player=true` passes the document through THE player filter first and leaves
    out the GM render."""
    id: uuid.UUID
    world_id: uuid.UUID
    parent_project_id: Optional[uuid.UUID] = None
    name: str
    slug: Optional[str] = None
    width: int
    height: int
    revision: int
    rendered_asset_id: Optional[uuid.UUID] = None
    player_asset_id: Optional[uuid.UUID] = None
    canvas: dict[str, Any]
    layers: list[dict[str, Any]]
    pins: list[dict[str, Any]]
    regions: list[dict[str, Any]]
    #: Detail-map rect in the parent's px (document.parent), for the breadcrumb / outline.
    parent: Optional[dict[str, Any]] = None
    #: Publish (services/map_publish.py): the revision the shown render (GM, or the player
    #: render on player reads) was published at - None = never published - and whether the map
    #: was edited since. The viewer's "edited since last publish" chip.
    published_revision: Optional[int] = None
    edited_since_publish: bool = False
    #: Plan/10 GLB2: the Unexplored mask at 1:16 as a PNG (API-relative path, revision-busted), or
    #: None when the map hides nothing. Only the shape - player-safe. The viewer masks territory
    #: outlines and names with it in player mode.
    unexplored_mask_url: Optional[str] = None
    #: Plan/10 GLB3: "equirect" = a 2:1 globe map (wraps left-right; the Atlas page can show it
    #: on the globe), "flat" otherwise. Mirrors document.canvas.projection (omitted = flat).
    projection: Literal["flat", "equirect"] = "flat"


class PlayerProjectRead(BaseModel):
    """What a player may load: the filtered document and the PLAYER render only."""
    id: uuid.UUID
    world_id: uuid.UUID
    name: str
    slug: Optional[str] = None
    width: int
    height: int
    player_asset_id: Optional[uuid.UUID] = None
    revision: int
    document: dict[str, Any]
