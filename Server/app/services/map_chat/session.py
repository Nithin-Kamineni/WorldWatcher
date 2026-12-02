"""The map chat's live side (Plan/11 UI9): one ``ChatConnection`` per open dock (WebSocket), at
most one running ``Turn`` per connection, and the store of conversations (``map_chat_sessions``).

Every ClientMessage of the contract (protocol.py / mapChatProtocol.ts) is handled in
``ChatConnection.handle``. A turn runs as a task beside the receive loop, so ``stop`` and the
editor's ``query_result`` answers arrive while it runs. Tools reach the turn either inline (a
replay) or through ``POST /api/map-chat/tool``, which finds the turn by its per-turn token in
``LIVE_TURNS``.

A fresh chat has an id from the start (a uuid the client sees in ``chat``) but no row until its
first ``send``, so opening the dock never writes anything. Its switches (UI10 ``set_options``) are
kept on the connection until then and written with the row.
"""
from __future__ import annotations

import asyncio
import json
import secrets
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

from sqlalchemy import delete, func, select

from app.core.database import AsyncSessionLocal
from app.models.map_chat import MapChatSession
from app.models.map_projects import MapProject
from app.services.map_chat import cli, generators, storage
from app.services.map_chat import status as status_mod
from app.services.map_chat.protocol import PLAN_ACTIONS, SCOPES, normalize_area
from app.services.map_chat.tools import normalize_options, run_tool

TITLE_CHARS = 48
MAX_TEXT_CHARS = 8000
MAX_SUMMARY_CHARS = 20000
MAX_VOCAB_CHARS = 60000

#: Swapped by the tests (a NullPool sessionmaker); everything here opens its own short sessions.
session_factory: Callable[[], Any] = AsyncSessionLocal
#: Swapped by the tests (a replay runner); default: WW_MAP_CHAT_REPLAY or the real CLI.
runner_factory: Callable[[], cli.Runner] = cli.default_runner_factory

#: token -> the running turn (for POST /api/map-chat/tool).
LIVE_TURNS: Dict[str, "Turn"] = {}

_swept = False


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _iso(dt: Optional[datetime]) -> str:
    return dt.isoformat() if dt else _now()


def _uuid(value: Any) -> Optional[uuid.UUID]:
    try:
        return uuid.UUID(str(value))
    except (TypeError, ValueError):
        return None


@asynccontextmanager
async def db_session():
    async with session_factory() as s:
        yield s


# ------------------------------------------------------------------ store


def stored_chat(
    row: Optional[MapChatSession], *, chat_id: Optional[str] = None, project_id: Optional[str] = None,
    options: Optional[dict] = None,
) -> dict:
    if row is None:
        now = _now()
        return {
            "id": chat_id or "", "projectId": project_id or "", "title": "", "options": normalize_options(options),
            "messages": [], "createdAt": now, "updatedAt": now,
        }
    return {
        "id": str(row.id),
        "projectId": str(row.project_id),
        "title": row.title or "",
        "options": normalize_options(row.options),
        "messages": list(row.messages or []),
        "createdAt": _iso(row.created_at),
        "updatedAt": _iso(row.updated_at),
    }


def summary_row(row: MapChatSession) -> dict:
    msgs = list(row.messages or [])
    applied = sum(1 for m in msgs if isinstance(m, dict) and (m.get("outcome") or {}).get("action") in ("kept", "kept-separate"))
    return {"id": str(row.id), "title": row.title or "", "updatedAt": _iso(row.updated_at), "messages": len(msgs), "appliedPlans": applied}


async def project_exists(project_id: uuid.UUID) -> bool:
    async with db_session() as db:
        return (await db.execute(select(MapProject.id).where(MapProject.id == project_id))).first() is not None


async def get_chat(chat_id: Any, project_id: Optional[uuid.UUID] = None) -> Optional[MapChatSession]:
    cid = _uuid(chat_id)
    if cid is None:
        return None
    async with db_session() as db:
        row = await db.get(MapChatSession, cid)
    if row is None or (project_id is not None and row.project_id != project_id):
        return None
    return row


async def newest_chat(project_id: uuid.UUID) -> Optional[MapChatSession]:
    async with db_session() as db:
        return (await db.execute(
            select(MapChatSession).where(MapChatSession.project_id == project_id)
            .order_by(MapChatSession.updated_at.desc(), MapChatSession.created_at.desc()).limit(1)
        )).scalars().first()


