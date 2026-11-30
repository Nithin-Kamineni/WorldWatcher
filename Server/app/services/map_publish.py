"""Publishing an atlas map (map editor Phase 8, decided 8R): the GM render + the player render,
"edited since last publish", and the live-update room.

**Publish = up to two exports.** The GM render is `map_projects.rendered_asset_id` (as any
export); the player render is `map_projects.player_asset_id`, rendered by the editor with every
GM-only layer hidden (Client `editor/io/publisher.ts`). A map with no GM-only layer renders once
and points both columns at the same asset (job variant `both`).

**Where "published at revision N" lives - no new column.** On the render ASSET's `raw_data`:

    raw_data["publish"] = {"<project_id>": {"gm":     {"revision": 12, "key": "...", "at": iso},
                                            "player": {"revision": 12, "key": "...", "at": iso}}}

keyed per project because assets are content-addressed (two projects that render the same bytes
share a row). `key` is the editor's RENDER KEY (`editor/core/atlas/renderKey.ts`): a hash of
everything that changes the picture - not pins (a live overlay), not layer names, not trace
images. That is what keeps a session of pin editing from re-rendering an 8K map twice on the way
out: the editor sees the key unchanged and only STAMPS the newer revision (`stamp`, which checks
the key matches the stored one - a stale render can never be stamped current).

`edited_since_publish` = the project's revision is past the published one (or nothing is
published). `updated_at` vs the asset's `created_at` was rejected: a content-addressed asset can
be older than the edit that re-created its exact bytes (edit, undo, publish).

**Live updates** (`room`): every PATCH / snapshot restore broadcasts `project-saved` and every
publish / stamp `project-published` into `map-project-<id>`. The messages carry ids and revision
numbers ONLY - the same room serves a future player view, and the client refetches its own
(filtered) view. Nothing GM-only ever rides on the socket.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any, Literal, Optional

from sqlalchemy.ext.asyncio import AsyncSession

from app.ws.manager import manager

Variant = Literal["gm", "player", "both"]

SPLIT_REQUIRED = (
    "this map has unexplored areas (the Unexplored layer): publish the GM and player renders separately - "
    "the player render draws the blackout, the GM render leaves it out"
)


def requires_split(document: Any) -> bool:
    """Plan/10 GLB2: an Unexplored layer with any hidden pixel forces the GM / player split - a
    `both` render (the GM picture) would show players what the blackout hides. The editor's
    planner (core/atlas/renderKey.ts `split`) already does this; this is the server's guard."""
    from app.services.unexplored_mask import has_hidden

    return isinstance(document, dict) and has_hidden(document)


def room(project_id: uuid.UUID | str) -> str:
    return f"map-project-{project_id}"


def read_state(asset: Any, project_id: uuid.UUID | str, side: Literal["gm", "player"]) -> Optional[dict[str, Any]]:
    """`{revision, key, at}` this asset was published as for `project_id`, or None."""
    if asset is None or not isinstance(getattr(asset, "raw_data", None), dict):
        return None
    pub = asset.raw_data.get("publish")
    entry = pub.get(str(project_id)) if isinstance(pub, dict) else None
    state = entry.get(side) if isinstance(entry, dict) else None
    if not isinstance(state, dict) or not isinstance(state.get("revision"), int):
        return None
    return {"revision": state["revision"], "key": state.get("key"), "at": state.get("at")}


def write_state(asset: Any, project_id: uuid.UUID | str, side: Literal["gm", "player"], revision: int, key: Optional[str]) -> None:
    """Record (or advance) a publish on the asset row. Reassigns raw_data so SQLAlchemy sees the
    JSONB change."""
    raw = dict(asset.raw_data) if isinstance(asset.raw_data, dict) else {}
    pub = dict(raw.get("publish")) if isinstance(raw.get("publish"), dict) else {}
    entry = dict(pub.get(str(project_id))) if isinstance(pub.get(str(project_id)), dict) else {}
    entry[side] = {"revision": int(revision), "key": key, "at": datetime.now(timezone.utc).isoformat()}
    pub[str(project_id)] = entry
    raw["publish"] = pub
    asset.raw_data = raw


async def lock_asset(db: AsyncSession, asset_id: Optional[uuid.UUID]) -> Any:
    """The asset row, locked FOR UPDATE and re-read: `raw_data["publish"]` is a read-modify-write
    on a row two projects can share (identical renders are one content-addressed asset), so two
    publishes finishing together must not lose one project's entry."""
    from sqlalchemy import select

    from app.models import Asset

    if asset_id is None:
        return None
    stmt = select(Asset).where(Asset.id == asset_id).with_for_update().execution_options(populate_existing=True)
    return (await db.execute(stmt)).scalar_one_or_none()


async def project_state(db: AsyncSession, project: Any) -> dict[str, Any]:
    """The publish state the editor and the Atlas viewer read."""
    from app.models import Asset

    gm_asset = await db.get(Asset, project.rendered_asset_id) if project.rendered_asset_id else None
    pl_asset = await db.get(Asset, project.player_asset_id) if project.player_asset_id else None
    gm = read_state(gm_asset, project.id, "gm")
    player = read_state(pl_asset, project.id, "player")
    return {
        "project_id": project.id,
        "revision": project.revision,
        "rendered_asset_id": project.rendered_asset_id,
        "player_asset_id": project.player_asset_id,
        "gm": gm,
        "player": player,
        "edited_since_publish": gm is None or gm["revision"] < project.revision,
        "player_edited_since_publish": player is None or player["revision"] < project.revision,
    }


async def broadcast_saved(project_id: uuid.UUID, revision: int) -> None:
    await manager.broadcast(room(project_id), {"type": "project-saved", "project_id": str(project_id), "revision": revision})


async def broadcast_published(project_id: uuid.UUID, revision: Optional[int], variant: str) -> None:
    await manager.broadcast(
        room(project_id),
        {"type": "project-published", "project_id": str(project_id), "revision": revision, "variant": variant},
    )
