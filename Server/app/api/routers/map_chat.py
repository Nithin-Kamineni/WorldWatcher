"""Map chat (Plan/11 UI9 + UI10): status, stored chats, masks, saved generators, the tool relay and
the WebSocket.

REST (under /api):
  GET    /map-chat/status[?refresh=1]              is Claude Code usable (MapChatStatus)
  GET    /map-chat/projects/{project_id}/chats     ChatSummaryRow[] (newest first)
  DELETE /map-chat/chats/{chat_id}                 the row and its folder
  GET    /map-chat/masks/{chat_id}/{file}          a sketch_to_land mask (PNG, 255 = land) or a script's
                                                   output (gen-<n>-<stem>.png, UI10)
  GET    /map-chat/generators                      SavedGenerator[] (UI10 "Save as a generator"), by name
  POST   /map-chat/generators                      {chatId, script, name, description, replace?} -> SavedGenerator
                                                   (404 no such chat / script in its scratch folder,
                                                   409 the name's slug exists and not replace, 400 bad name)
  DELETE /map-chat/generators/{slug}               204 / 404
  POST   /map-chat/tool                            INTERNAL: the MCP server's relay (loopback + turn token)

WebSocket: /ws/map-chat/{project_id} - every ClientMessage / ServerMessage of
app/services/map_chat/protocol.py, handled by services/map_chat/session.py.
"""
from __future__ import annotations

import asyncio
import json
import os
import uuid

from typing import Optional

from fastapi import APIRouter, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel

from app.core.config import settings
from app.services.map_chat import generators as generators_mod
from app.services.map_chat import session as chat_session
from app.services.map_chat import status as status_mod
from app.services.map_chat import storage
from app.services.map_chat.tools import run_tool

router = APIRouter(prefix="/map-chat", tags=["map-chat"])
ws_router = APIRouter()

_LOOPBACK = {"127.0.0.1", "::1", "localhost"}


@router.get("/status")
async def get_status(refresh: bool = False):
    return await asyncio.to_thread(status_mod.get_status, refresh)


@router.get("/projects/{project_id}/chats")
async def list_project_chats(project_id: uuid.UUID):
    if not await chat_session.project_exists(project_id):
        raise HTTPException(status_code=404, detail="Map project not found")
    return await chat_session.list_chats(project_id)


@router.delete("/chats/{chat_id}", status_code=204)
async def delete_chat(chat_id: uuid.UUID):
    if not await chat_session.delete_chat(chat_id):
        raise HTTPException(status_code=404, detail="Chat not found")
    return Response(status_code=204)


@router.get("/masks/{chat_id}/{file_name}")
async def get_mask(chat_id: uuid.UUID, file_name: str):
    path = storage.mask_file(str(chat_id), file_name)
    if path is None:
        raise HTTPException(status_code=404, detail="Mask not found")
    return FileResponse(str(path), media_type="image/png", headers={"Cache-Control": "private, max-age=86400"})


class SaveGeneratorBody(BaseModel):
    chatId: uuid.UUID
    script: str
    name: str
    description: str = ""
    replace: Optional[bool] = False


@router.get("/generators")
async def list_generators():
    return await asyncio.to_thread(generators_mod.list_generators)


@router.post("/generators", status_code=201)
async def save_generator(body: SaveGeneratorBody):
    if await chat_session.get_chat(body.chatId) is None:
        raise HTTPException(status_code=404, detail="Chat not found")
    try:
        return await asyncio.to_thread(
            generators_mod.save, str(body.chatId), body.script, body.name, body.description, bool(body.replace)
        )
    except generators_mod.GeneratorNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc) or "Script not found") from None
    except generators_mod.GeneratorExists as exc:
        raise HTTPException(status_code=409, detail=f"A generator called {exc} already exists") from None
    except generators_mod.GeneratorError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


@router.delete("/generators/{slug}", status_code=204)
async def delete_generator(slug: str):
    if not await asyncio.to_thread(generators_mod.delete, slug):
        raise HTTPException(status_code=404, detail="Generator not found")
    return Response(status_code=204)


@router.post("/tool")
async def call_tool(request: Request):
    """The MCP server's relay. Only from this PC, and only with the token of a running turn."""
    host = request.client.host if request.client else ""
    if host not in _LOOPBACK:
        raise HTTPException(status_code=403, detail="Loopback only")
    try:
        body = await request.json()
    except (ValueError, json.JSONDecodeError):
        raise HTTPException(status_code=400, detail="JSON body required") from None
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="JSON object required")
    turn = chat_session.LIVE_TURNS.get(str(body.get("token") or ""))
    if turn is None or turn.chat_id != str(body.get("chatId") or ""):
        raise HTTPException(status_code=403, detail="No running turn for that token")
    return await run_tool(turn, str(body.get("tool") or ""), body.get("args") or {})


def _tool_url(websocket: WebSocket) -> str:
    override = os.environ.get("WW_MAP_CHAT_TOOL_URL", "").strip()
    if override:
        return override
    server = websocket.scope.get("server") or ("127.0.0.1", settings.ww_port)
    port = server[1] if len(server) > 1 and server[1] else settings.ww_port
    return f"http://127.0.0.1:{port}/api/map-chat/tool"


@ws_router.websocket("/ws/map-chat/{project_id}")
async def map_chat_socket(websocket: WebSocket, project_id: str):
    pid = None
    try:
        pid = uuid.UUID(project_id)
    except ValueError:
        pass
    if pid is None or not await chat_session.project_exists(pid):
        await websocket.close(code=4404)
        return
    await websocket.accept()
    conn = chat_session.ChatConnection(websocket, pid, _tool_url(websocket))
    try:
        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            await conn.handle(msg)
    except WebSocketDisconnect:
        pass
    finally:
        await conn.close()
