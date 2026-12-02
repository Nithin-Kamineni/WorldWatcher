"""Map chat (Plan/11 UI9): the tool layer with no model call, status classification, the stdio MCP
server over real pipes, and the WebSocket end to end on a RECORDED Claude Code stream (no tokens)."""
import base64
import json
import os
import subprocess
import sys
import threading
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import cv2
import numpy as np
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import settings
from app.services.map_chat import cli, session as chat_session, status as status_mod, storage, tools

FIXTURE = Path(__file__).parent / "fixtures" / "map_chat" / "archipelago_turn.jsonl"
MCP_SCRIPT = Path(tools.__file__).with_name("mcp_server.py")


@pytest.fixture(scope="module", autouse=True)
def chat_env(tmp_path_factory):
    """Chat folders in a temp dir; short NullPool sessions (the WS test runs on TestClient's own loop)."""
    data = tmp_path_factory.mktemp("map_chat")
    old_env = os.environ.get("WW_MAP_CHAT_DATA_DIR")
    os.environ["WW_MAP_CHAT_DATA_DIR"] = str(data)
    engine = create_async_engine(settings.async_database_url, poolclass=NullPool)
    old_factory, old_runner = chat_session.session_factory, chat_session.runner_factory
    chat_session.session_factory = async_sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    yield data
    chat_session.session_factory, chat_session.runner_factory = old_factory, old_runner
    if old_env is None:
        os.environ.pop("WW_MAP_CHAT_DATA_DIR", None)
    else:
        os.environ["WW_MAP_CHAT_DATA_DIR"] = old_env


class FakeCtx:
    """tools.ToolContext without an editor: records what it sends, answers validate with []."""

    def __init__(self, chat_id=None, problems=None):
        self.chat_id = chat_id or str(uuid.uuid4())
        self.plan = None
        self.invalid_plan = None
        self.sent = []
        self.asked = []
        self.problems = problems or []

    async def send(self, msg):
        self.sent.append(msg)

    async def ask(self, kind, payload, timeout):
        self.asked.append((kind, payload))
        if kind == "validate":
            return True, self.problems, None
        if payload.get("name") == "view.screenshot":
            return True, {"mediaType": "image/png", "data": "iVBORw0KGgo="}, None
        return True, {"labels": []}, None

    def db(self):
        return chat_session.db_session()


def _png_b64(img) -> str:
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return base64.b64encode(buf.tobytes()).decode()


def _attach(chat_id, img, role="sketch"):
    return storage.store_images(chat_id, [{"name": "pic.png", "role": role, "mediaType": "image/png", "data": _png_b64(img)}])[0]


def _result_json(res):
    assert not res["isError"], res
    return json.loads(res["content"][0]["text"])


# ------------------------------------------------------------------ tools


async def test_sketch_to_land_outlined_and_filled_islands():
    ctx = FakeCtx()
    sketch = np.full((600, 800, 3), 255, np.uint8)
    cv2.circle(sketch, (250, 300), 120, (40, 40, 40), 4)  # outlined island
    cv2.ellipse(sketch, (600, 280), (100, 70), 0, 0, 360, (30, 30, 30), -1)  # filled island
    cv2.line(sketch, (520, 520), (760, 560), (40, 40, 40), 3)  # a loose stroke (encloses nothing)
    img = _attach(ctx.chat_id, sketch)
    assert img.id == "img1"

    out = _result_json(await tools.run_tool(ctx, "mcp__ww__sketch_to_land", {"image_id": "img1", "canvas_width": 4096, "canvas_height": 2048}))
    assert (out["width"], out["height"]) == (2048, 1024)  # canvas aspect, long edge capped at 2048
    # (pi*120^2 + pi*100*70) / (800*600) of the sketch, which fills 1365 of the 2048 columns.
    assert 0.07 < out["landFraction"] < 0.12, out
    name = out["maskUrl"].rsplit("/", 1)[-1]
    assert out["maskUrl"] == f"/api/map-chat/masks/{ctx.chat_id}/{name}"
    mask = cv2.imread(str(storage.mask_file(ctx.chat_id, name)), cv2.IMREAD_GRAYSCALE)
    assert mask.shape == (1024, 2048)
    s, ox, oy = 1024 / 600, (2048 - 800 * 1024 / 600) / 2, 0
    at = lambda x, y: int(mask[int(y * s + oy), int(x * s + ox)])  # noqa: E731
    assert at(250, 300) == 255  # inside the outline
    assert at(600, 280) == 255  # the filled one
    assert at(50, 50) == 0 and at(640, 540) == 0  # sea, and the loose stroke is gone

    # Inverted: the dark ink is water, so most of the canvas becomes land.
    inv = _result_json(await tools.run_tool(ctx, "sketch_to_land", {"image_id": "img1", "canvas_width": 1000, "canvas_height": 1000, "invert": True}))
    assert (inv["width"], inv["height"]) == (1000, 1000)
    assert inv["landFraction"] > 0.4

    bad = await tools.run_tool(ctx, "sketch_to_land", {"image_id": "img9", "canvas_width": 10, "canvas_height": 10})
    assert bad["isError"] and "img9" in bad["content"][0]["text"]


