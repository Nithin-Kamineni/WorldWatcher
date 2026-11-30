"""Global map templates (Phase 9): list, rename, delete, start a project from one.

A template is made from a project by `POST /map-projects/{id}/template`. Built-in templates
(Continent, Archipelago, Dungeon floor, Tavern) are client-side recipes over the automation
registry, not rows here.
"""
import uuid
from typing import Optional

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.api.routers.map_projects import _check_scope, _read_response
from app.api.utils import get_or_404
from app.core.database import get_db
from app.models import World
from app.models.map_projects import MapProject, MapProjectTemplate
from app.schemas.map_projects import MapProjectRead, TemplateInstantiate, TemplateRead, TemplateUpdate
from app.services import project_copy, tile_store

router = APIRouter(prefix="/map-templates", tags=["map-templates"])


@router.get("", response_model=list[TemplateRead])
async def list_templates(mode: Optional[str] = None, db: AsyncSession = Depends(get_db)):
    stmt = select(MapProjectTemplate).order_by(MapProjectTemplate.updated_at.desc(), MapProjectTemplate.id)
    if mode:
        stmt = stmt.where(MapProjectTemplate.mode == mode)
    return (await db.execute(stmt)).scalars().all()


@router.patch("/{template_id}", response_model=TemplateRead)
async def update_template(template_id: uuid.UUID, payload: TemplateUpdate, db: AsyncSession = Depends(get_db)):
    template = await get_or_404(db, MapProjectTemplate, template_id)
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(template, key, value)
    await db.commit()
    await db.refresh(template)
    return template


@router.delete("/{template_id}", status_code=204)
async def delete_template(template_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    template = await get_or_404(db, MapProjectTemplate, template_id)
    await db.delete(template)
    await db.commit()
    await run_in_threadpool(project_copy.remove_template_dir, template_id)


@router.post("/{template_id}/instantiate", response_model=MapProjectRead, status_code=201)
async def instantiate_template(template_id: uuid.UUID, payload: TemplateInstantiate, db: AsyncSession = Depends(get_db)):
    template = await get_or_404(db, MapProjectTemplate, template_id)
    await get_or_404(db, World, payload.world_id)
    await _check_scope(db, payload.world_id, payload.campaign_id, None)
    project = MapProject(
        world_id=payload.world_id,
        campaign_id=payload.campaign_id,
        mode=template.mode,
        name=payload.name,
        width=template.width,
        height=template.height,
        document=template.document,
        revision=1,
    )
    db.add(project)
    await db.flush()
    hashes = tile_store.document_tile_hashes(template.document)
    sizes = await run_in_threadpool(
        project_copy.copy_files,
        [(project_copy.template_tile_path(template.id, h), tile_store.relative_tile_path(project.id, h)) for h in hashes],
    )
    await project_copy.add_tile_rows(db, project.id, {rel.rsplit("/", 1)[1]: size for rel, size in sizes.items()})
    await db.commit()
    await db.refresh(project)
    return await _read_response(db, project, 201)
