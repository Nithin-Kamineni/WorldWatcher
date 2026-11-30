"""Publish state of a map project (map editor Phase 8) - services/map_publish.py has the design.

- `GET  /map-projects/{id}/publish`: the renders, the revision each was published at, and
  "edited since last publish" for the GM and the player render.
- `POST /map-projects/{id}/publish/stamp`: "revision N renders exactly like the published
  render" - the editor's render key is unchanged (a pin-only session). Refused (409) unless the
  key matches the one stored with the render, so a stale render can never be marked current.

The renders themselves are export jobs (`POST /jobs/export` with `variant` + `revision` +
`render_key`).
"""
import uuid

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.utils import get_or_404
from app.core.database import get_db
from app.models import Asset
from app.models.map_projects import MapProject
from app.schemas.map_projects import PublishStamp, PublishStateRead
from app.services import map_publish

router = APIRouter(prefix="/map-projects", tags=["map-projects"])


@router.get("/{project_id}/publish", response_model=PublishStateRead)
async def publish_state(project_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    project = await get_or_404(db, MapProject, project_id)
    return PublishStateRead(**await map_publish.project_state(db, project))


@router.post("/{project_id}/publish/stamp", response_model=PublishStateRead)
async def stamp_publish(project_id: uuid.UUID, payload: PublishStamp, db: AsyncSession = Depends(get_db)):
    project = await get_or_404(db, MapProject, project_id)
    if payload.revision > project.revision:
        raise HTTPException(status_code=422, detail=f"revision {payload.revision} is newer than the project's {project.revision}")
    gm_asset = await map_publish.lock_asset(db, project.rendered_asset_id)
    sides: list[tuple[str, Asset, str]] = []
    if payload.variant in ("gm", "both"):
        gm = map_publish.read_state(gm_asset, project.id, "gm")
        if gm_asset is None or gm is None or gm.get("key") != payload.render_key:
            raise HTTPException(status_code=409, detail="the GM render is not of this render key - publish (render) instead")
        sides.append(("gm", gm_asset, payload.render_key))
    if payload.variant == "player":
        pl_asset = await map_publish.lock_asset(db, project.player_asset_id)
        pl = map_publish.read_state(pl_asset, project.id, "player")
        if pl_asset is None or pl is None or pl.get("key") != payload.render_key:
            raise HTTPException(status_code=409, detail="the player render is not of this render key - publish (render) instead")
        sides.append(("player", pl_asset, payload.render_key))
    if payload.variant == "both":
        if not payload.player_render_key:
            raise HTTPException(status_code=422, detail="variant 'both' needs player_render_key")
        if map_publish.requires_split(project.document):
            raise HTTPException(status_code=409, detail=map_publish.SPLIT_REQUIRED)
        # No GM-only layer: the GM render IS the player render.
        project.player_asset_id = project.rendered_asset_id
        sides.append(("player", gm_asset, payload.player_render_key))
    for side, asset, key in sides:
        prev = map_publish.read_state(asset, project.id, side)  # type: ignore[arg-type]
        # Never move a stamp backwards (an older tab stamping late).
        revision = max(payload.revision, prev["revision"]) if prev and prev.get("key") == key else payload.revision
        map_publish.write_state(asset, project.id, side, revision, key)  # type: ignore[arg-type]
    await db.commit()
    await db.refresh(project)
    await map_publish.broadcast_published(project.id, payload.revision, payload.variant)
    return PublishStateRead(**await map_publish.project_state(db, project))
