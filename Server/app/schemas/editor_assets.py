"""Map editor stamp catalogue (Phase 4, routers/editor_assets.py).

One `EditorAssetRead` carries everything the client's `EditorAssetInfo`
(Client/src/editor/core/assets/types.ts) needs: where the pixels are (an atlas rect or a single
image), the colour mask, the anchor and the flags. URLs are relative to the API root
(``/editor-assets/...``, ``/assets/{id}/file``); the client prefixes its API base.
"""
import uuid
from typing import Literal, Optional, Union

from pydantic import BaseModel, Field


class AtlasImage(BaseModel):
    kind: Literal["atlas"] = "atlas"
    url: str
    page_width: int
    page_height: int
    x: int
    y: int
    w: int
    h: int
    trim_x: int
    trim_y: int


class SingleImage(BaseModel):
    kind: Literal["single"] = "single"
    url: str


AssetImageRead = Union[AtlasImage, SingleImage]


class BrushParams(BaseModel):
    """A custom brush tip's stroke settings (Phase 9). Spacing is a fraction of the brush
    diameter between dabs; scatter a fraction of the radius each dab is pushed sideways;
    rotation jitter 0..1 of a full turn."""
    spacing: float = Field(default=0.25, ge=0.02, le=4)
    scatter: float = Field(default=0, ge=0, le=4)
    rotationJitter: float = Field(default=0, ge=0, le=1)


class EditorAssetRead(BaseModel):
    id: uuid.UUID
    source: str
    kind: str
    pack: Optional[str] = None
    set_name: Optional[str] = None
    #: Atlas set slug (raw_data.atlas.set) when the stamp is packed into an atlas.
    atlas_set: Optional[str] = None
    category: Optional[str] = None
    name: str
    tags: list[str] = Field(default_factory=list)
    width: int = 0
    height: int = 0
    anchor_x: float = 0.5
    anchor_y: float = 1.0
    default_scale: float = 1.0
    paintable: bool = False
    custom_colours: int = 0
    draw_mode: Optional[str] = None
    #: Wonderdraft scatter spacing, when the set's .wonderdraft_symbols gives one.
    radius: Optional[float] = None
    is_favorite: bool = False
    asset_id: uuid.UUID
    colour_mask_asset_id: Optional[uuid.UUID] = None
    image: AssetImageRead
    #: The R/G/B custom-colour key. For Wonderdraft's own custom-colour stamps the sprite IS the
    #: key (mask_source 'self', mask == image); a community tree with a distinct
    #: textures/trees mask points at that file ('asset'); otherwise None.
    mask: Optional[AssetImageRead] = None
    mask_source: Optional[Literal["self", "asset"]] = None
    thumb_url: str
    #: Phase 9 (ED8a 5): the licence credit line (CC BY icons from the asset bank).
    credit: Optional[str] = None
    #: Phase 9 custom brushes (kind 'brush'): raw_data.brush = {spacing, scatter, rotationJitter}.
    brush: Optional[BrushParams] = None
    #: ART1 (Plan/09 §5.1): the art style id - raw_data.style, else the first ``style:<id>`` tag.
    style: Optional[str] = None
    #: Plan/09 §5.2: the art's own grid size (FA 200, Dungeondraft packs 256), raw_data.pxPerSquare.
    px_per_square: Optional[float] = None
    #: Plan/09 §5.2: the footprint in squares, e.g. "2x1" (raw_data.footprint {w, h} or a string).
    footprint: Optional[str] = None
    #: Plan/11 UI5: a deleted upload that maps still use (soft delete) - still resolvable by id
    #: (`/batch`) so placed stamps keep drawing, never listed. `kind` is its kind before deletion.
    deleted: bool = False


class EditorAssetDeleteResult(BaseModel):
    """DELETE /editor-assets/{id}: ``hard`` = row (and its unused image) gone; ``soft`` = some map
    project, snapshot or template still mentions it, so it is hidden but kept."""
    id: uuid.UUID
    mode: Literal["hard", "soft"]
    used_by: int


class PackUploadFailure(BaseModel):
    path: str
    detail: str


class PackUploadResult(BaseModel):
    """POST /editor-assets/upload-pack (a .zip pack, Plan/11 UI5)."""
    pack: str
    items: list[EditorAssetRead]
    skipped: list[str] = Field(default_factory=list)
    failed: list[PackUploadFailure] = Field(default_factory=list)


class EditorAssetPage(BaseModel):
    items: list[EditorAssetRead]
    total: int
    limit: int
    offset: int


class EditorAssetIds(BaseModel):
    ids: list[uuid.UUID] = Field(default_factory=list, max_length=2000)


class EditorAssetUpdate(BaseModel):
    is_favorite: Optional[bool] = None
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    tags: Optional[list[str]] = None
    category: Optional[str] = Field(default=None, min_length=1, max_length=64)
    anchor_x: Optional[float] = Field(default=None, ge=0, le=1)
    anchor_y: Optional[float] = Field(default=None, ge=0, le=1)
    default_scale: Optional[float] = Field(default=None, gt=0, le=100)
    #: Phase 9: make a custom upload a brush tip (kind -> 'brush') with these stroke settings.
    brush: Optional[BrushParams] = None


class FacetCount(BaseModel):
    value: str
    count: int


class EditorAssetFacets(BaseModel):
    """Faceted-search counts (Plan/09 §5.6): ``total`` applies every filter; each group is
    counted over the rows matching every filter EXCEPT that group's own, so a chip shows what
    picking it would add."""
    #: Per source KIND (community / custom / generated / artpack / symbols / bank / wonderdraft).
    sources: list[FacetCount]
    categories: list[FacetCount]
    packs: list[FacetCount]
    total: int
    #: Style ids (``style:<id>`` tags, prefix removed).
    styles: list[FacetCount] = Field(default_factory=list)
    #: set_name, top 200.
    sets: list[FacetCount] = Field(default_factory=list)
    #: Tags, top 80, without ``style:`` and ``content:`` tags.
    tags: list[FacetCount] = Field(default_factory=list)


class PackRescanResult(BaseModel):
    ok: bool
    root: Optional[str] = None
    packs: list[dict] = Field(default_factory=list)
    inserted: int = 0
    updated: int = 0
    unchanged: int = 0
    pruned: int = 0
    skipped: int = 0
    problems: list[str] = Field(default_factory=list)
    log: str = ""