async def test_reference_to_regions_finds_three_coloured_blobs():
    ctx = FakeCtx()
    ref = np.full((400, 600, 3), 250, np.uint8)
    cv2.rectangle(ref, (30, 40), (200, 220), (40, 40, 220), -1)  # red (BGR)
    cv2.circle(ref, (350, 120), 80, (60, 180, 60), -1)  # green
    cv2.fillPoly(ref, [np.array([[420, 250], [580, 260], [560, 380], [400, 370]])], (200, 90, 30))  # blue
    for c in ((30, 40, 200, 220),):
        cv2.rectangle(ref, c[:2], c[2:], (0, 0, 0), 2)  # ink border, ignored
    _attach(ctx.chat_id, ref, role="reference")
    out = _result_json(await tools.run_tool(ctx, "reference_to_regions", {"image_id": "img1", "canvas_width": 1200, "canvas_height": 800}))
    regions = out["regions"]
    assert len(regions) == 3, [r["colour"] for r in regions]
    for r in regions:
        assert len(r["points"]) % 2 == 0 and 6 <= len(r["points"]) <= 96
        assert all(0 <= v <= 1200 for v in r["points"])
    colours = {r["colour"] for r in regions}

    def dominant(hexc):
        rgb = [int(hexc[i:i + 2], 16) for i in (1, 3, 5)]
        return "rgb"[int(np.argmax(rgb))]

    assert {dominant(c) for c in colours} == {"r", "g", "b"}
    # The rectangle (scaled x2) lands where it was drawn.
    red = next(r for r in regions if dominant(r["colour"]) == "r")
    xs, ys = red["points"][0::2], red["points"][1::2]
    assert 50 <= min(xs) <= 80 and 380 <= max(xs) <= 410 and 70 <= min(ys) <= 100


async def _name_table(kind: str, names):
    async with chat_session.db_session() as db:
        tag_id = (await db.execute(text(
            "INSERT INTO tag (namespace, value, label) VALUES ('names', :k, :k) "
            "ON CONFLICT (namespace, value) DO UPDATE SET label = tag.label RETURNING id"
        ), {"k": kind})).scalar_one()
        fmt = (await db.execute(text(
            "INSERT INTO table_formats (slug, name) VALUES (:s, 'Test') RETURNING id"
        ), {"s": f"test-{uuid.uuid4().hex[:8]}"})).scalar_one()
        tid = (await db.execute(text(
            "INSERT INTO random_tables (name, format_id) VALUES (:n, :f) RETURNING id"
        ), {"n": f"{kind.title()} Name {uuid.uuid4().hex[:4]}", "f": fmt})).scalar_one()
        col = (await db.execute(text(
            "INSERT INTO table_columns (table_id, name, die_count, die_sides) VALUES (:t, 'Name', 1, 0) RETURNING id"
        ), {"t": tid})).scalar_one()
        for i, n in enumerate(names):
            await db.execute(text(
                "INSERT INTO table_entries (column_id, kind, text, sort_order) VALUES (:c, 'text', :n, :i)"
            ), {"c": col, "n": n, "i": i})
        await db.execute(text("INSERT INTO random_table_tag (table_id, tag_id) VALUES (:t, :g)"), {"t": tid, "g": tag_id})
        await db.commit()


