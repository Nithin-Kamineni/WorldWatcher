"""Atlas page, pin links and player-safe reads (map editor Phase 8, Plan/05 §5.2).

- `/atlas/worlds/{world_id}`: the Atlas page's list - top-level atlas maps + the hero (1R).
- `/atlas/links/resolve`: live names / previews / faction colours for pin and territory links,
  across every campaign of the world (4R), redacted for players (6R) - services/atlas_links.py.
- `/atlas/entities`: the pin picker's search, same scope.
- `/atlas/worlds/{world_id}/places`: Plan 12 S9 world-wide place search (every atlas map, every
  level, player-filtered on player reads) - services/atlas_places.py.
- `/atlas/worlds/{world_id}/book-plan`: F21 the printed atlas's map order (services/atlas_book.py;
  the book itself is `POST /jobs/atlas-book`, gathered by `gather_book` here).
- `/atlas/projects/{id}/water.png`: Plan 12 S9 open-sea mask for the living atlas -
  services/water_mask.py.
- `/atlas/projects/{id}/breadcrumb` and `/children`: nested detail maps (parent_project_id).
- `/atlas/projects/{id}/player`: the document through THE player filter
  (services/atlas_visibility.py) plus the player render only - never the GM render, GM-only
  layers or pins, note links, secret factions, trace images or import reports.
"""
import math
import os
import uuid
from typing import Optional

import numpy as np

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy import func, select
from starlette.concurrency import run_in_threadpool
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.utils import get_or_404
from app.core.config import settings
from app.core.database import get_db
from app.models import Article, Asset, Campaign, Creature, Faction, Map, Note, Quest, World
from app.models.map_projects import MapProject
from app.schemas.atlas import (
    AtlasBookPlanItem,
    AtlasOverview,
    AtlasPlaceHit,
    AtlasProjectCard,
    AtlasViewRead,
    BreadcrumbItem,
    EntitySearchHit,
    HeroUpdate,
    LinkResolveRequest,
    PlaceChainItem,
    PlayerProjectRead,
    ResolvedLink,
    UnexploredHiddenCounts,
    UnexploredInfo,
    UnexploredSummary,
)
from app.services.atlas_links import resolve_links
from app.services import atlas_book, atlas_places, unexplored_mask, water_mask
from app.services.atlas_visibility import gm_only_layer_ids, player_document, rect_fully_unexplored, unexplored_hidden_counts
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


#: Entities matched by name per kind before pins are scanned for links to them. Generous: a pin
#: hit is only found through this set, and the result is cut to `limit` afterwards anyway.
PLACE_ENTITY_CAP = 500
PIN_TYPE_LABELS = {"article": "Article", "npc": "NPC", "faction": "Faction", "quest": "Quest", "map": "Map", "note": "Note", "project": "Map"}


async def _entities_named(db: AsyncSession, world_id: uuid.UUID, pat: str, player: bool) -> set[tuple[str, str]]:
    """(type, lower-case id) of every pin-linkable entity of the world whose name matches - the
    same scope as `search_entities` (the world + every campaign of it). Notes never on player
    reads (a note-linked pin is GM-only; the player filter has dropped those pins already)."""
    camp_ids = list((await db.execute(select(Campaign.id).where(Campaign.world_id == world_id))).scalars().all())
    out: set[tuple[str, str]] = set()

    async def run(kind: str, stmt) -> None:
        for i in (await db.execute(stmt.limit(PLACE_ENTITY_CAP))).scalars().all():
            out.add((kind, str(i).lower()))

    await run("article", select(Article.id).where(Article.world_id == world_id, Article.name.ilike(pat)))
    await run("project", select(MapProject.id).where(MapProject.world_id == world_id, MapProject.name.ilike(pat)))
    if camp_ids:
        await run("npc", select(Creature.id).where(Creature.campaign_id.in_(camp_ids), Creature.category == "npc", Creature.name.ilike(pat)))
        await run("faction", select(Faction.id).where(Faction.campaign_id.in_(camp_ids), Faction.name.ilike(pat)))
        await run("quest", select(Quest.id).where(Quest.campaign_id.in_(camp_ids), Quest.name.ilike(pat)))
        await run("map", select(Map.id).where(Map.campaign_id.in_(camp_ids), Map.name.ilike(pat)))
        if not player:
            await run("note", select(Note.id).where(Note.campaign_id.in_(camp_ids), Note.name.ilike(pat)))
    return out


