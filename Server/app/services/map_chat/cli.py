"""One map chat turn = one Claude Code process (Plan/11 UI9, §5.10).

The backend's venv is Python 3.9 and the Python Agent SDK needs 3.10+, so this speaks the CLI's
stream-json protocol directly - the same protocol the SDK wraps:

    claude -p --input-format stream-json --output-format stream-json --verbose --tools ""
           --strict-mcp-config --mcp-config <_turn/mcp.json> --allowedTools mcp__ww__<each tool>
           --setting-sources "" --disable-slash-commands --system-prompt-file <_turn/system.md>
           [--model X] [--resume <session id>]

stdin gets ONE user message (images as base64 blocks, then the text) and is closed; stdout is a
JSON line per event (system/init, rate_limit_event, assistant, user tool results, result). The
working folder is the chat's folder, so ``--resume`` finds the session next turn. No built-in
tools, no settings, no other MCP servers: Claude can only call WorldWatcher's tools (seven, plus
write_file / run_script when the chat's generators switch is on - Plan/11 UI10).

``Runner`` is the seam: ``ProcessRunner`` spawns the CLI (Popen + reader threads, because uvicorn
on Windows may run a SelectorEventLoop that cannot spawn asyncio subprocesses), ``ReplayRunner``
replays a recorded stdout stream (``WW_MAP_CHAT_REPLAY=<file.jsonl>``) and runs the tool_use
blocks in it through the same tool layer, so a replayed ``propose_plan`` really reaches the editor.
"""
from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, AsyncIterator, Awaitable, Callable, List, Optional

from app.services.map_chat import status as status_mod
from app.services.map_chat.storage import StoredImage
from app.services.map_chat.tools import GENERATOR_TOOL_NAMES, THINKING, TOOL_NAMES, bare_name

MCP_SERVER_NAME = "ww"
ALLOWED_TOOLS = [f"mcp__{MCP_SERVER_NAME}__{t}" for t in TOOL_NAMES]
#: UI10: added only when the chat's `generators` switch is on.
GENERATOR_ALLOWED_TOOLS = [f"mcp__{MCP_SERVER_NAME}__{t}" for t in GENERATOR_TOOL_NAMES]
#: Claude Code's own MCP call timeout (ms): a run_script may wait 5 min for the DM, then run 5 min.
MCP_TOOL_TIMEOUT_MS = "720000"
MCP_SERVER_SCRIPT = Path(__file__).with_name("mcp_server.py")

SYSTEM_PROMPT = """You plan maps for a Dungeon Master inside WorldWatcher's map editor.

You can ONLY propose plans; you never change the map yourself. Tools:
- propose_plan(title, steps): the one way to change the map. Each step = a label the DM reads + commands built ONLY from the vocabulary below (exact names, valid args). The editor checks it; if it reports problems, fix them and call propose_plan again in the same turn.
- editor_query(name, args): read the map (read-only queries from the vocabulary).
- sketch_to_land(image_id, canvas_width, canvas_height): for a sketch; then a land.fromImage step with {url: maskUrl}.
- reference_to_regions(image_id, canvas_width, canvas_height): for a reference map; then territory.add steps with the returned points.
- place_names(kind, count): names for labels - never invent names yourself when a table exists.
- pick_assets(terms): stamp asset ids for scatter / stamp steps.

Rules:
- Read the map first: editor_query world.describe lists the landmasses (L1, L2... largest first), territories, rivers and labels. Refer to landmasses by id.
- Change only what the DM asked for. Never change land or elevation unless the DM asked for that - never re-generate a landmass to make or find one; it replaces the map. Each vocabulary command says what it writes, and steps outside the request start unticked.
- If the message has [Protect land: on], plan no step that writes land or elevation: the editor refuses them.
- If the message has an [Area], keep every change inside that rectangle and pass it as the area / region / rect args where a command takes one.
- Never hand-draw what a command or tool can make (coastlines, rivers, scatter, regions from a reference): use it.
- Never invent coordinates for coastlines or borders: use the tools. Point positions for labels, pins or a compass may come from world.describe, the map summary or editor_query.
- Exactly one propose_plan per request that changes the map. For a refinement, re-propose the WHOLE updated plan with the same title.
- Ask nothing unless the request is impossible; pick sensible defaults.
- Keep replies to 1-3 short sentences; the plan card shows the details.
"""