async def list_chats(project_id: uuid.UUID) -> List[dict]:
    async with db_session() as db:
        rows = (await db.execute(
            select(MapChatSession).where(MapChatSession.project_id == project_id)
            .order_by(MapChatSession.updated_at.desc(), MapChatSession.created_at.desc())
        )).scalars().all()
    return [summary_row(r) for r in rows]


async def ensure_chat(chat_id: uuid.UUID, project_id: uuid.UUID, title: str, options: Optional[dict] = None) -> MapChatSession:
    async with db_session() as db:
        row = await db.get(MapChatSession, chat_id)
        if row is None:
            row = MapChatSession(
                id=chat_id, project_id=project_id, title=title[:TITLE_CHARS], messages=[], options=normalize_options(options)
            )
            db.add(row)
            await db.commit()
            await db.refresh(row)
        return row


async def update_chat(chat_id: uuid.UUID, fn: Callable[[MapChatSession], None]) -> Optional[MapChatSession]:
    """Read-modify-write one row (messages is reassigned whole so the JSONB change is seen)."""
    async with db_session() as db:
        row = await db.get(MapChatSession, chat_id, with_for_update=True)
        if row is None:
            return None
        fn(row)
        row.updated_at = func.now()
        await db.commit()
        await db.refresh(row)
        return row


async def append_message(chat_id: uuid.UUID, message: dict, **fields) -> Optional[MapChatSession]:
    def apply(row: MapChatSession) -> None:
        row.messages = [*(row.messages or []), message]
        if not row.title and message.get("role") == "user":
            row.title = _title_of(message.get("text") or "")
        for k, v in fields.items():
            if v is not None:
                setattr(row, k, v)

    return await update_chat(chat_id, apply)


def _title_of(text: str) -> str:
    t = " ".join((text or "").split())
    if len(t) <= TITLE_CHARS:
        return t or "New chat"
    return t[: TITLE_CHARS - 1].rstrip() + "…"


async def record_outcome(chat_id: uuid.UUID, plan_id: str, action: str, steps: List[int]) -> bool:
    found = {"ok": False}

    def apply(row: MapChatSession) -> None:
        msgs = [dict(m) for m in (row.messages or [])]
        for m in reversed(msgs):
            if m.get("role") == "assistant" and (m.get("plan") or {}).get("planId") == plan_id:
                m["outcome"] = {"planId": plan_id, "action": action, "steps": steps}
                found["ok"] = True
                break
        row.messages = msgs

    await update_chat(chat_id, apply)
    return found["ok"]


async def delete_chat(chat_id: uuid.UUID) -> bool:
    async with db_session() as db:
        res = await db.execute(delete(MapChatSession).where(MapChatSession.id == chat_id))
        await db.commit()
    storage.delete_chat_dir(str(chat_id))
    await sweep_folders()
    return bool(res.rowcount)


async def sweep_folders() -> int:
    async with db_session() as db:
        ids = [str(i) for i in (await db.execute(select(MapChatSession.id))).scalars()]
    return await asyncio.to_thread(storage.sweep, ids)


# ------------------------------------------------------------------ a turn


class Turn:
    """What the tools see (tools.ToolContext) while one turn runs."""

    def __init__(self, conn: "ChatConnection", chat_id: str):
        self.conn = conn
        self.chat_id = chat_id
        self.token = secrets.token_urlsafe(24)
        self.plan: Optional[dict] = None
        self.invalid_plan: Optional[dict] = None
        self.runner: Optional[cli.Runner] = None
        self.stopped = False
        #: UI10: the script runs of this turn (stored on the assistant message) and their processes.
        self.runs: List[dict] = []
        self.procs: List[Any] = []

    async def send(self, msg: dict) -> None:
        await self.conn.send(msg)

    async def get_options(self) -> dict:
        if self.conn is None:
            return normalize_options(None)
        return await self.conn.chat_options(self.chat_id)

    async def set_options(self, patch: dict) -> Optional[dict]:
        if self.conn is None:
            return None
        return await self.conn.apply_options(self.chat_id, patch)

    def on_process_start(self, proc) -> None:
        """Called from the sandbox's thread once a script's process exists: Stop kills it."""
        self.procs.append(proc)
        if self.stopped:
            cli._kill_tree(proc)

    def kill_processes(self) -> None:
        for proc in list(self.procs):
            try:
                cli._kill_tree(proc)
            except Exception:  # noqa: BLE001 - best effort
                pass

    async def ask(self, kind: str, payload: dict, timeout: float) -> Tuple[bool, Any, Optional[str]]:
        if self.stopped:
            return False, None, "Stopped"
        return await self.conn.ask(kind, payload, timeout)

    def db(self):
        return db_session()

    async def call_tool(self, name: str, args: dict) -> dict:
        return await run_tool(self, name, args)