async def test_place_names_is_seeded_and_distinct():
    await _name_table("water", [f"{i:02d} Sea of {w} (deep)" for i, w in enumerate(
        ["Glass", "Storms", "Ash", "Whispers", "Bones", "Salt", "Mist", "Kings", "Reeds", "Embers"], 1)])
    ctx = FakeCtx()
    a = _result_json(await tools.run_tool(ctx, "place_names", {"kind": "water", "count": 5, "seed": 7}))
    b = _result_json(await tools.run_tool(ctx, "place_names", {"kind": "water", "count": 5, "seed": 7}))
    assert a["names"] == b["names"] and len(a["names"]) == 5 and len(set(a["names"])) == 5
    assert all(n.startswith("Sea of ") and "(" not in n for n in a["names"])  # cleaned like names.ts
    c = _result_json(await tools.run_tool(ctx, "place_names", {"kind": "water", "count": 5, "seed": 8}))
    assert c["names"] != a["names"]
    # Asking for more than the table holds gives what there is, still distinct.
    many = _result_json(await tools.run_tool(ctx, "place_names", {"kind": "water", "count": 30, "seed": 1}))
    assert len(many["names"]) == len(set(many["names"])) == 10

    none = await tools.run_tool(ctx, "place_names", {"kind": "dungeon", "count": 3})
    assert not none["isError"] and "No name tables" in none["content"][0]["text"]
    bad = await tools.run_tool(ctx, "place_names", {"kind": "planet", "count": 3})
    assert bad["isError"]


async def test_pick_assets_returns_rows_or_empty_lists():
    out = _result_json(await tools.run_tool(FakeCtx(), "pick_assets", {"terms": ["volcano", "pine forest"], "mode": "atlas", "limit": 4}))
    assert [r["term"] for r in out["results"]] == ["volcano", "pine forest"]
    for r in out["results"]:
        assert isinstance(r["assets"], list) and len(r["assets"]) <= 4
    assert (await tools.run_tool(FakeCtx(), "pick_assets", {"terms": []}))["isError"]


async def test_propose_plan_and_editor_query_relay():
    ctx = FakeCtx()
    res = await tools.run_tool(ctx, "propose_plan", {"title": "Isles", "steps": [
        {"label": "Raise", "commands": [{"name": "landmass.generate", "args": {"seed": 1}}]}]})
    assert not res["isError"] and "nothing has changed" in res["content"][0]["text"]
    assert ctx.sent[0]["type"] == "plan" and ctx.sent[0]["plan"]["planId"].startswith("plan-")
    assert ctx.asked[0][0] == "validate" and ctx.plan["title"] == "Isles"

    bad = FakeCtx(problems=["steps[0].commands[0]: unknown command 'land.raise'"])
    res = await tools.run_tool(bad, "propose_plan", {"title": "X", "steps": [{"label": "a", "commands": [{"name": "land.raise"}]}]})
    assert res["isError"] and "land.raise" in res["content"][0]["text"] and bad.plan is None and bad.invalid_plan
    res = await tools.run_tool(FakeCtx(), "propose_plan", {"title": "", "steps": []})
    assert res["isError"] and "malformed" in res["content"][0]["text"]

    shot = await tools.run_tool(ctx, "editor_query", {"name": "view.screenshot"})
    assert shot["content"][0] == {"type": "image", "data": "iVBORw0KGgo=", "mimeType": "image/png"}
    lab = await tools.run_tool(ctx, "editor_query", {"name": "label.list"})
    assert json.loads(lab["content"][0]["text"]) == {"labels": []}


# ------------------------------------------------------------------ status


def test_status_classification():
    st = status_mod.classify_error("Not logged in · Please run /login", "authentication_failed")
    assert st["state"] == "not_signed_in"
    st = status_mod.classify_error("", None, {"status": "rejected", "resetsAt": 1764612000})
    assert st["state"] == "usage_limit" and st["resetsAt"] == 1764612000 and "resets at" in st["message"]
    assert status_mod.classify_error("Claude AI usage limit reached|1764612000", "rate_limit")["state"] == "usage_limit"
    assert status_mod.classify_error("API Error: getaddrinfo ENOTFOUND api.anthropic.com")["state"] == "offline"
    assert status_mod.classify_error("something odd happened") is None


class _LinesRunner(cli.Runner):
    def __init__(self, events, stderr=""):
        self.events = events
        self.stderr_tail = stderr

    async def lines(self, req):
        for e in self.events:
            yield e


def _req(tmp_path):
    return cli.TurnRequest(chat_id=str(uuid.uuid4()), text="hi", images=[], scope="map", summary="", vocabulary="",
                           workdir=tmp_path, tool_url="http://127.0.0.1:1/x", token="t")


async def _noop(*_a):
    return {"content": [], "isError": False}