@dataclass
class TurnRequest:
    chat_id: str
    text: str
    images: List[StoredImage]
    scope: str
    summary: str
    vocabulary: str
    workdir: Path
    tool_url: str
    token: str
    model: Optional[str] = None
    resume_session_id: Optional[str] = None
    #: UI10: the chat's `generators` switch (write_file / run_script offered) and the saved
    #: generators ({slug, name, description}) - both go in the user message, never the system prompt.
    generators: bool = False
    generators_list: List[dict] = field(default_factory=list)
    #: Plan 12 S1: the map's Protect land switch (None = the editor did not say) and the area the DM
    #: pointed at (protocol.normalize_area) - per turn, in the user message.
    protect_land: Optional[bool] = None
    area: Optional[dict] = None


@dataclass
class TurnOutcome:
    text: str = ""
    session_id: Optional[str] = None
    status: Optional[dict] = None  # a setup problem (MapChatStatus)
    error: Optional[str] = None  # a plain failure message
    stopped: bool = False
    tool_calls: List[str] = field(default_factory=list)


class ClaudeNotInstalled(RuntimeError):
    pass


# ------------------------------------------------------------------ building the turn


def system_prompt(vocabulary: str) -> str:
    vocab = (vocabulary or "").strip()
    return SYSTEM_PROMPT + ("\n# Vocabulary (the only commands a plan may use)\n" + vocab + "\n" if vocab else "")


def user_text(req: TurnRequest) -> str:
    """The per-turn context goes in the USER message, not the system prompt: the system prompt
    (instructions + vocabulary) then stays byte-identical across turns and is cached."""
    lines = [f"[Scope] {req.scope}"]
    if req.protect_land is not None:
        lines.append(
            "[Protect land: on] land and elevation are locked - plan no step that writes them."
            if req.protect_land else "[Protect land: off]"
        )
    if req.area:
        a = req.area
        lines.append(
            f"[Area] x={a['x']}, y={a['y']}, w={a['width']}, h={a['height']} ({a['label']}) - keep every change "
            "inside this rectangle; pass it as area / region / rect args."
        )
    if req.summary.strip():
        lines.append("[Map]\n" + req.summary.strip())
    if req.images:
        lines.append("[Pictures] " + "; ".join(f"{i.id} = {i.role} '{i.name}'" for i in req.images))
    if req.generators:
        lines.append(
            "[Generators] on: you may write_file a Python script (numpy and opencv-python are available, Pillow if "
            "installed - check) into the scratch folder and run_script it; it may only write in its own folder, has "
            "no network; write PNG masks the size of the canvas; every run is asked first. Then use an output url in "
            "a land.fromImage / elevation.fromImage / colour.fromImage step."
        )
    if req.generators_list:
        lines.append("[Saved generators] (run_generator name) " + "; ".join(
            f"{g.get('slug')} - {g.get('description') or g.get('name') or ''}".rstrip(" -") for g in req.generators_list
        ))
    lines.append("")
    lines.append(req.text)
    return "\n".join(lines)


def user_message_line(req: TurnRequest) -> str:
    import base64  # noqa: PLC0415

    content: List[dict] = []
    for img in req.images:
        content.append({
            "type": "image",
            "source": {"type": "base64", "media_type": img.media_type, "data": base64.b64encode(img.path.read_bytes()).decode("ascii")},
        })
    content.append({"type": "text", "text": user_text(req)})
    return json.dumps({"type": "user", "message": {"role": "user", "content": content}}) + "\n"


