"""Atlas page, pin links and player-safe reads (map editor Phase 8, Plan/05 §5.2).

- `/atlas/worlds/{world_id}`: the Atlas page's list - top-level atlas maps + the hero (1R).
- `/atlas/links/resolve`: live names / previews / faction colours for pin and territory links,
  across every campaign of the world (4R), redacted for players (6R) - services/atlas_links.py.
- `/atlas/entities`: the pin picker's search, same scope.
- `/atlas/projects/{id}/breadcrumb` and `/children`: nested detail maps (parent_project_id).
- `/atlas/projects/{id}/player`: the document through THE player filter
  (services/atlas_visibility.py) plus the player render only - never the GM render, GM-only
  layers or pins, note links, secret factions, trace images or import reports.
"""
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy import func, select
from starlette.concurrency import run_in_threadpool
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.utils import get_or_404
from app.core.database import get_db
from app.models import Article, Campaign, Creature, Faction, Map, Note, Quest, World
from app.models.map_projects import MapProject
from app.schemas.atlas import (
    AtlasOverview,
    AtlasProjectCard,
    AtlasViewRead,
    BreadcrumbItem,
    EntitySearchHit,
    HeroUpdate,
    LinkResolveRequest,
    PlayerProjectRead,
    ResolvedLink,
)
from app.services.atlas_links import resolve_links
from app.services import unexplored_mask
from app.services.atlas_visibility import player_document, rect_fully_unexplored
from app.services.map_publish import project_state

router = APIRouter(prefix="/atlas", tags=["atlas"])

MAX_DEPTH = 32


async def _cards(db: AsyncSession, projects: list[MapProject]) -> list[AtlasProjectCard]:
    if not projects:
        return []
    counts = dict(
        (await db.execute(
            select(MapProject.parent_project_id, func.count())
            .where(MapProject.parent_project_id.in_([p.id for p in projects]))
            .group_by(MapProject.parent_project_id)
        )).all()
    )
    out = []
    for p in projects:
        card = AtlasProjectCard.model_validate(p)
        card.child_count = counts.get(p.id, 0)
        parent = (p.document or {}).get("parent") if isinstance(p.document, dict) else None
        rect = parent.get("rect") if isinstance(parent, dict) else None
        if isinstance(rect, dict) and all(isinstance(rect.get(k), (int, float)) for k in ("x", "y", "width", "height")):
            card.parent_rect = {k: float(rect[k]) for k in ("x", "y", "width", "height")}
        out.append(card)
    return out