async def _place_indexes(db: AsyncSession, rows: list, player: bool) -> dict[uuid.UUID, atlas_places.PlaceIndex]:
    """Each project's searchable index, from the LRU when its revision is unchanged; documents are
    loaded (one query) only for the misses."""
    out: dict[uuid.UUID, atlas_places.PlaceIndex] = {}
    missing = []
    for r in rows:
        hit = atlas_places.cached(r.id, r.revision, player)
        if hit is not None:
            out[r.id] = hit
        else:
            missing.append(r)
    if missing:
        docs = dict((await db.execute(
            select(MapProject.id, MapProject.document).where(MapProject.id.in_([r.id for r in missing]))
        )).all())
        for r in missing:
            idx = await run_in_threadpool(atlas_places.build_index, r.id, docs.get(r.id) or {}, player)
            atlas_places.store(r.id, r.revision, player, idx)
            out[r.id] = idx
    return out


def _chains(rows) -> dict[uuid.UUID, list]:
    """Each project's chain of rows (top first, itself last), cut at a cycle or MAX_DEPTH like
    the breadcrumb."""
    by_id = {r.id: r for r in rows}
    chains: dict[uuid.UUID, list] = {}
    for r in rows:
        chain, seen, cur = [], set(), r
        while cur is not None and cur.id not in seen and len(chain) < MAX_DEPTH:
            seen.add(cur.id)
            chain.append(cur)
            cur = by_id.get(cur.parent_project_id) if cur.parent_project_id else None
        chains[r.id] = list(reversed(chain))
    return chains


def _blackout_dropped(chains: dict[uuid.UUID, list], indexes: dict[uuid.UUID, atlas_places.PlaceIndex]) -> set[uuid.UUID]:
    """Player reads (place search, the atlas book): the maps that are gone because some step down
    their chain - a detail map's rect - lies entirely under its parent's blackout; the same rule
    `/children?player=true` applies, so everything below such a map goes with it. `indexes` must
    be PLAYER indexes (they carry the blackout)."""
    out: set[uuid.UUID] = set()
    for pid, chain in chains.items():
        for parent, child in zip(chain, chain[1:]):
            under = indexes[parent.id].hidden_sampler()
            if under is not None and rect_fully_unexplored(indexes[child.id].parent_rect, under):
                out.add(pid)
                break
    return out


@router.get("/worlds/{world_id}/places", response_model=list[AtlasPlaceHit])
async def search_places(
    world_id: uuid.UUID,
    q: str = "",
    player: bool = False,
    limit: int = Query(20, ge=1, le=50),
    db: AsyncSession = Depends(get_db),
):
    """Plan 12 S9 (F14): find a place anywhere in the world - every atlas map at every level
    (parent_project_id chains): map names, labels, named territories and pins whose linked
    entity's name matches. Case-insensitive substring; prefix matches first, then shallower maps,
    then name.

    `player=true` searches what players get and nothing more: each document goes through THE
    player filter with its blackout (services/atlas_places.py builds the index from
    `player_document`), pin names come from `resolve_links(player=True)`, and a detail map that
    `/children?player=true` would drop - its rect entirely under its parent's blackout - is gone
    with every map below it."""
    await get_or_404(db, World, world_id)
    ql = " ".join(q.split()).lower()
    if not ql:
        return []
    rows = (await db.execute(
        select(MapProject.id, MapProject.name, MapProject.parent_project_id, MapProject.revision)
        .where(MapProject.world_id == world_id, MapProject.mode == "atlas")
    )).all()
    if not rows:
        return []
    indexes = await _place_indexes(db, list(rows), player)
    chains = _chains(rows)
    gone = _blackout_dropped(chains, indexes) if player else set()
    live = [r for r in rows if r.id not in gone]

    def match(name: str) -> bool:
        return ql in name.lower()

    found: list[tuple[str, str, str, str, uuid.UUID, Optional[float], Optional[float]]] = []
    for r in live:
        if match(r.name):
            found.append(("map", str(r.id), r.name, "Detail map" if r.parent_project_id else "Map", r.id, None, None))
        idx = indexes[r.id]
        for lab in idx.labels:
            if match(lab.text):
                found.append(("label", lab.id, lab.text, lab.subtitle, r.id, lab.x, lab.y))
        for reg in idx.regions:
            if match(reg.name):
                found.append(("territory", reg.id, reg.name, reg.subtitle, r.id, reg.x, reg.y))

    # Pins: entities by name first, then the pins that link to them; the live (and, for
    # players, redacted) names of only those few come from the resolver.
    entities = await _entities_named(db, world_id, f"%{ql}%", player)
    if entities:
        pin_hits = [(r.id, pin) for r in live for pin in indexes[r.id].pins if (pin.link_type, pin.link_id) in entities]
        if pin_hits:
            links = [{"type": pin.link_type, "id": pin.link_id} for _, pin in pin_hits]
            resolved = {(x["type"], x["id"]): x for x in await resolve_links(db, world_id, links, player=player)}
            for pid, pin in pin_hits:
                res = resolved.get((pin.link_type, pin.link_id))
                if not res or res.get("missing") or not res.get("name") or not match(res["name"]):
                    continue
                kind = PIN_TYPE_LABELS.get(pin.link_type, pin.link_type.title())
                sub = f"{kind} · {pin.group}" if pin.group else kind
                found.append(("pin", pin.id, res["name"], sub, pid, pin.x, pin.y))

    found.sort(key=lambda h: (0 if h[2].lower().startswith(ql) else 1, len(chains[h[4]]), h[2].lower(), h[0], h[1]))
    return [
        AtlasPlaceHit(
            kind=kind, id=item_id, name=name, subtitle=sub, project_id=pid, x=x, y=y,
            chain=[PlaceChainItem(id=c.id, name=c.name) for c in chains[pid]],
        )
        for kind, item_id, name, sub, pid, x, y in found[:limit]
    ]


