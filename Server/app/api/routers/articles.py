import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.utils import PaginationDep, apply_search, apply_sort, create_kwargs, get_or_404, paginate
from app.core.database import get_db
from app.models import Article, ArticleFolder
from app.schemas.article import (
    ArticleAttentionRead,
    ArticleBacklinkRead,
    ArticleCreate,
    ArticleFolderCreate,
    ArticleFolderRead,
    ArticleFolderUpdate,
    ArticleRead,
    ArticleUpdate,
)
from app.schemas.common import Page, PageMeta
from app.services import revisions
from app.services.backlinks import find_backlinks, needs_attention

router = APIRouter(prefix="/articles", tags=["articles"])
folders_router = APIRouter(prefix="/article-folders", tags=["articles"])


@router.get("", response_model=Page[ArticleRead])
async def list_articles(
    page: PaginationDep,
    world_id: Optional[uuid.UUID] = None,
    q: Optional[str] = None,
    sort: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
):
    base = select(Article)
    if world_id is not None:
        base = base.where(Article.world_id == world_id)
    base = apply_search(base, Article, ["name"], q)
    sorted_stmt = apply_sort(base, Article, sort, "name")
    items, meta = await paginate(db, base, sorted_stmt, page)
    return Page(items=items, meta=PageMeta(**meta))


@router.get("/needs-attention", response_model=ArticleAttentionRead)
async def get_articles_needing_attention(world_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    """Articles in a world that nothing mentions, and articles whose linked entity is gone.
    Declared before /{article_id} so the literal path wins."""
    return await needs_attention(db, world_id)


@router.get("/{article_id}", response_model=ArticleRead)
async def get_article(article_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    return await get_or_404(db, Article, article_id)


@router.get("/{article_id}/backlinks", response_model=list[ArticleBacklinkRead])
async def get_article_backlinks(article_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    """Articles, notes and session chats in this article's world whose body @-mentions it,
    directly or through the NPC / creature / spell / faction it documents. Newest first."""
    article = await get_or_404(db, Article, article_id)
    return await find_backlinks(db, article)


@router.post("", response_model=ArticleRead, status_code=201)
async def create_article(payload: ArticleCreate, db: AsyncSession = Depends(get_db)):
    obj = Article(**create_kwargs(payload))
    db.add(obj)
    # Flushed before recording so the revision row can carry the id the history will need
    # to restore it later.
    await db.flush()
    world_id = await revisions.record(db, obj, action="create")
    await db.commit()
    await db.refresh(obj)
    await revisions.prune(db, world_id)
    return obj


@router.patch("/{article_id}", response_model=ArticleRead)
async def update_article(article_id: uuid.UUID, payload: ArticleUpdate, db: AsyncSession = Depends(get_db)):
    obj = await get_or_404(db, Article, article_id)
    before = revisions.snapshot(obj)
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(obj, key, value)
    world_id = await revisions.record(db, obj, action="update", before=before)
    await db.commit()
    await db.refresh(obj)
    await revisions.prune(db, world_id)
    return obj


@router.delete("/{article_id}", status_code=204)
async def delete_article(article_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    obj = await get_or_404(db, Article, article_id)
    # Snapshot first: after the delete the row is gone, and the snapshot is the only thing
    # that can bring it back.
    world_id = await revisions.record(db, obj, action="delete", before=revisions.snapshot(obj))
    await db.delete(obj)
    await db.commit()
    await revisions.prune(db, world_id)


@folders_router.get("", response_model=Page[ArticleFolderRead])
async def list_article_folders(
    page: PaginationDep,
    world_id: Optional[uuid.UUID] = None,
    sort: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
):
    base = select(ArticleFolder)
    if world_id is not None:
        base = base.where(ArticleFolder.world_id == world_id)
    sorted_stmt = apply_sort(base, ArticleFolder, sort, "name")
    items, meta = await paginate(db, base, sorted_stmt, page)
    return Page(items=items, meta=PageMeta(**meta))


@folders_router.get("/{folder_id}", response_model=ArticleFolderRead)
async def get_article_folder(folder_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    return await get_or_404(db, ArticleFolder, folder_id)


@folders_router.post("", response_model=ArticleFolderRead, status_code=201)
async def create_article_folder(payload: ArticleFolderCreate, db: AsyncSession = Depends(get_db)):
    obj = ArticleFolder(**create_kwargs(payload))
    db.add(obj)
    await db.commit()
    await db.refresh(obj)
    return obj


@folders_router.patch("/{folder_id}", response_model=ArticleFolderRead)
async def update_article_folder(folder_id: uuid.UUID, payload: ArticleFolderUpdate, db: AsyncSession = Depends(get_db)):
    obj = await get_or_404(db, ArticleFolder, folder_id)
    changes = payload.model_dump(exclude_unset=True)
    # Re-parenting (F2.3): refuse a move into the folder itself or anywhere beneath it - that
    # would detach the subtree into a cycle no tree view can reach.
    new_parent = changes.get("parent_id")
    if new_parent is not None:
        cursor: Optional[uuid.UUID] = new_parent
        seen: set[uuid.UUID] = set()
        while cursor is not None and cursor not in seen:
            if cursor == obj.id:
                raise HTTPException(status_code=400, detail="A folder cannot be moved inside itself")
            seen.add(cursor)
            parent = await db.get(ArticleFolder, cursor)
            if parent is None or parent.world_id != obj.world_id:
                raise HTTPException(status_code=400, detail="Target folder is not in this world")
            cursor = parent.parent_id
    for key, value in changes.items():
        setattr(obj, key, value)
    await db.commit()
    await db.refresh(obj)
    return obj


@folders_router.delete("/{folder_id}", status_code=204)
async def delete_article_folder(folder_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    obj = await get_or_404(db, ArticleFolder, folder_id)
    await db.delete(obj)
    await db.commit()
