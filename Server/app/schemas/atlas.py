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
    #: Plan 12 S5: a globe child's re-centred frame (document.parent.frame) for its true outline;
    #: NULL = draw the rect (flat parents, detail maps made before S5).
    parent_frame: Optional[dict] = None
    #: UI7: the revision the GM render was published at (NULL = never published) and whether the
    #: map was saved since - the Atlas cards' "changed since publish" dot.
    published_revision: Optional[int] = None
    edited_since_publish: bool = False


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


class UnexploredInfo(BaseModel):
    """Plan/10 GLB-S3: how much of the map is under the blackout - player-safe (it is only the
    mask's area; the mask PNG itself is served to players). `fraction` is 0..1 of the map's
    AREA: on a globe map (equirect) rows are weighted by cos(latitude), so it is the share of
    the sphere's surface, not of the flat image."""
    fraction: float
    style: Literal["parchment", "black", "mist"] = "parchment"


class UnexploredHiddenCounts(BaseModel):
    """How many things rule 8 (services/atlas_visibility.py) takes away from players: present in
    the player read WITHOUT the blackout, gone with it. Never part of a player read."""
    pins: int = 0
    labels: int = 0
    territories: int = 0
    detail_maps: int = 0


class UnexploredSummary(BaseModel):
    """GM-only (`GET /atlas/projects/{id}/unexplored/summary`): the legend's "Unexplored 46%" and
    the player preview's "3 pins and 1 territory are hidden" banner. Counts come from running THE
    player filter server-side - the client never derives them."""
    unexplored: Optional[UnexploredInfo] = None
    hidden: UnexploredHiddenCounts = Field(default_factory=UnexploredHiddenCounts)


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
    #: Plan/10 GLB-S3: the blackout's share of the map + its style (legend "Unexplored 46%"), or
    #: None when the map has no Unexplored layer. Player-safe; the hidden COUNTS are not here (GM
    #: only, `/unexplored/summary`).
    unexplored: Optional[UnexploredInfo] = None
    #: Plan 12 S9 (F18 living atlas): where the open sea is, 1:16 grayscale PNG (API-relative,
    #: revision-busted; `&player=true` on player reads, where water under the blackout is 0), or
    #: None when the map has no land layer (services/water_mask.py).
    water_mask_url: Optional[str] = None


class PlaceChainItem(BaseModel):
    id: uuid.UUID
    name: str


class AtlasPlaceHit(BaseModel):
    """Plan 12 S9 (F14): one hit of the world-wide place search (`GET /atlas/worlds/{id}/places`)
    - a map, a pin (by its linked entity's LIVE name), a label or a named territory on any atlas
    map of the world, with the chain of maps from the top level down to it, so the viewer can fly
    there through every level."""
    kind: Literal["map", "pin", "label", "territory"]
    #: The item's id (pin / label / region), or the project id for kind 'map'.
    id: str
    name: str
    #: Short: "Town", "Article · Settlements", "Kingdom", "Detail map".
    subtitle: str
    project_id: uuid.UUID
    #: In that project's canvas px (a territory: its centroid). None for kind 'map'.
    x: Optional[float] = None
    y: Optional[float] = None
    #: Top-level map first, ending with `project_id`.
    chain: list[PlaceChainItem]


class AtlasBookPlanItem(BaseModel):
    """F21: one map of the printed atlas, in book order (`GET /atlas/worlds/{id}/book-plan`)."""
    id: uuid.UUID
    name: str
    parent_id: Optional[uuid.UUID] = None
    depth: int
    #: Top-level map first, ending with this map.
    chain: list[PlaceChainItem]
    #: GM: rendered_asset_id is set; player: the player render `/view?player=true` serves.
    has_render: bool
    width: Optional[int] = None
    height: Optional[int] = None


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