async def _book_plan(db: AsyncSession, world: World, player: bool):
    """F21: (plan in book order - atlas_book.order_maps -, live rows by id, player indexes or {})."""
    rows = (await db.execute(
        select(MapProject.id, MapProject.name, MapProject.parent_project_id, MapProject.revision,
               MapProject.width, MapProject.height, MapProject.rendered_asset_id, MapProject.player_asset_id)
        .where(MapProject.world_id == world.id, MapProject.mode == "atlas")
    )).all()
    indexes = await _place_indexes(db, list(rows), True) if player and rows else {}
    gone = _blackout_dropped(_chains(rows), indexes) if player else set()
    live = [r for r in rows if r.id not in gone]
    nodes = [{"id": r.id, "name": r.name, "parent_id": r.parent_project_id} for r in live]
    return atlas_book.order_maps(nodes, world.hero_project_id, MAX_DEPTH), {r.id: r for r in live}, indexes


def _render_id(row, player: bool) -> Optional[uuid.UUID]:
    """The render a book prints: the GM render, or for players what `/view?player=true` serves."""
    return row.player_asset_id if player else row.rendered_asset_id


@router.get("/worlds/{world_id}/book-plan", response_model=list[AtlasBookPlanItem])
async def book_plan(world_id: uuid.UUID, player: bool = False, db: AsyncSession = Depends(get_db)):
    """F21 atlas book: every atlas map of the world in book order - the hero, then the other
    top-level maps by name, each followed by its detail maps by name (depth first). `player=true`
    leaves out what the place search leaves out (detail maps entirely under their parent's
    blackout, and everything below them) and reports the player render."""
    world = await get_or_404(db, World, world_id)
    plan, rows, _ = await _book_plan(db, world, player)
    return [
        AtlasBookPlanItem(
            id=p["id"], name=p["name"], parent_id=rows[p["id"]].parent_project_id, depth=p["depth"],
            chain=[PlaceChainItem(**c) for c in p["chain"]],
            has_render=_render_id(rows[p["id"]], player) is not None,
            width=rows[p["id"]].width, height=rows[p["id"]].height,
        )
        for p in plan
    ]


def _decode_book_pngs(payload) -> tuple[dict, dict]:
    """Every base64 PNG of an atlas-book request -> (legends by map index, (overlay, legend) by
    view index), or atlas_book.BookError. Blocking."""
    legends = {}
    for i, m in enumerate(payload.maps):
        if m.legend_png:
            legends[i] = atlas_book.decode_png(m.legend_png, f"maps[{i}].legend_png")
    views = {}
    for i, v in enumerate(payload.views):
        ov = atlas_book.decode_png(v.overlay_png, f"views[{i}].overlay_png")
        leg = atlas_book.decode_png(v.legend_png, f"views[{i}].legend_png") if v.legend_png else None
        views[i] = (ov, leg)
    return legends, views


