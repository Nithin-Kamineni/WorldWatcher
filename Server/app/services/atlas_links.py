"""The atlas entity-link resolver (map editor Phase 8, Plan/05 §5.2).

Pins and territories store links (`{type, id}` / `factionId`), never names. `resolve_links` turns a
batch of links into what the Atlas viewer and the editor show: the entity's LIVE name, a short
preview, a faction's colour - or `missing: True` when the entity is gone or isn't in this world.

- Campaign-scoped kinds (npc, faction, quest, map, note) are searched across EVERY campaign of the
  world (decided 2026-11-29, 4R) and report their campaign for the preview's chip.
- `player=True` redacts (6R): an article's excerpt only when its visibility is 'player' or
  'published'; an NPC is name + portrait only (never secrets, notes, history); notes resolve as
  missing (a note-linked pin is GM-only anyway - services/atlas_visibility.py); a quest keeps its
  name and status, never its notes. GM requests get everything the GM can open.

Mirrors `faction_fallback_colour` with the client's `factionFallbackColour` (links.ts): same
FNV-1a hash, same palette - pinned by the same golden value on both sides.
"""
import html
import re
import uuid
from collections import defaultdict
from typing import Any, Iterable, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Article, Campaign, Creature, Faction, Map, MapFloor, Note, Quest
from app.models.map_projects import MapProject

PIN_ENTITY_TYPES = ("article", "npc", "faction", "quest", "map", "note", "project")

FACTION_PALETTE = (
    "#b23a2a", "#2f5d8a", "#3f7a3a", "#c08a1e", "#6b3f7a", "#a0522d",
    "#2f6f6a", "#8a2f4f", "#5a6b2f", "#3b4a7a", "#9a6b2f", "#4f4f4f",
)
PLAYER_ARTICLE_VISIBILITY = ("player", "published")
EXCERPT_CHARS = 240
_TAG = re.compile(r"<[^>]+>")
_WS = re.compile(r"\s+")
_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")


def fnv1a(s: str) -> int:
    h = 0x811C9DC5
    for ch in s:
        h ^= ord(ch)
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


def faction_fallback_colour(faction_id: str) -> str:
    return FACTION_PALETTE[fnv1a(faction_id.lower()) % len(FACTION_PALETTE)]


def faction_colour(f: Faction) -> str:
    return f.color if f.color and _HEX.match(f.color) else faction_fallback_colour(str(f.id))


def excerpt(text: Optional[str], n: int = EXCERPT_CHARS) -> str:
    if not text:
        return ""
    plain = _WS.sub(" ", html.unescape(_TAG.sub(" ", text))).strip()
    return plain if len(plain) <= n else plain[: n - 1].rstrip() + "…"


def _missing(t: str, i: str) -> dict[str, Any]:
    return {"type": t, "id": i, "missing": True, "name": None, "player_visible": False}


def _ids(raw: Iterable[str]) -> list[uuid.UUID]:
    out = []
    for s in raw:
        try:
            out.append(uuid.UUID(s))
        except (ValueError, TypeError):
            continue
    return out