async def test_run_turn_classifies_stream_failures(tmp_path):
    cb = cli.TurnCallbacks(thinking=_noop, text=_noop, tool=_noop)
    signed_out = [
        {"type": "system", "subtype": "init", "session_id": "s1"},
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "Not logged in · Please run /login"}]}, "error": "authentication_failed"},
        {"type": "result", "is_error": True, "result": "Not logged in · Please run /login", "session_id": "s1"},
    ]
    out = await cli.run_turn(_req(tmp_path), _LinesRunner(signed_out), cb)
    assert out.status["state"] == "not_signed_in" and out.session_id == "s1"

    limited = [
        {"type": "rate_limit_event", "rate_limit_info": {"status": "rejected", "resetsAt": 1764612000}},
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "You've hit your limit"}]}, "error": "rate_limit"},
        {"type": "result", "is_error": True, "result": "You've hit your limit"},
    ]
    out = await cli.run_turn(_req(tmp_path), _LinesRunner(limited), cb)
    assert out.status["state"] == "usage_limit" and out.status["resetsAt"] == 1764612000

    offline = [{"type": "result", "is_error": True, "result": "API Error: Connection error. (ECONNREFUSED)"}]
    assert (await cli.run_turn(_req(tmp_path), _LinesRunner(offline), cb)).status["state"] == "offline"

    crashed = [{"type": "system", "subtype": "init", "session_id": "s2"}]
    assert (await cli.run_turn(_req(tmp_path), _LinesRunner(crashed, "boom"), cb)).status["state"] == "stopped"

    class Missing(cli.Runner):
        async def lines(self, req):
            raise cli.ClaudeNotInstalled()
            yield  # pragma: no cover

    assert (await cli.run_turn(_req(tmp_path), Missing(), cb)).status["state"] == "not_installed"


def test_disabled_and_argv(monkeypatch, tmp_path):
    monkeypatch.setenv("WW_MAP_CHAT_ENABLED", "0")
    assert status_mod.get_status(refresh=True)["state"] == "disabled"
    monkeypatch.setenv("WW_MAP_CHAT_CLAUDE", str(tmp_path / "nope.exe"))
    assert status_mod.find_claude() is None
    req = _req(tmp_path)
    req.model, req.resume_session_id, req.vocabulary = "haiku", "sess-1", "landmass.generate {seed}"
    sys_path, mcp_path = cli.write_turn_files(req)
    argv = cli.build_argv(["claude"], req, sys_path, mcp_path)
    assert argv[argv.index("--tools") + 1] == "" and "--strict-mcp-config" in argv
    assert argv[argv.index("--model") + 1] == "haiku" and argv[argv.index("--resume") + 1] == "sess-1"
    allowed = argv[argv.index("--allowedTools") + 1: argv.index("--setting-sources")]
    # Six UI9 tools + run_generator (UI10); write_file / run_script only with the generators switch on.
    assert allowed == cli.ALLOWED_TOOLS and len(allowed) == 7 and "mcp__ww__run_script" not in allowed
    cfg = json.loads(mcp_path.read_text(encoding="utf-8"))["mcpServers"]["ww"]
    assert cfg["env"]["WW_MAP_CHAT_TOKEN"] == "t" and cfg["args"][-1].endswith("mcp_server.py")
    assert "landmass.generate {seed}" in sys_path.read_text(encoding="utf-8")


# ------------------------------------------------------------------ the MCP server over real pipes


def test_mcp_server_stdio_round_trip():
    seen = []

    class Stub(BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            seen.append(body)
            reply = json.dumps({"content": [{"type": "text", "text": f"echo:{body['tool']}"}], "isError": False}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(reply)))
            self.end_headers()
            self.wfile.write(reply)

        def log_message(self, *a):
            pass

    httpd = HTTPServer(("127.0.0.1", 0), Stub)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        env = {**os.environ, "WW_MAP_CHAT_URL": f"http://127.0.0.1:{httpd.server_port}/api/map-chat/tool",
               "WW_MAP_CHAT_TOKEN": "tok-123", "WW_MAP_CHAT_ID": "chat-1"}
        msgs = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t"}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "place_names", "arguments": {"kind": "water", "count": 2}}},
            {"jsonrpc": "2.0", "id": 4, "method": "resources/list"},
        ]
        stdin = "".join(json.dumps(m) + "\n" for m in msgs).encode()
        proc = subprocess.run([sys.executable, "-I", "-u", str(MCP_SCRIPT)], input=stdin, capture_output=True, env=env, timeout=30)
        replies = [json.loads(line) for line in proc.stdout.decode().splitlines() if line.strip()]
    finally:
        httpd.shutdown()
    assert b"\r\n" not in proc.stdout
    assert [r["id"] for r in replies] == [1, 2, 3, 4]
    assert replies[0]["result"]["protocolVersion"] == "2025-06-18"
    assert replies[0]["result"]["serverInfo"]["name"] == "ww"
    assert {t["name"] for t in replies[1]["result"]["tools"]} == set(tools.TOOL_NAMES)
    assert replies[2]["result"] == {"content": [{"type": "text", "text": "echo:place_names"}], "isError": False}
    assert replies[3]["result"] == {}
    assert seen == [{"chatId": "chat-1", "token": "tok-123", "tool": "place_names", "args": {"kind": "water", "count": 2}}]