async def gather_book(db: AsyncSession, world: World, payload) -> list[atlas_book.BookMap]:
    """F21: check an atlas-book request against the world and gather what the book draws - each
    map's render path, legend, views and named places (labels, named territories, linked pins by
    their LIVE name), all from player data on a player book. Raises atlas_book.BookError (-> 400)."""
    BookError = atlas_book.BookError
    if not payload.maps:
        raise BookError("Pick at least one map")
    if len(payload.maps) > atlas_book.MAX_MAPS:
        raise BookError(f"A book holds at most {atlas_book.MAX_MAPS} maps")
    if len(payload.views) > atlas_book.MAX_VIEWS:
        raise BookError(f"A book holds at most {atlas_book.MAX_VIEWS} map views")
    ids = [m.project_id for m in payload.maps]
    if len(set(ids)) != len(ids):
        raise BookError("A map is listed twice")
    for v in payload.views:
        if v.project_id not in ids:
            raise BookError(f"The view '{v.title}' is of a map that is not in the book")
    legends, views = await run_in_threadpool(_decode_book_pngs, payload)

    player = payload.player
    plan, rows, indexes = await _book_plan(db, world, player)
    planned = {p["id"]: p for p in plan}
    for pid in ids:
        if pid not in planned:
            p = await db.get(MapProject, pid) if player else None
            if p is not None and p.world_id == world.id and p.mode == "atlas":
                raise BookError(f"'{p.name}' is not in the players' atlas (it lies under the blackout)")
            raise BookError(f"Map {pid} is not an atlas map of this world")
        if _render_id(rows[pid], player) is None:
            raise BookError(f"'{rows[pid].name}' has no {'player ' if player else ''}render yet - publish it first")
    render_ids = {_render_id(rows[pid], player) for pid in ids}
    assets = {a.id: a for a in (await db.execute(select(Asset).where(Asset.id.in_(render_ids)))).scalars().all()}
    root = os.path.abspath(settings.assets_dir)

    def render_path(pid) -> str:
        a = assets.get(_render_id(rows[pid], player))
        full = os.path.normpath(os.path.join(root, (a.storage_path if a else "") or ""))
        if a is None or not full.startswith(root) or not os.path.isfile(full):
            raise BookError(f"The render of '{rows[pid].name}' is missing on disk")
        return full

    if not player:
        indexes = await _place_indexes(db, [rows[pid] for pid in ids], False)
    links = [{"type": pin.link_type, "id": pin.link_id} for pid in ids for pin in indexes[pid].pins]
    resolved = {(x["type"], x["id"]): x for x in await resolve_links(db, world.id, links, player=player)} if links else {}

    out: list[atlas_book.BookMap] = []
    for i, pid in enumerate(ids):
        row, idx = rows[pid], indexes[pid]
        places = [atlas_book.Place(lab.text, lab.subtitle, lab.x, lab.y) for lab in idx.labels]
        places += [atlas_book.Place(reg.name, reg.subtitle, reg.x, reg.y) for reg in idx.regions if reg.x is not None and reg.y is not None]
        for pin in idx.pins:
            res = resolved.get((pin.link_type, pin.link_id))
            if res and not res.get("missing") and res.get("name"):
                places.append(atlas_book.Place(res["name"], PIN_TYPE_LABELS.get(pin.link_type, pin.link_type.title()), pin.x, pin.y))
        leg = legends.get(i)
        bm = atlas_book.BookMap(
            id=pid, name=row.name, depth=planned[pid]["depth"], chain=[c["name"] for c in planned[pid]["chain"][:-1]],
            render_path=render_path(pid), width=row.width, height=row.height,
            legend=leg[0] if leg else None, legend_size=(leg[1], leg[2]) if leg else None, places=places,
        )
        for vi, v in enumerate(payload.views):
            if v.project_id == pid:
                ov, vleg = views[vi]
                bm.views.append(atlas_book.BookView(
                    title=v.title, overlay=ov[0], opacity=v.opacity,
                    legend=vleg[0] if vleg else None, legend_size=(vleg[1], vleg[2]) if vleg else None,
                ))
        out.append(bm)
    return out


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


def _player_land(doc: dict) -> bool:
    """Does the map have a land layer players get? (A GM-only land layer loses its tiles in the
    player filter, so for players it is as good as none.)"""
    layer = water_mask.land_layer(doc)
    return layer is not None and layer.get("id") not in gm_only_layer_ids(doc)


def _water_url(p: MapProject, player: bool) -> Optional[str]:
    doc = p.document or {}
    if not (_player_land(doc) if player else water_mask.land_layer(doc) is not None):
        return None
    return f"/atlas/projects/{p.id}/water.png?rev={p.revision}" + ("&player=true" if player else "")


@router.get("/projects/{project_id}/water.png")
async def water_png(project_id: uuid.UUID, player: bool = False, db: AsyncSession = Depends(get_db)):
    """Plan 12 S9 (F18 living atlas): where the open sea is, 1:16 grayscale PNG (255 = sea, 0 =
    land; freshwater is not sea) from the land tiles on disk - services/water_mask.py. On player
    reads every px under the Unexplored blackout is 0, so the shimmer never traces a hidden coast.
    A map without a land layer answers a 1x1 black PNG, like unexplored.png."""
    p = await get_or_404(db, MapProject, project_id)
    if p.mode != "atlas":
        raise HTTPException(status_code=404, detail="not an atlas map")
    doc = p.document or {}
    if player and not _player_land(doc):
        doc = {k: v for k, v in doc.items() if k != "groups"}  # no land layer -> the 1x1 answer
    mask = await _load_mask(p) if player else None
    png = await run_in_threadpool(water_mask.water_png, p.id, doc, mask)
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
        water_mask_url=_water_url(p, player),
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