def write_turn_files(req: TurnRequest) -> tuple:
    d = req.workdir / "_turn"
    d.mkdir(parents=True, exist_ok=True)
    sys_path = d / "system.md"
    sys_path.write_text(system_prompt(req.vocabulary), encoding="utf-8")
    mcp_path = d / "mcp.json"
    mcp_path.write_text(json.dumps({
        "mcpServers": {
            MCP_SERVER_NAME: {
                "type": "stdio",
                "command": sys.executable,
                "args": ["-u", str(MCP_SERVER_SCRIPT)],
                "env": {
                    "WW_MAP_CHAT_URL": req.tool_url, "WW_MAP_CHAT_TOKEN": req.token, "WW_MAP_CHAT_ID": req.chat_id,
                    "WW_MAP_CHAT_GENERATORS": "1" if req.generators else "0",
                },
            }
        }
    }, indent=2), encoding="utf-8")
    return sys_path, mcp_path


def allowed_tools(generators: bool) -> List[str]:
    return [*ALLOWED_TOOLS, *(GENERATOR_ALLOWED_TOOLS if generators else [])]


def build_argv(claude: List[str], req: TurnRequest, sys_path: Path, mcp_path: Path) -> List[str]:
    argv = [
        *claude, "-p",
        "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--tools", "",
        "--strict-mcp-config", "--mcp-config", str(mcp_path),
        "--allowedTools", *allowed_tools(req.generators),
        "--setting-sources", "",
        "--disable-slash-commands",
        "--system-prompt-file", str(sys_path),
    ]
    if req.model:
        argv += ["--model", req.model]
    if req.resume_session_id:
        argv += ["--resume", req.resume_session_id]
    return argv


# ------------------------------------------------------------------ runners


class Runner:
    """Yields the CLI's stdout events (parsed JSON objects) for one turn."""

    #: True: the driver runs tool_use blocks itself (a replay); False: the process calls the tools
    #: through the MCP server and the backend's /tool endpoint.
    inline_tools = False
    returncode: Optional[int] = None
    stderr_tail: str = ""

    def lines(self, req: TurnRequest) -> AsyncIterator[dict]:  # pragma: no cover - interface
        raise NotImplementedError

    def stop(self) -> None:
        pass


