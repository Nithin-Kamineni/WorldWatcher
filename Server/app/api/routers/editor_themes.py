"""Saved editor themes (Phase 9 theme manager). Global, like the stamp library.

`data` is the `.wwtheme.json` body; the client (`editor/core/theme/themeFile.ts`) owns and
validates its shape, so the server only checks the envelope.
"""
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.utils import get_or_404
from app.core.database import get_db
from app.models.map_projects import EditorTheme
from app.schemas.map_projects import ThemeRead, ThemeWrite

router = APIRouter(prefix="/editor-themes", tags=["editor-themes"])

THEME_FORMAT = "worldwatcher-theme"


def _check(data: dict) -> None:
    if data.get("format") != THEME_FORMAT:
        raise HTTPException(status_code=422, detail=f"data.format must be '{THEME_FORMAT}'")
    if not isinstance(data.get("version"), int):
        raise HTTPException(status_code=422, detail="data.version must be an integer")


@router.get("", response_model=list[ThemeRead])
async def list_themes(db: AsyncSession = Depends(get_db)):
    return (await db.execute(select(EditorTheme).order_by(EditorTheme.name, EditorTheme.id))).scalars().all()


@router.post("", response_model=ThemeRead, status_code=201)
async def create_theme(payload: ThemeWrite, db: AsyncSession = Depends(get_db)):
    _check(payload.data)
    theme = EditorTheme(name=payload.name, data=payload.data)
    db.add(theme)
    await db.commit()
    await db.refresh(theme)
    return theme


@router.put("/{theme_id}", response_model=ThemeRead)
async def update_theme(theme_id: uuid.UUID, payload: ThemeWrite, db: AsyncSession = Depends(get_db)):
    _check(payload.data)
    theme = await get_or_404(db, EditorTheme, theme_id)
    theme.name = payload.name
    theme.data = payload.data
    theme.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(theme)
    return theme


@router.delete("/{theme_id}", status_code=204)
async def delete_theme(theme_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    theme = await get_or_404(db, EditorTheme, theme_id)
    await db.delete(theme)
    await db.commit()
