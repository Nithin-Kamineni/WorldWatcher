"""FastAPI application entrypoint.

Run with: uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
"""
import asyncio
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app.api.router import api_router
from app.api.routers.map_chat import ws_router as map_chat_ws_router
from app.core.config import settings
from app.core.database import engine
from app.core.exceptions import register_exception_handlers
from app.services import tile_store
from app.ws.routes import router as ws_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    async with engine.connect() as conn:
        await conn.execute(text("SELECT 1"))
    # ED1a: the periodic editor-tile sweep (services/tile_store.py); cancelled on shutdown.
    sweeper = (
        asyncio.create_task(tile_store.periodic_sweep_loop(settings.ww_editor_tile_sweep_interval_s))
        if settings.ww_editor_tile_sweep_interval_s > 0
        else None
    )
    yield
    if sweeper:
        sweeper.cancel()
        with suppress(asyncio.CancelledError):
            await sweeper
    await engine.dispose()


app = FastAPI(
    title="WorldWatcher API",
    description="Campaigns, maps, encounters, creatures, spells, and items for the WorldWatcher VTT.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

register_exception_handlers(app)

app.include_router(api_router)
# Before the generic /ws/{room} relay (Plan/11 UI9): the map chat has its own two-segment path.
app.include_router(map_chat_ws_router)
app.include_router(ws_router)


@app.get("/health", tags=["health"])
async def health():
    async with engine.connect() as conn:
        await conn.execute(text("SELECT 1"))
    return {"status": "ok"}