def _kill_tree(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    if sys.platform == "win32":
        subprocess.run(
            ["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    else:
        proc.kill()


class ProcessRunner(Runner):
    def __init__(self, claude: Optional[List[str]] = None):
        self.claude = claude
        self.proc: Optional[subprocess.Popen] = None
        self._stopped = False

    async def lines(self, req: TurnRequest) -> AsyncIterator[dict]:
        claude = self.claude or status_mod.find_claude()
        if not claude:
            raise ClaudeNotInstalled()
        sys_path, mcp_path = write_turn_files(req)
        argv = build_argv(claude, req, sys_path, mcp_path)
        payload = user_message_line(req).encode("utf-8")
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue = asyncio.Queue()
        try:
            self.proc = subprocess.Popen(
                argv, cwd=str(req.workdir), env={**status_mod.clean_env(), "MCP_TOOL_TIMEOUT": MCP_TOOL_TIMEOUT_MS},
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0,
            )
        except FileNotFoundError as exc:
            raise ClaudeNotInstalled() from exc
        proc = self.proc
        if self._stopped:
            _kill_tree(proc)
        tail: List[bytes] = []

        def write_stdin():
            try:
                proc.stdin.write(payload)
                proc.stdin.close()
            except OSError:
                pass

        def read_stdout():
            try:
                for raw in proc.stdout:
                    loop.call_soon_threadsafe(queue.put_nowait, raw)
            finally:
                loop.call_soon_threadsafe(queue.put_nowait, None)

        def read_stderr():
            for raw in proc.stderr:
                tail.append(raw)
                if len(tail) > 60:
                    del tail[:-60]

        for fn in (write_stdin, read_stdout, read_stderr):
            threading.Thread(target=fn, daemon=True).start()
        while True:
            raw = await queue.get()
            if raw is None:
                break
            line = raw.decode("utf-8", "replace").strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            if isinstance(obj, dict):
                yield obj
        self.returncode = await asyncio.to_thread(proc.wait)
        self.stderr_tail = b"".join(tail).decode("utf-8", "replace")[-4000:]

    def stop(self) -> None:
        self._stopped = True
        if self.proc is not None:
            _kill_tree(self.proc)


class ReplayRunner(Runner):
    """Replays a recorded stdout stream (.jsonl, one event per line). ``delay`` between lines;
    ``{{chatId}}`` in a line is replaced by the chat's id."""

    inline_tools = True

    def __init__(self, path: Path, delay: float = 0.0):
        self.path = Path(path)
        self.delay = delay
        self._stopped = False

    async def lines(self, req: TurnRequest) -> AsyncIterator[dict]:
        self.returncode = 0
        for line in self.path.read_text(encoding="utf-8").splitlines():
            if self._stopped:
                self.returncode = 1
                return
            line = line.strip()
            if not line:
                continue
            if self.delay:
                await asyncio.sleep(self.delay)
            # A recording can't know the chat it is replayed into: {{chatId}} stands for it (UI10:
            # a plan step that loads a script's output names /api/map-chat/masks/<chat>/...).
            obj = json.loads(line.replace("{{chatId}}", req.chat_id))
            if isinstance(obj, dict):
                yield obj

    def stop(self) -> None:
        self._stopped = True


RunnerFactory = Callable[[], Runner]


def default_runner_factory() -> Runner:
    replay = os.environ.get("WW_MAP_CHAT_REPLAY", "").strip()
    if replay:
        return ReplayRunner(Path(replay), delay=float(os.environ.get("WW_MAP_CHAT_REPLAY_DELAY", "0.05") or 0))
    return ProcessRunner()


# ------------------------------------------------------------------ the driver


@dataclass
class TurnCallbacks:
    thinking: Callable[[str], Awaitable[None]]
    text: Callable[[str], Awaitable[None]]
    #: Runs one tool (replays only; a live process calls the tools itself) -> the MCP result.
    tool: Callable[[str, dict], Awaitable[dict]]


async def run_turn(req: TurnRequest, runner: Runner, cb: TurnCallbacks) -> TurnOutcome:
    out = TurnOutcome()
    texts: List[str] = []
    rate_limit: Optional[dict] = None
    error_code: Optional[str] = None
    result_seen = False
    result_error = False
    result_text = ""
    try:
        async for ev in runner.lines(req):
            et = ev.get("type")
            if ev.get("session_id"):
                out.session_id = ev["session_id"]
            if et == "rate_limit_event":
                info = ev.get("rate_limit_info")
                if isinstance(info, dict):
                    rate_limit = info
            elif et == "assistant":
                if ev.get("error"):
                    error_code = str(ev["error"])
                msg = ev.get("message") or {}
                for block in msg.get("content") or []:
                    if not isinstance(block, dict):
                        continue
                    if block.get("type") == "text" and (block.get("text") or "").strip():
                        texts.append(block["text"].strip())
                        if not error_code:
                            await cb.text("\n\n".join(texts))
                    elif block.get("type") == "tool_use":
                        name = bare_name(str(block.get("name") or ""))
                        out.tool_calls.append(name)
                        await cb.thinking(THINKING.get(name, "Working…"))
                        if runner.inline_tools:
                            await cb.tool(name, block.get("input") or {})
            elif et == "result":
                result_seen = True
                result_error = bool(ev.get("is_error"))
                result_text = str(ev.get("result") or "")
    except ClaudeNotInstalled:
        out.status = status_mod.make_status("not_installed")
        return out
    if runner is not None and getattr(runner, "_stopped", False):
        out.stopped = True
        return out

    reply = "\n\n".join(texts)
    if error_code or result_error or (rate_limit and str(rate_limit.get("status", "allowed")) not in ("allowed", "allowed_warning")):
        detail = result_text or reply or runner.stderr_tail
        st = status_mod.classify_error(detail, error_code, rate_limit)
        if st:
            out.status = st
        else:
            out.error = (detail or "Claude Code reported an error.").strip()[:500]
        return out
    if not result_seen:
        # The process ended without a result line: it crashed or was killed.
        st = status_mod.classify_error(runner.stderr_tail)
        out.status = st or status_mod.make_status("stopped")
        return out
    out.text = reply or result_text
    return out
