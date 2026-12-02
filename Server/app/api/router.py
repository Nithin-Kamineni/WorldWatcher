"""Aggregates every resource router under a single /api prefix."""
from fastapi import APIRouter

from app.api.routers import (
    articles,
    assets,
    atlas,
    bastions,
    battlemap_send,
    campaigns,
    categories,
    characters,
    combats,
    conditions,
    creatures,
    effects,
    encounters,
    entity_revisions,
    external,
    factions,
    generators,
    items,
    locations,
    map_chat,
    map_library,
    map_tokens,
    maps,
    notes,
    quests,
    random_bank,
    random_tables,
    raw_entities,
    search,
    item_usage,
    jobs,
    map_projects,
    map_templates,
    editor_themes,
    map_publish,
    editor_assets,
    editor_fonts,
    editor_textures,
    session_chats,
    slugs,
    sources,
    spells,
    table_formats,
    table_top,
    tags,
    token_library,
    vtt,
    wall_detect,
    wonderdraft,
    worlds,
)

api_router = APIRouter(prefix="/api")

api_router.include_router(worlds.router)
api_router.include_router(slugs.router)
api_router.include_router(campaigns.router)
api_router.include_router(articles.router)
api_router.include_router(articles.folders_router)
api_router.include_router(characters.router)
api_router.include_router(locations.router)
api_router.include_router(factions.router)
api_router.include_router(quests.router)
api_router.include_router(bastions.facilities_router)
api_router.include_router(bastions.router)
api_router.include_router(notes.router)
api_router.include_router(notes.folders_router)
api_router.include_router(item_usage.router)
api_router.include_router(session_chats.router)
api_router.include_router(map_chat.router)
api_router.include_router(entity_revisions.router)

api_router.include_router(creatures.router)
api_router.include_router(spells.router)
api_router.include_router(items.router)
api_router.include_router(conditions.router)
api_router.include_router(effects.router)
api_router.include_router(sources.router)
api_router.include_router(random_bank.router)

api_router.include_router(maps.router)
api_router.include_router(maps.floors_router)
api_router.include_router(map_library.router)
api_router.include_router(battlemap_send.router)
api_router.include_router(map_tokens.floor_tokens_router)
api_router.include_router(map_tokens.tokens_router)
api_router.include_router(map_tokens.floor_shapes_router)
api_router.include_router(map_tokens.shapes_router)
api_router.include_router(token_library.router)
api_router.include_router(map_projects.router)
api_router.include_router(map_templates.router)
api_router.include_router(editor_themes.router)
api_router.include_router(map_publish.router)
api_router.include_router(atlas.router)
api_router.include_router(table_top.router)  # Plan 12 S10: calendar, table state, terrain grid
# Before jobs.router: its /jobs/wonderdraft-import paths must win over /jobs/{job_id}.
api_router.include_router(wonderdraft.router)
api_router.include_router(jobs.router)
api_router.include_router(editor_textures.router)
api_router.include_router(editor_assets.router)
api_router.include_router(editor_fonts.router)
api_router.include_router(vtt.router)  # Phase 7: Universal VTT (.dd2vtt) export / import
api_router.include_router(wall_detect.router)  # Phase 7: OpenCV walls from an uploaded editor render

api_router.include_router(encounters.router)
api_router.include_router(combats.router)

api_router.include_router(categories.router)
api_router.include_router(tags.router)
api_router.include_router(table_formats.router)
api_router.include_router(random_tables.router)
api_router.include_router(generators.router)

api_router.include_router(assets.router)
api_router.include_router(raw_entities.router)
api_router.include_router(search.router)
api_router.include_router(external.router)