# ------------------------------------------------------------------ REST + WebSocket


async def _project(client, ok, world):
    body = {"world_id": world["id"], "mode": "atlas", "name": "Chat Isles", "width": 2048, "height": 1024,
            "document": {"version": 1, "mode": "atlas"}}
    return await ok(await client.post("/map-projects", json=body), 201)


async def test_tool_endpoint_needs_a_live_turn_token(client):
    r = await client.post("/map-chat/tool", json={"chatId": "x", "token": "nope", "tool": "place_names", "args": {}})
    assert r.status_code == 403
    turn = chat_session.Turn(conn=None, chat_id=str(uuid.uuid4()))
    chat_session.LIVE_TURNS[turn.token] = turn
    try:
        wrong_chat = await client.post("/map-chat/tool", json={"chatId": "other", "token": turn.token, "tool": "pick_assets", "args": {"terms": ["x"]}})
        assert wrong_chat.status_code == 403
        good = await client.post("/map-chat/tool", json={"chatId": turn.chat_id, "token": turn.token, "tool": "pick_assets", "args": {"terms": ["tree"]}})
        assert good.status_code == 200 and good.json()["isError"] is False
    finally:
        chat_session.LIVE_TURNS.pop(turn.token, None)
    assert (await client.get(f"/map-chat/projects/{uuid.uuid4()}/chats")).status_code == 404
    assert (await client.get(f"/map-chat/masks/{uuid.uuid4()}/..%2Fx.png")).status_code == 404


def _until(ws, stop_type, on_validate=None, limit=40):
    got = []
    for _ in range(limit):
        m = ws.receive_json()
        got.append(m)
        if m["type"] in ("validate", "query") and on_validate:
            ws.send_json(on_validate(m))
        if m["type"] == stop_type:
            return got
    raise AssertionError(f"no {stop_type}: {[g['type'] for g in got]}")