async def resolve_links(
    db: AsyncSession, world_id: uuid.UUID, links: list[dict[str, str]], player: bool = False
) -> list[dict[str, Any]]:
    """One row per requested link, in request order (duplicates collapsed)."""
    wanted: dict[str, set[str]] = defaultdict(set)
    order: list[tuple[str, str]] = []
    for link in links:
        t, i = link.get("type"), str(link.get("id", "")).lower()
        if t not in PIN_ENTITY_TYPES or (t, i) in order:
            continue
        order.append((t, i))
        wanted[t].add(i)

    campaigns = {
        c.id: c
        for c in (await db.execute(select(Campaign).where(Campaign.world_id == world_id))).scalars().all()
    }
    camp_ids = list(campaigns)
    found: dict[tuple[str, str], dict[str, Any]] = {}

    def camp(cid: Optional[uuid.UUID]) -> dict[str, Any]:
        c = campaigns.get(cid) if cid else None
        return {"campaign_id": str(c.id) if c else None, "campaign_name": c.name if c else None}

    if wanted["article"]:
        rows = (await db.execute(
            select(Article).where(Article.id.in_(_ids(wanted["article"])), Article.world_id == world_id)
        )).scalars().all()
        for a in rows:
            visible = a.visibility in PLAYER_ARTICLE_VISIBILITY
            found[("article", str(a.id))] = {
                "name": a.name, "slug": a.slug, "subtitle": a.category,
                "image_asset_id": str(a.cover_image_asset_id) if a.cover_image_asset_id else None,
                "excerpt": excerpt(a.body) if (visible or not player) else "",
                "player_visible": visible,
            }

    if wanted["npc"] and camp_ids:
        rows = (await db.execute(
            select(Creature).where(Creature.id.in_(_ids(wanted["npc"])), Creature.campaign_id.in_(camp_ids))
        )).scalars().all()
        for c in rows:
            sub = " · ".join(x for x in (c.profession, c.creature_type) if x) or None
            row = {
                "name": c.name, "slug": c.slug, "subtitle": sub,
                "image_asset_id": str(c.portrait_asset_id) if c.portrait_asset_id else None,
                "player_visible": True, **camp(c.campaign_id),
            }
            if player:
                row["excerpt"] = ""
            else:
                row["excerpt"] = excerpt(c.description or c.appearance or c.history)
                row["facts"] = [{"label": k, "value": v} for k, v in (("Importance", c.importance), ("Relation", c.relation)) if v]
            found[("npc", str(c.id))] = row

    if wanted["faction"] and camp_ids:
        rows = (await db.execute(
            select(Faction).where(Faction.id.in_(_ids(wanted["faction"])), Faction.campaign_id.in_(camp_ids))
        )).scalars().all()
        for f in rows:
            row = {
                "name": f.name, "subtitle": f.faction_type, "colour": faction_colour(f),
                "image_asset_id": str(f.image_asset_id) if f.image_asset_id else None,
                "excerpt": excerpt(f.description), "player_visible": True, **camp(f.campaign_id),
            }
            if not player:
                row["facts"] = [{"label": "Power", "value": str(f.power_label or f.power)}, {"label": "Influence", "value": f.influence}]
            found[("faction", str(f.id))] = row

    if wanted["quest"] and camp_ids:
        rows = (await db.execute(
            select(Quest).where(Quest.id.in_(_ids(wanted["quest"])), Quest.campaign_id.in_(camp_ids))
        )).scalars().all()
        for q in rows:
            found[("quest", str(q.id))] = {
                "name": q.name, "subtitle": (q.status or "").replace("_", " ") or None,
                "excerpt": excerpt(q.description), "player_visible": True, **camp(q.campaign_id),
            }

    if wanted["map"] and camp_ids:
        rows = (await db.execute(
            select(Map).where(Map.id.in_(_ids(wanted["map"])), Map.campaign_id.in_(camp_ids))
        )).scalars().all()
        floors = {}
        prim = [m.primary_floor_id for m in rows if m.primary_floor_id]
        if prim:
            floors = {f.id: f for f in (await db.execute(select(MapFloor).where(MapFloor.id.in_(prim)))).scalars().all()}
        for m in rows:
            fl = floors.get(m.primary_floor_id)
            found[("map", str(m.id))] = {
                "name": m.name, "slug": m.slug, "subtitle": m.setting,
                "image_asset_id": str(fl.background_asset_id) if fl else None,
                "excerpt": excerpt(m.description), "player_visible": True, **camp(m.campaign_id),
            }

    if wanted["note"] and camp_ids and not player:
        rows = (await db.execute(
            select(Note).where(Note.id.in_(_ids(wanted["note"])), Note.campaign_id.in_(camp_ids))
        )).scalars().all()
        for n in rows:
            found[("note", str(n.id))] = {
                "name": n.name, "slug": n.slug, "subtitle": n.kind,
                "excerpt": excerpt(n.body), "player_visible": False, **camp(n.campaign_id),
            }

    if wanted["project"]:
        rows = (await db.execute(
            select(MapProject).where(MapProject.id.in_(_ids(wanted["project"])), MapProject.world_id == world_id)
        )).scalars().all()
        for p in rows:
            found[("project", str(p.id))] = {
                "name": p.name, "slug": p.slug, "subtitle": "Detail map" if p.parent_project_id else "Atlas map",
                "image_asset_id": str(p.thumbnail_asset_id or p.rendered_asset_id) if (p.thumbnail_asset_id or p.rendered_asset_id) else None,
                "player_visible": True,
            }

    out = []
    for t, i in order:
        row = found.get((t, i))
        out.append({"type": t, "id": i, "missing": False, **row} if row else _missing(t, i))
    return out