@router.get("/worlds/{world_id}", response_model=AtlasOverview)
async def atlas_overview(world_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    world = await get_or_404(db, World, world_id)
    projects = (await db.execute(
        select(MapProject)
        .where(MapProject.world_id == world_id, MapProject.mode == "atlas", MapProject.parent_project_id.is_(None))
        .order_by(MapProject.updated_at.desc(), MapProject.id)
    )).scalars().all()
    explicit = world.hero_project_id
    hero = explicit if explicit is not None else (projects[0].id if projects else None)
    return AtlasOverview(world_id=world_id, explicit_hero_id=explicit, hero_id=hero, maps=await _cards(db, list(projects)))


@router.put("/worlds/{world_id}/hero", response_model=AtlasOverview)
async def set_hero(world_id: uuid.UUID, payload: HeroUpdate, db: AsyncSession = Depends(get_db)):
    world = await get_or_404(db, World, world_id)
    if payload.project_id is not None:
        p = await get_or_404(db, MapProject, payload.project_id)
        if p.world_id != world_id or p.mode != "atlas":
            raise HTTPException(status_code=422, detail="the hero must be an atlas map of this world")
    world.hero_project_id = payload.project_id
    await db.commit()
    return await atlas_overview(world_id, db)


@router.post("/links/resolve", response_model=list[ResolvedLink])
async def resolve(payload: LinkResolveRequest, db: AsyncSession = Depends(get_db)):
    await get_or_404(db, World, payload.world_id)
    rows = await resolve_links(db, payload.world_id, [l.model_dump() for l in payload.links], player=payload.player)
    return [ResolvedLink(**r) for r in rows]


@router.get("/entities", response_model=list[EntitySearchHit])
async def search_entities(
    world_id: uuid.UUID,
    q: str = "",
    types: str = Query("article,npc,faction,quest,map,note,project"),
    limit: int = Query(20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
):
    """The pin picker: name search across the world and every one of its campaigns (4R).
    Prefix matches rank first, then name order."""
    await get_or_404(db, World, world_id)
    wanted = {t.strip() for t in types.split(",") if t.strip()}
    campaigns = {c.id: c for c in (await db.execute(select(Campaign).where(Campaign.world_id == world_id))).scalars().all()}
    camp_ids = list(campaigns)
    pat = f"%{q.strip()}%" if q.strip() else "%"
    hits: list[EntitySearchHit] = []

    def camp(cid: Optional[uuid.UUID]) -> dict:
        c = campaigns.get(cid) if cid else None
        return {"campaign_id": str(c.id) if c else None, "campaign_name": c.name if c else None}

    async def run(kind: str, stmt, sub=lambda r: None, cid=lambda r: None):
        for r in (await db.execute(stmt.limit(limit))).scalars().all():
            hits.append(EntitySearchHit(type=kind, id=str(r.id), name=r.name, subtitle=sub(r), **camp(cid(r))))

    if "article" in wanted:
        await run("article", select(Article).where(Article.world_id == world_id, Article.name.ilike(pat)), lambda r: r.category)
    if "project" in wanted:
        await run("project", select(MapProject).where(MapProject.world_id == world_id, MapProject.name.ilike(pat)), lambda r: r.mode)
    if camp_ids:
        if "npc" in wanted:
            await run("npc", select(Creature).where(Creature.campaign_id.in_(camp_ids), Creature.category == "npc", Creature.name.ilike(pat)), lambda r: r.profession, lambda r: r.campaign_id)
        if "faction" in wanted:
            await run("faction", select(Faction).where(Faction.campaign_id.in_(camp_ids), Faction.name.ilike(pat)), lambda r: r.faction_type, lambda r: r.campaign_id)
        if "quest" in wanted:
            await run("quest", select(Quest).where(Quest.campaign_id.in_(camp_ids), Quest.name.ilike(pat)), lambda r: r.status, lambda r: r.campaign_id)
        if "map" in wanted:
            await run("map", select(Map).where(Map.campaign_id.in_(camp_ids), Map.name.ilike(pat)), lambda r: r.setting, lambda r: r.campaign_id)
        if "note" in wanted:
            await run("note", select(Note).where(Note.campaign_id.in_(camp_ids), Note.name.ilike(pat)), lambda r: r.kind, lambda r: r.campaign_id)

    ql = q.strip().lower()
    hits.sort(key=lambda h: (0 if ql and h.name.lower().startswith(ql) else 1, h.name.lower()))
    return hits[:limit]


@router.get("/projects/{project_id}/breadcrumb", response_model=list[BreadcrumbItem])
async def breadcrumb(project_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    """Root first, this project last (world -> region -> city). Stops on a cycle or at MAX_DEPTH."""
    chain: list[BreadcrumbItem] = []
    seen: set[uuid.UUID] = set()
    cur: Optional[MapProject] = await get_or_404(db, MapProject, project_id)
    while cur is not None and cur.id not in seen and len(chain) < MAX_DEPTH:
        seen.add(cur.id)
        chain.append(BreadcrumbItem(id=cur.id, name=cur.name, slug=cur.slug))
        cur = await db.get(MapProject, cur.parent_project_id) if cur.parent_project_id else None
    return list(reversed(chain))


@router.get("/projects/{project_id}/children", response_model=list[AtlasProjectCard])
async def children(project_id: uuid.UUID, player: bool = False, db: AsyncSession = Depends(get_db)):
    """Detail maps of this map (their outlines on it). `player=true` drops the ones whose rect
    lies ENTIRELY under this map's blackout (Plan/10 GLB8) - the same rule `player_document`
    applies to a territory's detail link, so an unexplored city's outline never reaches players."""
    parent = await get_or_404(db, MapProject, project_id)
    rows = (await db.execute(
        select(MapProject).where(MapProject.parent_project_id == project_id).order_by(MapProject.name, MapProject.id)
    )).scalars().all()
    cards = await _cards(db, list(rows))
    doc = parent.document or {}
    if player and cards and unexplored_mask.unexplored_layer(doc):
        mask = await run_in_threadpool(unexplored_mask.load_mask, parent.id, doc)
        under = unexplored_mask.sampler(mask)
        cards = [c for c in cards if not rect_fully_unexplored(c.parent_rect, under)]
    return cards


VIEW_LAYER_KINDS = ("pins", "regions")


async def _player_doc(p: MapProject) -> dict:
    """THE player filter with the Unexplored sampler built from the tiles on disk (Plan/10 GLB2)."""
    doc = p.document or {}
    mask = await run_in_threadpool(unexplored_mask.load_mask, p.id, doc) if unexplored_mask.unexplored_layer(doc) else None
    return player_document(doc, unexplored_mask.sampler(mask))


def _mask_url(p: MapProject) -> Optional[str]:
    doc = p.document or {}
    return f"/atlas/projects/{p.id}/unexplored.png?rev={p.revision}" if unexplored_mask.has_hidden(doc) else None


@router.get("/projects/{project_id}/unexplored.png")
async def unexplored_png(project_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    """Plan/10 GLB2: the Unexplored mask at 1:16 (grayscale, 255 = unexplored). Only the shape of
    the blackout - player-safe. A map without one answers a 1x1 black PNG."""
    p = await get_or_404(db, MapProject, project_id)
    if p.mode != "atlas":
        raise HTTPException(status_code=404, detail="not an atlas map")
    doc = p.document or {}
    mask = await run_in_threadpool(unexplored_mask.load_mask, p.id, doc)
    png = await run_in_threadpool(unexplored_mask.mask_png, mask)
    return Response(content=png, media_type="image/png", headers={"Cache-Control": "private, max-age=60"})


def canvas_projection(doc: dict) -> str:
    """Plan/10 GLB3: "equirect" for a 2:1 globe map (document.canvas.projection), else "flat"."""
    canvas = doc.get("canvas") if isinstance(doc, dict) else None
    return "equirect" if isinstance(canvas, dict) and canvas.get("projection") == "equirect" else "flat"


@router.get("/projects/{project_id}/view", response_model=AtlasViewRead)
async def atlas_view(project_id: uuid.UUID, player: bool = False, db: AsyncSession = Depends(get_db)):
    p = await get_or_404(db, MapProject, project_id)
    if p.mode != "atlas":
        raise HTTPException(status_code=404, detail="not an atlas map")
    doc = p.document or {}
    if player:
        doc = await _player_doc(p)
    layers = [
        {k: layer.get(k) for k in ("id", "kind", "name", "visible", "gmOnly", "params")}
        for g in doc.get("groups") or []
        for layer in (g or {}).get("layers") or []
        if isinstance(layer, dict) and layer.get("kind") in VIEW_LAYER_KINDS
    ]
    pub = await project_state(db, p)
    side = pub["player"] if player else pub["gm"]
    return AtlasViewRead(
        published_revision=side["revision"] if side else None,
        edited_since_publish=pub["player_edited_since_publish"] if player else pub["edited_since_publish"],
        id=p.id, world_id=p.world_id, parent_project_id=p.parent_project_id, name=p.name, slug=p.slug,
        width=p.width, height=p.height, revision=p.revision,
        rendered_asset_id=None if player else p.rendered_asset_id, player_asset_id=p.player_asset_id,
        canvas=doc.get("canvas") or {"width": p.width, "height": p.height},
        layers=layers, pins=list(doc.get("pins") or []), regions=list(doc.get("regions") or []),
        parent=doc.get("parent") if isinstance(doc.get("parent"), dict) else None,
        unexplored_mask_url=_mask_url(p),
        projection=canvas_projection(doc),
    )


@router.get("/projects/{project_id}/player", response_model=PlayerProjectRead)
async def player_project(project_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    p = await get_or_404(db, MapProject, project_id)
    if p.mode != "atlas":
        raise HTTPException(status_code=404, detail="not an atlas map")
    return PlayerProjectRead(
        id=p.id, world_id=p.world_id, name=p.name, slug=p.slug, width=p.width, height=p.height,
        player_asset_id=p.player_asset_id, revision=p.revision, document=await _player_doc(p),
    )