async def test_ws_replayed_turn_end_to_end(client, ok, world, monkeypatch):
    from starlette.testclient import TestClient

    from app.main import app

    project = await _project(client, ok, world)
    monkeypatch.setattr(status_mod, "get_status", lambda refresh=False: status_mod.make_status("ready", version="test"))
    monkeypatch.setattr(chat_session, "runner_factory", lambda: cli.ReplayRunner(FIXTURE))
    # Plan 12 S1: what the turn is built from (Protect land + the area ride in the user message).
    seen_requests = []
    real_run_turn = cli.run_turn

    async def recording_run_turn(req, runner, cb):
        seen_requests.append(req)
        return await real_run_turn(req, runner, cb)

    monkeypatch.setattr(cli, "run_turn", recording_run_turn)

    sketch = np.full((60, 80, 3), 255, np.uint8)
    cv2.circle(sketch, (40, 30), 20, (0, 0, 0), -1)
    tc = TestClient(app)
    with tc.websocket_connect(f"/ws/map-chat/{project['id']}") as ws:
        ws.send_json({"type": "hello"})
        assert ws.receive_json() == {"type": "status", "status": {"state": "ready", "message": "Claude Code is ready.", "version": "test"}}
        chat = ws.receive_json()
        assert chat["type"] == "chat" and chat["chat"]["messages"] == [] and chat["chat"]["projectId"] == project["id"]
        chat_id = chat["chat"]["id"]

        ws.send_json({"type": "send", "chatId": chat_id, "text": "Make me a forested archipelago with a compass",
                      "images": [{"name": "isles.png", "role": "sketch", "mediaType": "image/png", "data": _png_b64(sketch)}],
                      "scope": "map", "summary": "canvas 2048x1024, no land yet", "vocabulary": "landmass.generate {pattern, seed}",
                      "protectLand": False, "area": {"x": 10.4, "y": 20, "width": 300, "height": 200, "label": "the territory “Varn”"}})
        got = _until(ws, "turn_done", on_validate=lambda m: {"type": "query_result", "requestId": m["requestId"], "ok": True, "result": []})
        req = seen_requests[-1]
        assert req.protect_land is False
        assert req.area == {"x": 10, "y": 20, "width": 300, "height": 200, "label": "the territory “Varn”"}
        assert "[Protect land: off]" in cli.user_text(req) and "[Area] x=10, y=20, w=300, h=200" in cli.user_text(req)
        types = [m["type"] for m in got]
        assert types[:2] == ["user_message", "thinking"] and got[1]["text"] == "Reading your sketch…"
        assert got[0]["message"]["images"] == [{"id": "img1", "name": "isles.png", "role": "sketch"}]
        assert types.index("plan") < types.index("validate") < types.index("assistant_message") < types.index("turn_done")
        plan = next(m for m in got if m["type"] == "plan")["plan"]
        assert plan["title"] == "Forested archipelago" and len(plan["steps"]) == 4
        assert plan["steps"][0]["commands"][0] == {"name": "landmass.generate", "args": {"pattern": "archipelago", "seed": 4242, "roughness": 0.6}}
        texts = [m["text"] for m in got if m["type"] == "assistant_text"]
        assert texts[-1].endswith("Preview it and untick anything you don't want.")
        reply = next(m for m in got if m["type"] == "assistant_message")["message"]
        assert reply["role"] == "assistant" and reply["plan"]["planId"] == plan["planId"] and reply["text"] == texts[-1]

        ws.send_json({"type": "record", "chatId": chat_id, "planId": plan["planId"], "action": "kept", "steps": [0, 1, 3]})
        ws.send_json({"type": "list_chats"})
        chats = _until(ws, "chats")[-1]["chats"]
        assert chats[0]["id"] == chat_id and chats[0]["messages"] == 2 and chats[0]["appliedPlans"] == 1
        assert chats[0]["title"] == "Make me a forested archipelago with a compass"

    row = await chat_session.get_chat(chat_id)
    assert row.claude_session_id == "replay-session-0001" and len(row.messages) == 2
    assert row.messages[1]["outcome"] == {"planId": plan["planId"], "action": "kept", "steps": [0, 1, 3]}
    assert storage.image_path(chat_id, "img1") is not None
    listed = await ok(await client.get(f"/map-chat/projects/{project['id']}/chats"))
    assert [c["id"] for c in listed] == [chat_id]

    # A second connection: hello reopens the newest chat; a send during a running turn is refused;
    # stop ends the turn; delete_chat removes the row and the folder.
    monkeypatch.setattr(chat_session, "runner_factory", lambda: cli.ReplayRunner(FIXTURE, delay=0.3))
    with tc.websocket_connect(f"/ws/map-chat/{project['id']}") as ws:
        ws.send_json({"type": "hello", "chatId": None})
        _until(ws, "status")
        again = ws.receive_json()
        assert again["chat"]["id"] == chat_id and len(again["chat"]["messages"]) == 2
        ws.send_json({"type": "send", "text": "More islands", "images": [], "scope": "map", "summary": "", "vocabulary": ""})
        _until(ws, "thinking")
        ws.send_json({"type": "send", "text": "And a volcano", "images": [], "scope": "map", "summary": "", "vocabulary": ""})
        busy = _until(ws, "turn_error")[-1]
        assert "wait" in busy["message"].lower()
        ws.send_json({"type": "stop"})
        stopped = _until(ws, "turn_error", on_validate=lambda m: {"type": "query_result", "requestId": m["requestId"], "ok": True, "result": []})[-1]
        assert stopped["message"] == "Stopped"

        ws.send_json({"type": "delete_chat", "chatId": chat_id})
        fresh = _until(ws, "chat")[-1]["chat"]
        assert fresh["id"] != chat_id and fresh["messages"] == []
        assert _until(ws, "chats")[-1]["chats"] == []
    assert await chat_session.get_chat(chat_id) is None
    assert not storage.chat_dir(chat_id).exists()


async def test_ws_rejects_unknown_project():
    from starlette.testclient import TestClient
    from starlette.websockets import WebSocketDisconnect

    from app.main import app

    with pytest.raises(WebSocketDisconnect):
        with TestClient(app).websocket_connect(f"/ws/map-chat/{uuid.uuid4()}") as ws:
            ws.receive_json()
