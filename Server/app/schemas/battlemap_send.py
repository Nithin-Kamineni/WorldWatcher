"""Shapes for "Send to campaign map", "Save to library" and the player-safe floor read (map editor
Phase 7, Plan/05 §5.1; routers/battlemap_send.py)."""
import uuid
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

from app.schemas.maps import MapFloorRead, MapLibraryItem, MapRead

SendChoice = Literal["auto", "replace", "keep", "merge"]


class AuthoredStage(BaseModel):
    width: float = Field(gt=0)
    height: float = Field(gt=0)
    fitScale: Optional[float] = Field(default=None, gt=0)


class SendFloor(BaseModel):
    #: doc.floors[].id - matched against map_floors.raw_data.editorFloorId.
    editor_floor_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,40}$")
    name: str = Field(min_length=1, max_length=200)
    sort_order: int = Field(ge=0)
    #: The floor's render (an export job with variant `floor`): the PNG + its tile pyramid.
    asset_id: uuid.UUID
    width: int = Field(ge=1)
    height: int = Field(ge=1)
    authored_stage: AuthoredStage
    walls: list[dict[str, Any]] = Field(default_factory=list)
    doors: list[dict[str, Any]] = Field(default_factory=list)
    lighting: Optional[dict[str, Any]] = None
    #: services/battlemap_send.merge_floor: 'auto' answers 409 when the map page changed the
    #: floor's walls / doors / lighting since the last send.
    choice: SendChoice = "auto"


class SendRequest(BaseModel):
    campaign_id: uuid.UUID
    #: The map to update; None = a new map (or the project's linked map when it is in this campaign).
    map_id: Optional[uuid.UUID] = None
    map_name: Optional[str] = Field(default=None, max_length=200)
    grid_size: int = Field(ge=5, le=50)
    floors: list[SendFloor] = Field(min_length=1, max_length=32)


class KeptFloor(BaseModel):
    id: uuid.UUID
    name: str


class SendResult(BaseModel):
    map: MapRead
    floors: list[MapFloorRead]
    created_map: bool
    #: editor floor ids that became NEW map floors.
    created_floors: list[str] = []
    #: Floors only on the map (deleted in the editor, or added on the map page): kept untouched.
    kept_floors: list[KeptFloor] = []


class SendConflict(BaseModel):
    editor_floor_id: str
    map_floor_id: uuid.UUID
    name: str
    #: 'walls' / 'doors' / 'lighting' - what the map page changed since the last send.
    fields: list[str]


class LibrarySaveRequest(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: Optional[str] = None
    #: "namespace:value" (utils/mapTags.ts namespaces); replaces the map's tags.
    tags: list[str] = Field(default_factory=list, max_length=200)
    grid_size: int = Field(ge=5, le=50)
    floors: list[SendFloor] = Field(min_length=1, max_length=32)


class LibrarySaveResult(BaseModel):
    map: MapLibraryItem
    created: bool


class MapSource(BaseModel):
    """The editor project a map came from (Maps page / encounter "Edit in editor")."""

    map_id: uuid.UUID
    project_id: uuid.UUID
    world_id: uuid.UUID
    campaign_id: Optional[uuid.UUID] = None
    name: str
    slug: Optional[str] = None
    #: 'campaign' = the project's linked_map_id; 'library' = its library_map_id.
    link: Literal["campaign", "library"]


class SendTarget(BaseModel):
    """GET /map-projects/{id}/send-target: what the send dialog shows before rendering."""

    linked_map: Optional[MapRead] = None
    library_map_id: Optional[uuid.UUID] = None
    floors: list[MapFloorRead] = []


class PlayerFloor(BaseModel):
    """GET /maps/{map_id}/floors/{floor_id}/player - THE player-safe floor read (PV): walls, doors
    and lighting through services/floor_visibility.player_floor, never the raw columns."""

    id: uuid.UUID
    map_id: uuid.UUID
    name: str
    sort_order: int
    background_asset_id: uuid.UUID
    width: Optional[int] = None
    height: Optional[int] = None
    flipped_horizontal: bool
    flipped_vertical: bool
    rotation: int
    authored_stage: Optional[dict[str, Any]] = None
    walls: list[dict[str, Any]]
    doors: list[dict[str, Any]]
    lighting: dict[str, Any]