# ------------------------------------------------------------------ a connection


class ChatConnection:
    def __init__(self, websocket, project_id: uuid.UUID, tool_url: str):
        self.ws = websocket
        self.project_id = project_id
        self.tool_url = tool_url
        self.chat_id: str = str(uuid.uuid4())  # the open chat; no row until its first send
        #: UI10: the switches of the open chat while it has no row yet (written at its first send).
        self.pending_options: dict = normalize_options(None)
        self._send_lock = asyncio.Lock()
        self._pending: Dict[str, asyncio.Future] = {}
        self.turn: Optional[Turn] = None
        self.task: Optional[asyncio.Task] = None
        self.closed = False

    # -------------------------------------------------- plumbing

    async def send(self, msg: dict) -> None:
        if self.closed:
            return
        async with self._send_lock:
            try:
                await self.ws.send_text(json.dumps(msg, ensure_ascii=False))
            except Exception:  # noqa: BLE001 - a dead socket ends the connection quietly
                self.closed = True

    async def ask(self, kind: str, payload: dict, timeout: float) -> Tuple[bool, Any, Optional[str]]:
        rid = f"r-{uuid.uuid4().hex[:12]}"
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._pending[rid] = fut
        await self.send({"type": kind, "requestId": rid, **payload})
        try:
            return await asyncio.wait_for(fut, timeout)
        except asyncio.TimeoutError:
            return False, None, f"the editor did not answer within {int(timeout)} s"
        finally:
            self._pending.pop(rid, None)

    def _resolve(self, msg: dict) -> None:
        fut = self._pending.get(str(msg.get("requestId") or ""))
        if fut is not None and not fut.done():
            fut.set_result((bool(msg.get("ok")), msg.get("result"), msg.get("error")))

    def _fail_pending(self, why: str) -> None:
        for fut in list(self._pending.values()):
            if not fut.done():
                fut.set_result((False, None, why))

    async def _status(self, refresh: bool = False) -> dict:
        return await asyncio.to_thread(status_mod.get_status, refresh)

    async def _send_chat(self, row: Optional[MapChatSession]) -> None:
        if row is not None:
            self.chat_id = str(row.id)
        self.pending_options = normalize_options(None)
        await self.send({"type": "chat", "chat": stored_chat(row, chat_id=self.chat_id, project_id=str(self.project_id))})

    # -------------------------------------------------- options (UI10)

    async def chat_options(self, chat_id: str) -> dict:
        row = await get_chat(chat_id)
        if row is not None:
            return normalize_options(row.options)
        return normalize_options(self.pending_options if chat_id == self.chat_id else None)

    async def apply_options(self, chat_id: str, patch: Any) -> Optional[dict]:
        """Merges a Partial<MapChatOptions> into the chat's switches (its row, or the pending ones
        of the open chat with no row yet) and tells the editor. None = not this connection's chat."""
        clean = {}
        if isinstance(patch, dict):
            clean = {k: v for k, v in patch.items() if k in ("generators", "allowPython") and isinstance(v, bool)}
        cid = _uuid(chat_id)
        if cid is None:
            return None
        row = await get_chat(cid, self.project_id)
        if row is not None:
            merged = {**normalize_options(row.options), **clean}
            await update_chat(cid, lambda r: setattr(r, "options", merged))
        elif str(cid) == self.chat_id:
            merged = {**normalize_options(self.pending_options), **clean}
            self.pending_options = merged
        else:
            return None
        await self.send({"type": "options", "chatId": str(cid), "options": merged})
        return merged

    def _turn_error(self, chat_id: str, message: str, status: Optional[dict] = None) -> dict:
        msg = {"type": "turn_error", "chatId": chat_id, "message": message}
        if status:
            msg["status"] = status
        return msg

    # -------------------------------------------------- messages

    async def handle(self, msg: Any) -> None:
        if not isinstance(msg, dict):
            return
        t = msg.get("type")
        if t == "query_result":
            self._resolve(msg)
        elif t == "hello":
            await self._hello(msg)
        elif t == "status":
            await self.send({"type": "status", "status": await self._status(refresh=True)})
        elif t == "send":
            await self._send(msg)
        elif t == "stop":
            await self.stop("Stopped")
        elif t == "new_chat":
            if self._busy():
                return
            self.chat_id = str(uuid.uuid4())
            await self._send_chat(None)
        elif t == "open_chat":
            if self._busy():
                return
            row = await get_chat(msg.get("chatId"), self.project_id)
            if row is None:
                await self.send(self._turn_error(str(msg.get("chatId") or ""), "That chat no longer exists."))
                await self.send({"type": "chats", "chats": await list_chats(self.project_id)})
                return
            await self._send_chat(row)
        elif t == "list_chats":
            await self.send({"type": "chats", "chats": await list_chats(self.project_id)})
        elif t == "delete_chat":
            await self._delete(msg)
        elif t == "record":
            await self._record(msg)
        elif t == "set_options":
            if await self.apply_options(str(msg.get("chatId") or self.chat_id), msg.get("options")) is None:
                await self.send(self._turn_error(str(msg.get("chatId") or ""), "That chat no longer exists."))

    def _busy(self) -> bool:
        return self.task is not None and not self.task.done()

    async def _hello(self, msg: dict) -> None:
        global _swept
        if not _swept:
            _swept = True
            try:
                await sweep_folders()
            except Exception:  # noqa: BLE001 - housekeeping never blocks the chat
                pass
        await self.send({"type": "status", "status": await self._status()})
        row = await get_chat(msg.get("chatId"), self.project_id) if msg.get("chatId") else None
        if row is None:
            row = await newest_chat(self.project_id)
        if row is None:
            self.chat_id = str(uuid.uuid4())
        await self._send_chat(row)

    async def _delete(self, msg: dict) -> None:
        cid = _uuid(msg.get("chatId"))
        if cid is None:
            return
        row = await get_chat(cid, self.project_id)
        if row is not None:
            if str(cid) == self.chat_id and self._busy():
                await self.stop("Stopped")
            await delete_chat(cid)
        if str(cid) == self.chat_id:
            self.chat_id = str(uuid.uuid4())
            await self._send_chat(None)
        await self.send({"type": "chats", "chats": await list_chats(self.project_id)})

    async def _record(self, msg: dict) -> None:
        cid = _uuid(msg.get("chatId"))
        action = msg.get("action")
        steps = msg.get("steps") if isinstance(msg.get("steps"), list) else []
        if cid is None or action not in PLAN_ACTIONS or not isinstance(msg.get("planId"), str):
            return
        if await get_chat(cid, self.project_id) is None:
            return
        await record_outcome(cid, msg["planId"], action, [int(s) for s in steps if isinstance(s, (int, float))])

    async def _send(self, msg: dict) -> None:
        requested = msg.get("chatId") or self.chat_id
        cid = _uuid(requested)
        chat_key = str(cid) if cid else self.chat_id
        if self._busy():
            await self.send(self._turn_error(chat_key, "A reply is still being written - wait for it or press Stop."))
            return
        if cid is None:
            await self.send(self._turn_error(chat_key, "That chat id is not valid."))
            return
        text = str(msg.get("text") or "").strip()[:MAX_TEXT_CHARS]
        images = msg.get("images") if isinstance(msg.get("images"), list) else []
        if not text and not images:
            await self.send(self._turn_error(chat_key, "Type a message or attach a picture."))
            return
        existing = await get_chat(cid)
        if existing is not None and existing.project_id != self.project_id:
            await self.send(self._turn_error(chat_key, "That chat belongs to another map."))
            return

        runner = runner_factory()
        if isinstance(runner, cli.ProcessRunner):
            # Cached ~30 s; a remembered usage limit lasts until its reset time (status.get_status).
            st = await self._status()
            if st["state"] != "ready":
                await self.send(self._turn_error(chat_key, st["message"], st))
                return

        row = await ensure_chat(
            cid, self.project_id, _title_of(text or "Picture"), self.pending_options if str(cid) == self.chat_id else None
        )
        self.chat_id = str(row.id)
        self.pending_options = normalize_options(None)
        options = normalize_options(row.options)
        try:
            stored = await asyncio.to_thread(storage.store_images, self.chat_id, images)
        except (storage.StorageError, ValueError) as exc:
            await self.send(self._turn_error(self.chat_id, str(exc)))
            return
        user_msg: dict = {"role": "user", "text": text, "at": _now()}
        if stored:
            user_msg["images"] = [s.ref() for s in stored]
        model = msg.get("model") if isinstance(msg.get("model"), str) and msg.get("model").strip() else None
        row = await append_message(row.id, user_msg)
        await self.send({"type": "user_message", "chatId": self.chat_id, "message": user_msg})

        scope = msg.get("scope") if msg.get("scope") in SCOPES else "map"
        req = cli.TurnRequest(
            chat_id=self.chat_id,
            text=text or "(see the attached pictures)",
            images=stored,
            scope=scope,
            summary=str(msg.get("summary") or "")[:MAX_SUMMARY_CHARS],
            vocabulary=str(msg.get("vocabulary") or "")[:MAX_VOCAB_CHARS],
            workdir=storage.chat_dir(self.chat_id, create=True),
            tool_url=self.tool_url,
            token="",
            model=model,
            resume_session_id=row.claude_session_id if row else None,
            generators=options["generators"],
            generators_list=[
                {"slug": g["slug"], "name": g["name"], "description": g["description"]}
                for g in await asyncio.to_thread(generators.list_generators)
            ],
            protect_land=msg.get("protectLand") if isinstance(msg.get("protectLand"), bool) else None,
            area=normalize_area(msg.get("area")),
        )
        turn = Turn(self, self.chat_id)
        turn.runner = runner
        req.token = turn.token
        self.turn = turn
        LIVE_TURNS[turn.token] = turn
        first = "Reading your sketch…" if any(s.role == "sketch" for s in stored) else ("Looking at your pictures…" if stored else "Planning…")
        await self.send({"type": "thinking", "chatId": self.chat_id, "text": first})
        self.task = asyncio.create_task(self._run(turn, req, model))

    async def _run(self, turn: Turn, req: cli.TurnRequest, model: Optional[str]) -> None:
        chat_id = turn.chat_id
        cid = uuid.UUID(chat_id)
        try:
            cb = cli.TurnCallbacks(
                thinking=lambda line: self.send({"type": "thinking", "chatId": chat_id, "text": line}),
                text=lambda t: self.send({"type": "assistant_text", "chatId": chat_id, "text": t}),
                tool=turn.call_tool,
            )
            out = await cli.run_turn(req, turn.runner, cb)
            if (
                not turn.stopped and out.error and req.resume_session_id
                and "no conversation found" in out.error.lower()
            ):
                # The session vanished (the folder was cleared): start a fresh one.
                req.resume_session_id = None
                turn.runner = runner_factory()
                out = await cli.run_turn(req, turn.runner, cb)
            if turn.stopped or out.stopped:
                await self.send(self._turn_error(chat_id, "Stopped"))
                return
            if out.status:
                if out.status.get("state") in ("not_signed_in", "usage_limit", "not_installed"):
                    status_mod.note_status(out.status)
                if out.session_id:
                    await update_chat(cid, lambda r: setattr(r, "claude_session_id", out.session_id))
                await self.send(self._turn_error(chat_id, out.status["message"], out.status))
                return
            if out.error:
                await self.send(self._turn_error(chat_id, out.error))
                return
            reply: dict = {"role": "assistant", "text": out.text, "at": _now()}
            plan = turn.plan or turn.invalid_plan
            if plan:
                reply["plan"] = plan
            if turn.runs:
                reply["runs"] = [dict(r) for r in turn.runs]
            await append_message(cid, reply, claude_session_id=out.session_id, model=model)
            await self.send({"type": "assistant_message", "chatId": chat_id, "message": reply})
            await self.send({"type": "turn_done", "chatId": chat_id})
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - a broken turn is reported, never kills the socket
            await self.send(self._turn_error(chat_id, f"The chat failed: {type(exc).__name__}: {exc}"))
        finally:
            LIVE_TURNS.pop(turn.token, None)
            if self.turn is turn:
                self.turn = None

    async def stop(self, why: str) -> None:
        turn = self.turn
        if turn is None:
            return
        turn.stopped = True
        if turn.runner is not None:
            await asyncio.to_thread(turn.runner.stop)
        self._fail_pending(why)
        await asyncio.to_thread(turn.kill_processes)

    async def close(self) -> None:
        self.closed = True
        await self.stop("Closed")
        if self.task is not None and not self.task.done():
            try:
                await asyncio.wait_for(asyncio.shield(self.task), 5)
            except (asyncio.TimeoutError, Exception):  # noqa: BLE001
                self.task.cancel()
