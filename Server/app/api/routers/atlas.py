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
import math
import uuid
from typing import Optional

import numpy as np

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy import func, select
from starlette.concurrency import run_in_threadpool
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.utils import get_or_404
from app.core.database import get_db
from app.models import Article, Asset, Campaign, Creature, Faction, Map, Note, Quest, World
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
    UnexploredHiddenCounts,
    UnexploredInfo,
    UnexploredSummary,
)
from app.services.atlas_links import resolve_links
from app.services import unexplored_mask
from app.services.atlas_visibility import player_document, rect_fully_unexplored, unexplored_hidden_counts
from app.services.map_publish import project_state, read_state

router = APIRouter(prefix="/atlas", tags=["atlas"])

MAX_DEPTH = 32


_FRAME_KEYS = ("lat0", "lon0", "kmPerPx", "parentWidth", "parentHeight", "equatorKm", "childWidth", "childHeight")


def _parent_frame(frame) -> Optional[dict]:
    """Plan 12 S5: a globe child's frame (document.parent.frame, editor/core/atlas/geoFrame.ts),
    so the parent can draw its TRUE outline. Only the projection numbers - geometry already implied
    by parent_rect, so it is as player-safe as the rect. Anything malformed -> None (the rect)."""
    if not isinstance(frame, dict) or frame.get("kind") != "globe":
        return None
    vals = {k: frame.get(k) for k in _FRAME_KEYS}
    if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in vals.values()):
        return None
    if any(vals[k] <= 0 for k in ("kmPerPx", "parentWidth", "parentHeight", "equatorKm", "childWidth", "childHeight")):
        return None
    return {"kind": "globe", **{k: float(v) for k, v in vals.items()}}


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
    # UI7: the cards' "changed since publish" dot - the same revision compare as the viewer's
    # chip (services/map_publish.py), one query for every card's render asset.
    asset_ids = {p.rendered_asset_id for p in projects if p.rendered_asset_id}
    assets = {a.id: a for a in (await db.execute(select(Asset).where(Asset.id.in_(asset_ids)))).scalars().all()} if asset_ids else {}
    out = []
    for p in projects:
        card = AtlasProjectCard.model_validate(p)
        card.child_count = counts.get(p.id, 0)
        gm = read_state(assets.get(p.rendered_asset_id), p.id, "gm") if p.rendered_asset_id else None
        card.published_revision = gm["revision"] if gm else None
        card.edited_since_publish = gm is not None and gm["revision"] < p.revision
        parent = (p.document or {}).get("parent") if isinstance(p.document, dict) else None
        rect = parent.get("rect") if isinstance(parent, dict) else None
        if isinstance(rect, dict) and all(isinstance(rect.get(k), (int, float)) for k in ("x", "y", "width", "height")):
            card.parent_rect = {k: float(rect[k]) for k in ("x", "y", "width", "height")}
            card.parent_frame = _parent_frame(parent.get("frame"))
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


async def _load_mask(p: MapProject) -> Optional[unexplored_mask.UnexploredMask]:
    doc = p.document or {}
    return await run_in_threadpool(unexplored_mask.load_mask, p.id, doc) if unexplored_mask.unexplored_layer(doc) else None


async def _player_doc(p: MapProject, mask: Optional[unexplored_mask.UnexploredMask] = None) -> dict:
    """THE player filter with the Unexplored sampler built from the tiles on disk (Plan/10 GLB2)."""
    doc = p.document or {}
    if mask is None:
        mask = await _load_mask(p)
    return player_document(doc, unexplored_mask.sampler(mask))


UNEXPLORED_STYLES = ("parchment", "black", "mist")


def unexplored_fraction(mask: unexplored_mask.UnexploredMask, equirect: bool) -> float:
    """Plan/10 GLB-S3: the share of the map's AREA under the blackout (mask px >= 128), 0..1. On a
    globe map each mask row is weighted by cos(latitude) - an equirect row near a pole is a sliver
    of the sphere - so "46%" means 46% of the world's surface. Only the canvas's own px count (the
    mask's last row / column can overhang it by the 1:4 rounding)."""
    data = mask.data
    mh = min(data.shape[0], max(1, math.ceil(mask.height * mask.scale)))
    mw = min(data.shape[1], max(1, math.ceil(mask.width * mask.scale)))
    hidden = (data[:mh, :mw] >= unexplored_mask.UNEXPLORED_THRESHOLD)
    if not equirect:
        return float(hidden.mean()) if hidden.size else 0.0
    rows = hidden.mean(axis=1)
    y = (np.arange(mh, dtype=np.float64) + 0.5) / mask.scale  # row centres, image px
    lat = np.clip(90.0 - (y / mask.height) * 180.0, -90.0, 90.0)
    w = np.cos(np.radians(lat))
    total = float(w.sum())
    return float((rows * w).sum() / total) if total > 0 else 0.0


def _unexplored_info(doc: dict, mask: Optional[unexplored_mask.UnexploredMask]) -> Optional[UnexploredInfo]:
    layer = unexplored_mask.unexplored_layer(doc)
    if layer is None or mask is None:
        return None
    params = layer.get("params") if isinstance(layer.get("params"), dict) else {}
    style = params.get("style") if params.get("style") in UNEXPLORED_STYLES else "parchment"
    frac = unexplored_fraction(mask, canvas_projection(doc) == "equirect")
    return UnexploredInfo(fraction=round(frac, 4), style=style)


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
    full = p.document or {}
    mask = await _load_mask(p)
    doc = await _player_doc(p, mask) if player else full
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
        unexplored=_unexplored_info(full, mask),
    )


@router.get("/projects/{project_id}/unexplored/summary", response_model=UnexploredSummary)
async def unexplored_summary(project_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    """Plan/10 GLB-S3, GM ONLY: the blackout's share of the map and how many pins, labels,
    territories and detail maps it hides from players - THE player filter run here, never counted
    by the client. The Atlas viewer reads it for its legend and the player preview's banner.
    Player-facing reads (`/view?player=true`, `/player`, `/children?player=true`) never carry
    these counts: the number alone would tell a player something is out there. When players get
    their own login (checklist PV), this route is GM-gated like the GM view."""
    p = await get_or_404(db, MapProject, project_id)
    if p.mode != "atlas":
        raise HTTPException(status_code=404, detail="not an atlas map")
    doc = p.document or {}
    mask = await _load_mask(p)
    if mask is None:
        return UnexploredSummary()
    under = unexplored_mask.sampler(mask)
    counts = unexplored_hidden_counts(doc, under)
    kids = (await db.execute(select(MapProject).where(MapProject.parent_project_id == project_id))).scalars().all()
    detail = sum(1 for c in await _cards(db, list(kids)) if rect_fully_unexplored(c.parent_rect, under))
    return UnexploredSummary(unexplored=_unexplored_info(doc, mask), hidden=UnexploredHiddenCounts(**counts, detail_maps=detail))


@router.get("/projects/{project_id}/player", response_model=PlayerProjectRead)
async def player_project(project_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    p = await get_or_404(db, MapProject, project_id)
    if p.mode != "atlas":
        raise HTTPException(status_code=404, detail="not an atlas map")
    return PlayerProjectRead(
        id=p.id, world_id=p.world_id, name=p.name, slug=p.slug, width=p.width, height=p.height,
        player_asset_id=p.player_asset_id, revision=p.revision, document=await _player_doc(p),
    )

