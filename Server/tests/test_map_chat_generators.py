"""Map chat UI10 (Plan/11 §5.10b option 4): Claude's own generators.

Proves the two promises of the plan - a script can't reach outside its scratch folder, and a
denied (or unanswered) command never runs - plus the generators switch, "Allow python in this
chat", outputs served as masks, saved generators over REST, and a recorded turn end to end over
the WebSocket (no tokens)."""
import asyncio
import json
import os
import uuid
from pathlib import Path

import cv2
import numpy as np
import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import settings
from app.services.map_chat import cli, generators, sandbox, storage, tools
from app.services.map_chat import session as chat_session
from app.services.map_chat import status as status_mod

FIXTURE = Path(__file__).parent / "fixtures" / "map_chat" / "generator_turn.jsonl"

LAND_SCRIPT = """import cv2
import numpy as np
mask = np.zeros((128, 256), np.uint8)
cv2.circle(mask, (128, 64), 40, 255, -1)
cv2.imwrite('land.png', mask)
print('done')
"""


@pytest.fixture(scope="module", autouse=True)
def gen_env(tmp_path_factory):
    data = tmp_path_factory.mktemp("map_chat_gen")
    gens = tmp_path_factory.mktemp("map_generators")
    old = {k: os.environ.get(k) for k in ("WW_MAP_CHAT_DATA_DIR", "WW_MAP_GENERATORS_DIR")}
    os.environ["WW_MAP_CHAT_DATA_DIR"] = str(data)
    os.environ["WW_MAP_GENERATORS_DIR"] = str(gens)
    engine = create_async_engine(settings.async_database_url, poolclass=NullPool)
    old_factory, old_runner = chat_session.session_factory, chat_session.runner_factory
    chat_session.session_factory = async_sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    yield data
    chat_session.session_factory, chat_session.runner_factory = old_factory, old_runner
    for k, v in old.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v


class GenCtx:
    """tools.ToolContext with the UI10 extras: options, a scripted permission answer, run records."""

    def __init__(self, generators_on=True, allow_python=False, decision="allow", hang=False):
        self.chat_id = str(uuid.uuid4())
        self.plan = None
        self.invalid_plan = None
        self.options = {"generators": generators_on, "allowPython": allow_python}
        self.decision = decision
        self.hang = hang
        self.sent = []
        self.asked = []
        self.runs = []
        self.procs = []

    async def send(self, msg):
        self.sent.append(msg)

    async def ask(self, kind, payload, timeout):
        self.asked.append((kind, payload, timeout))
        if self.hang:  # nobody answers: what ChatConnection.ask does on its timeout
            try:
                await asyncio.wait_for(asyncio.get_running_loop().create_future(), timeout)
            except asyncio.TimeoutError:
                return False, None, f"the editor did not answer within {timeout} s"
        if kind == "validate":
            return True, [], None
        return True, {"decision": self.decision}, None

    def db(self):
        return chat_session.db_session()

    def on_process_start(self, proc):
        self.procs.append(proc)


def _json(res):
    return json.loads(res["content"][0]["text"])


async def _write_and_run(ctx, name, code, **kw):
    w = await tools.run_tool(ctx, "write_file", {"name": name, "content": code})
    assert not w["isError"], w
    return await tools.run_tool(ctx, "mcp__ww__run_script", {"script": name, **kw})


def _work(ctx) -> Path:
    return generators.work_dir(ctx.chat_id)


# ------------------------------------------------------------------ the sandbox


async def test_script_cannot_write_outside_its_folder(gen_env):
    ctx = GenCtx(allow_python=True)
    chat = storage.chat_dir(ctx.chat_id, create=True)
    victim = chat / "victim.txt"
    victim.write_text("keep me")
    abs_target = Path(gen_env) / f"escape-abs-{ctx.chat_id}.txt"
    code = f"""import os
def attempt(fn):
    try:
        fn()
    except PermissionError as e:
        print('refused', e)
attempt(lambda: open('../escape.txt', 'w').write('x'))
attempt(lambda: open({str(abs_target)!r}, 'a').write('x'))
attempt(lambda: os.remove('../victim.txt'))
open('inside.txt', 'w').write('ok')
attempt(lambda: os.rename('inside.txt', '../moved.txt'))
attempt(lambda: os.mkdir('../newdir'))
attempt(lambda: __import__('shutil').copyfile('inside.txt', '../copied.txt'))
import cv2, numpy as np
attempt(lambda: cv2.imwrite('../cv.png', np.zeros((4, 4), np.uint8)))
os.chdir('..')
attempt(lambda: open('chdir-escape.txt', 'w'))
"""
    res = await _write_and_run(ctx, "escape.py", code)
    out = _json(res)
    assert res["isError"] and out["status"] == "blocked", out
    assert out["exitCode"] == 0  # the script caught every refusal - still reported as blocked
    assert any("../escape.txt" in b for b in out["blocked"])
    assert any("os.remove" in b for b in out["blocked"]) and any("os.rename" in b for b in out["blocked"])
    assert any("cv2.imwrite" in b for b in out["blocked"])
    for p in (chat / "escape.txt", abs_target, chat / "moved.txt", chat / "newdir", chat / "copied.txt", chat / "cv.png",
              chat / "chdir-escape.txt"):
        assert not p.exists(), p
    assert victim.read_text() == "keep me"
    assert (_work(ctx) / "inside.txt").exists()  # writing inside works
    run = ctx.runs[-1]
    assert run["status"] == "blocked" and run["blocked"] and run["command"] == "python escape.py"
    assert [m["run"]["status"] for m in ctx.sent if m["type"] == "script_run"] == ["running", "blocked"]


async def test_script_cannot_read_outside_open_sockets_or_start_processes():
    ctx = GenCtx(allow_python=True)
    chat = storage.chat_dir(ctx.chat_id, create=True)
    (chat / "secret.txt").write_text("TOP-SECRET-VALUE")
    marker = chat / "proc-marker.txt"
    code = f"""import os, sys
def attempt(label, fn):
    try:
        print(label, fn())
    except PermissionError as e:
        print(label, 'refused')
attempt('read', lambda: open('../secret.txt').read())
attempt('list', lambda: os.listdir('..'))
attempt('socket', lambda: __import__('socket').create_connection(('127.0.0.1', 9)))
attempt('subprocess', lambda: __import__('subprocess').run(['cmd', '/c', 'echo x > {marker.as_posix()}']))
attempt('system', lambda: os.system('echo x > {marker.as_posix()}'))
attempt('ctypes', lambda: __import__('ctypes').CDLL('kernel32'))
attempt('env', lambda: sorted(k for k in os.environ if 'DB' in k or 'ANTHROPIC' in k or 'PASSWORD' in k))
"""
    out = _json(await _write_and_run(ctx, "peek.py", code))
    assert out["status"] == "blocked", out
    assert "TOP-SECRET-VALUE" not in out["output"]
    assert "read refused" in out["output"] and "list refused" in out["output"]
    assert "socket refused" in out["output"] and "subprocess refused" in out["output"] and "system refused" in out["output"]
    assert "ctypes refused" in out["output"]
    assert "env []" in out["output"]  # a scrubbed environment
    assert not marker.exists()
    assert any(b.startswith("socket.") for b in out["blocked"]) and "subprocess.Popen" in out["blocked"]


async def test_numpy_and_opencv_work_and_outputs_become_masks(client):
    ctx = GenCtx(allow_python=True)
    # The chat's own pictures are readable (one folder up).
    storage.chat_dir(ctx.chat_id, create=True)
    ok, buf = cv2.imencode(".png", np.full((8, 8, 3), 200, np.uint8))
    (storage.chat_dir(ctx.chat_id) / "img1.png").write_bytes(buf.tobytes())
    code = LAND_SCRIPT + "print('picture', cv2.imread('../img1.png').shape)\nprint(np.random.default_rng(3).integers(0, 9))\n"
    res = await _write_and_run(ctx, "land_gen.py", code)
    out = _json(res)
    assert not res["isError"] and out["status"] == "ok", out
    assert "picture (8, 8, 3)" in out["output"]
    assert out["outputs"] == [{"name": "land.png", "url": f"/api/map-chat/masks/{ctx.chat_id}/gen-1-land.png", "width": 256, "height": 128}]
    assert "land.fromImage" in out["hint"]
    assert "content" in res and all(c["type"] == "text" for c in res["content"])  # never image content
    r = await client.get(f"/map-chat/masks/{ctx.chat_id}/gen-1-land.png")
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    img = cv2.imdecode(np.frombuffer(r.content, np.uint8), cv2.IMREAD_GRAYSCALE)
    assert img.shape == (128, 256) and img[64, 128] == 255 and img[0, 0] == 0
    # A second run counts on; an unchanged PNG is not an output again.
    out2 = _json(await tools.run_tool(ctx, "run_script", {"script": "land_gen.py", "args": ["--x", "1"]}))
    assert [o["url"].rsplit("/", 1)[-1] for o in out2["outputs"]] == ["gen-2-land.png"]
    assert ctx.runs[-1]["command"] == "python land_gen.py --x 1"


async def test_timeout_kills_the_script():
    ctx = GenCtx(allow_python=True)
    out = _json(await _write_and_run(ctx, "slow.py", "import time\nprint('start', flush=True)\ntime.sleep(30)\n", timeout_s=2))
    assert out["status"] == "timeout" and out["exitCode"] is None and out["ms"] < 15000
    assert ctx.procs and ctx.procs[0].poll() is not None


# ------------------------------------------------------------------ asking first


async def test_denied_command_never_runs():
    ctx = GenCtx(decision="deny")
    marker_code = "open('ran.txt', 'w').write('it ran')\n"
    res = await _write_and_run(ctx, "mark.py", marker_code)
    assert res["isError"] and "did NOT run" in res["content"][0]["text"] and "Do not retry" in res["content"][0]["text"]
    assert not (_work(ctx) / "ran.txt").exists()
    assert ctx.procs == []  # no process was even started
    kind, payload, timeout = ctx.asked[0]
    assert kind == "permission" and timeout == tools.PERMISSION_TIMEOUT_S == 300
    assert payload["run"]["status"] == "asking" and payload["code"] == marker_code and payload["codeTruncated"] is False
    assert payload["run"]["command"] == "python mark.py" and payload["chatId"] == ctx.chat_id
    assert [r["status"] for r in ctx.runs] == ["denied"]
    assert [m["run"]["status"] for m in ctx.sent if m["type"] == "script_run"] == ["asking", "denied"]


async def test_unanswered_ask_is_denied(monkeypatch):
    monkeypatch.setattr(tools, "PERMISSION_TIMEOUT_S", 0.1)
    ctx = GenCtx(hang=True)
    res = await _write_and_run(ctx, "mark.py", "open('ran.txt', 'w').write('x')\n")
    assert res["isError"] and "No answer" in res["content"][0]["text"]
    assert not (_work(ctx) / "ran.txt").exists() and ctx.procs == []
    # A garbage answer is a denial too.
    ctx2 = GenCtx(decision="sure")
    res = await _write_and_run(ctx2, "mark.py", "open('ran.txt', 'w').write('x')\n")
    assert res["isError"] and not (_work(ctx2) / "ran.txt").exists() and ctx2.procs == []


async def test_allow_always_stops_asking():
    ctx = GenCtx(decision="allow-always")
    out = _json(await _write_and_run(ctx, "hello.py", "print('hi')\n"))
    assert out["status"] == "ok" and "hi" in out["output"]
    assert ctx.options["allowPython"] is True and len(ctx.asked) == 1
    ctx.decision = "deny"  # would refuse - but it is not asked any more
    out = _json(await tools.run_tool(ctx, "run_script", {"script": "hello.py"}))
    assert out["status"] == "ok" and len(ctx.asked) == 1


async def test_long_code_is_truncated_in_the_ask():
    ctx = GenCtx(decision="deny")
    code = "x = 1\n" * 5000
    await _write_and_run(ctx, "big.py", code)
    payload = ctx.asked[0][1]
    assert len(payload["code"]) == tools.MAX_CODE_CHARS and payload["codeTruncated"] is True


# ------------------------------------------------------------------ the switch and bad input


async def test_generators_off_refuses_write_and_run_but_saved_generators_run():
    owner = GenCtx(allow_python=True)
    await tools.run_tool(owner, "write_file", {"name": "island.py", "content": LAND_SCRIPT})
    await tools.run_tool(owner, "write_file", {"name": "notes.txt", "content": "helper"})
    gen = generators.save(owner.chat_id, "island.py", "Round Island!", "One round island, 256x128")
    assert gen["slug"] == "round-island" and gen["files"] == ["island.py", "notes.txt"]

    off = GenCtx(generators_on=False)
    w = await tools.run_tool(off, "write_file", {"name": "a.py", "content": "print(1)"})
    assert w["isError"] and "off in this chat" in w["content"][0]["text"]
    assert not generators.work_dir(off.chat_id).exists()
    r = await tools.run_tool(off, "run_script", {"script": "a.py"})
    assert r["isError"] and "off in this chat" in r["content"][0]["text"]

    res = await tools.run_tool(off, "run_generator", {"name": "round-island"})
    out = _json(res)
    assert not res["isError"] and out["status"] == "ok" and off.asked == []  # saved = no ask
    assert out["outputs"][0]["url"] == f"/api/map-chat/masks/{off.chat_id}/gen-1-land.png"
    assert off.runs[-1]["generator"] == "round-island"
    assert (generators.work_dir(off.chat_id) / "_gen-round-island-1" / "notes.txt").exists()
    # By its display name too; an unknown one lists what exists.
    assert _json(await tools.run_tool(off, "run_generator", {"name": "Round Island!"}))["status"] == "ok"
    bad = await tools.run_tool(off, "run_generator", {"name": "volcanoes"})
    assert bad["isError"] and "round-island" in bad["content"][0]["text"]
    generators.delete("round-island")


@pytest.mark.parametrize("name", ["../x.py", "a/b.py", "a\\b.py", "..py", ".hidden.py", "x.exe", "C:x.py", ""])
async def test_write_file_refuses_paths(name):
    ctx = GenCtx()
    res = await tools.run_tool(ctx, "write_file", {"name": name, "content": "print(1)"})
    assert res["isError"]
    res = await tools.run_tool(ctx, "run_script", {"script": name})
    assert res["isError"] and ctx.procs == []


async def test_write_file_limits():
    ctx = GenCtx()
    big = await tools.run_tool(ctx, "write_file", {"name": "big.txt", "content": "x" * (generators.MAX_FILE_BYTES + 1)})
    assert big["isError"] and "kB" in big["content"][0]["text"]
    for i in range(generators.MAX_FILES):
        assert not (await tools.run_tool(ctx, "write_file", {"name": f"f{i}.txt", "content": "x"}))["isError"]
    assert (await tools.run_tool(ctx, "write_file", {"name": "one-more.txt", "content": "x"}))["isError"]
    assert not (await tools.run_tool(ctx, "write_file", {"name": "f0.txt", "content": "again"}))["isError"]  # overwrite ok
    bad_args = await tools.run_tool(ctx, "run_script", {"script": "f0.py", "args": "nope"})
    assert bad_args["isError"]


def test_mcp_advertises_generator_tools_only_when_on(monkeypatch):
    from app.services.map_chat import mcp_server

    monkeypatch.delenv("WW_MAP_CHAT_GENERATORS", raising=False)
    assert {t["name"] for t in mcp_server.advertised_tools()} == set(tools.TOOL_NAMES)
    monkeypatch.setenv("WW_MAP_CHAT_GENERATORS", "1")
    assert {t["name"] for t in mcp_server.advertised_tools()} == set(tools.TOOL_NAMES) | set(tools.GENERATOR_TOOL_NAMES)
    monkeypatch.setenv("WW_MAP_CHAT_GENERATORS", "0")
    off = mcp_server.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "run_script", "arguments": {}}})
    assert off["result"]["isError"] is True and "Unknown tool" in off["result"]["content"][0]["text"]


def test_cli_turn_offers_generators_per_chat(tmp_path):
    req = cli.TurnRequest(chat_id=str(uuid.uuid4()), text="volcanic isles", images=[], scope="map", summary="", vocabulary="",
                          workdir=tmp_path, tool_url="http://127.0.0.1:1/x", token="t")
    sys_path, mcp_path = cli.write_turn_files(req)
    argv = cli.build_argv(["claude"], req, sys_path, mcp_path)
    assert "mcp__ww__run_script" not in argv and "mcp__ww__run_generator" in argv
    assert json.loads(mcp_path.read_text())["mcpServers"]["ww"]["env"]["WW_MAP_CHAT_GENERATORS"] == "0"
    assert "[Generators]" not in cli.user_text(req) and "[Saved generators]" not in cli.user_text(req)
    system_off = sys_path.read_text(encoding="utf-8")

    req.generators = True
    req.generators_list = [{"slug": "tectonic", "name": "Tectonic", "description": "Plates and ridges"}]
    sys_path, mcp_path = cli.write_turn_files(req)
    argv = cli.build_argv(["claude"], req, sys_path, mcp_path)
    allowed = argv[argv.index("--allowedTools") + 1: argv.index("--setting-sources")]
    assert allowed == cli.ALLOWED_TOOLS + ["mcp__ww__write_file", "mcp__ww__run_script"]
    assert json.loads(mcp_path.read_text())["mcpServers"]["ww"]["env"]["WW_MAP_CHAT_GENERATORS"] == "1"
    text = cli.user_text(req)
    assert "[Generators] on:" in text and "[Saved generators]" in text and "tectonic - Plates and ridges" in text
    assert sys_path.read_text(encoding="utf-8") == system_off  # the cached system prompt never changes


# ------------------------------------------------------------------ REST: saved generators


async def test_saved_generators_rest(client, ok, world):
    project = await _project(client, ok, world)
    chat_id = uuid.uuid4()
    await chat_session.ensure_chat(chat_id, uuid.UUID(project["id"]), "Gen chat")
    work = generators.work_dir(str(chat_id), create=True)
    (work / "tectonic.py").write_text(LAND_SCRIPT)
    (work / "plates.json").write_text("{}")
    (work / "out.png").write_bytes(b"\x89PNG")  # not a text file: not kept

    assert await ok(await client.get("/map-chat/generators")) == []
    body = {"chatId": str(chat_id), "script": "tectonic.py", "name": "Tectonic plates", "description": "Plates, ridges"}
    saved = await ok(await client.post("/map-chat/generators", json=body), 201)
    assert saved["slug"] == "tectonic-plates" and saved["files"] == ["tectonic.py", "plates.json"]
    assert saved["script"] == "tectonic.py" and saved["createdAt"]
    listed = await ok(await client.get("/map-chat/generators"))
    assert [g["slug"] for g in listed] == ["tectonic-plates"] and listed[0]["description"] == "Plates, ridges"
    meta = json.loads((generators.root() / "tectonic-plates" / "generator.json").read_text())
    assert meta["fromChat"] == str(chat_id)

    assert (await client.post("/map-chat/generators", json=body)).status_code == 409
    again = await ok(await client.post("/map-chat/generators", json={**body, "description": "v2", "replace": True}), 201)
    assert again["description"] == "v2"

    # It runs from ANY chat with run_generator, generators switch off or on.
    ctx = GenCtx(generators_on=False)
    out = _json(await tools.run_tool(ctx, "run_generator", {"name": "tectonic-plates"}))
    assert out["status"] == "ok" and out["outputs"][0]["width"] == 256

    assert (await client.post("/map-chat/generators", json={**body, "chatId": str(uuid.uuid4())})).status_code == 404
    assert (await client.post("/map-chat/generators", json={**body, "script": "missing.py", "name": "x"})).status_code == 404
    for bad in ("../tectonic.py", "..\\..\\app\\main.py", "sub/tectonic.py", "tectonic.txt"):
        assert (await client.post("/map-chat/generators", json={**body, "script": bad, "name": "y"})).status_code == 400
    assert (await client.post("/map-chat/generators", json={**body, "name": "!!!"})).status_code == 400

    assert (await client.delete("/map-chat/generators/tectonic-plates")).status_code == 204
    assert (await client.delete("/map-chat/generators/tectonic-plates")).status_code == 404
    assert (await client.delete("/map-chat/generators/..%2F..%2Fx")).status_code == 404
    assert await ok(await client.get("/map-chat/generators")) == []
    assert (work / "tectonic.py").exists()  # deleting the generator leaves the chat alone


# ------------------------------------------------------------------ WebSocket end to end


async def _project(client, ok, world):
    body = {"world_id": world["id"], "mode": "atlas", "name": "Gen Isles", "width": 512, "height": 256,
            "document": {"version": 1, "mode": "atlas"}}
    return await ok(await client.post("/map-projects", json=body), 201)


def _pump(ws, stop_type, decision="allow", limit=60):
    """Reads until ``stop_type``, answering validate (no problems) and permission (``decision``)."""
    got = []
    for _ in range(limit):
        m = ws.receive_json()
        got.append(m)
        if m["type"] in ("validate", "query"):
            ws.send_json({"type": "query_result", "requestId": m["requestId"], "ok": True, "result": []})
        elif m["type"] == "permission":
            ws.send_json({"type": "query_result", "requestId": m["requestId"], "ok": True, "result": {"decision": decision}})
        if m["type"] == stop_type:
            return got
    raise AssertionError(f"no {stop_type}: {[g['type'] for g in got]}")


async def test_ws_options_and_generator_turn_end_to_end(client, ok, world, monkeypatch):
    from starlette.testclient import TestClient

    from app.main import app

    project = await _project(client, ok, world)
    monkeypatch.setattr(status_mod, "get_status", lambda refresh=False: status_mod.make_status("ready", version="test"))
    monkeypatch.setattr(chat_session, "runner_factory", lambda: cli.ReplayRunner(FIXTURE))
    tc = TestClient(app)
    with tc.websocket_connect(f"/ws/map-chat/{project['id']}") as ws:
        ws.send_json({"type": "hello"})
        _pump(ws, "status")
        chat = ws.receive_json()["chat"]
        assert chat["options"] == {"generators": False, "allowPython": False}
        chat_id = chat["id"]

        # A fresh chat: the switch is kept on the connection, no row is written yet.
        ws.send_json({"type": "set_options", "chatId": chat_id, "options": {"generators": True, "bogus": 1}})
        opts = _pump(ws, "options")[-1]
        assert opts == {"type": "options", "chatId": chat_id, "options": {"generators": True, "allowPython": False}}
        assert await chat_session.get_chat(chat_id) is None

        ws.send_json({"type": "send", "chatId": chat_id, "text": "Generate a round island", "images": [], "scope": "map",
                      "summary": "canvas 256x128", "vocabulary": "land.fromImage {url}"})
        got = _pump(ws, "turn_done", decision="allow-always")
        types = [m["type"] for m in got]
        perm = next(m for m in got if m["type"] == "permission")
        assert perm["chatId"] == chat_id and perm["run"]["status"] == "asking" and perm["run"]["command"] == "python land_gen.py"
        assert "cv2.imwrite('land.png', mask)" in perm["code"] and perm["codeTruncated"] is False
        statuses = [m["run"]["status"] for m in got if m["type"] == "script_run"]
        assert statuses == ["asking", "running", "ok"]
        assert {"type": "options", "chatId": chat_id, "options": {"generators": True, "allowPython": True}} in got
        assert types.index("permission") < types.index("plan") < types.index("assistant_message") < types.index("turn_done")
        url = f"/api/map-chat/masks/{chat_id}/gen-1-land.png"
        plan = next(m for m in got if m["type"] == "plan")["plan"]
        assert plan["steps"][0]["commands"][0] == {"name": "land.fromImage", "args": {"url": url}}
        reply = next(m for m in got if m["type"] == "assistant_message")["message"]
        assert reply["plan"]["planId"] == plan["planId"]
        assert len(reply["runs"]) == 1
        run = reply["runs"][0]
        assert run["status"] == "ok" and run["exitCode"] == 0 and run["outputs"] == [
            {"name": "land.png", "url": url, "width": 256, "height": 128}]

        # Allowed always: the next turn runs without asking (gen-2).
        ws.send_json({"type": "send", "chatId": chat_id, "text": "Again", "images": [], "scope": "map", "summary": "", "vocabulary": ""})
        got2 = _pump(ws, "turn_done", decision="deny")
        assert "permission" not in [m["type"] for m in got2]
        reply2 = next(m for m in got2 if m["type"] == "assistant_message")["message"]
        assert reply2["runs"][0]["outputs"][0]["url"].endswith("/gen-2-land.png")

        # An existing row: set_options writes it.
        ws.send_json({"type": "set_options", "chatId": chat_id, "options": {"generators": False}})
        assert _pump(ws, "options")[-1]["options"] == {"generators": False, "allowPython": True}
        ws.send_json({"type": "open_chat", "chatId": chat_id})
        assert _pump(ws, "chat")[-1]["chat"]["options"] == {"generators": False, "allowPython": True}
        ws.send_json({"type": "set_options", "chatId": str(uuid.uuid4()), "options": {"generators": True}})
        assert _pump(ws, "turn_error")[-1]["message"] == "That chat no longer exists."

        # A turn with the switch OFF: the recorded write_file / run_script are refused, nothing runs.
        ws.send_json({"type": "send", "chatId": chat_id, "text": "Once more", "images": [], "scope": "map", "summary": "", "vocabulary": ""})
        got3 = _pump(ws, "turn_done")
        assert [m for m in got3 if m["type"] in ("permission", "script_run")] == []
        assert "runs" not in next(m for m in got3 if m["type"] == "assistant_message")["message"]

    row = await chat_session.get_chat(chat_id)
    assert row.options == {"generators": False, "allowPython": True}
    assert row.messages[1]["runs"][0]["status"] == "ok" and len(row.messages) == 6
    r = await client.get(f"/map-chat/masks/{chat_id}/gen-1-land.png")
    assert r.status_code == 200 and r.content.startswith(b"\x89PNG")
    assert not storage.mask_file(chat_id, "gen-3-land.png")

    # Deleting the chat takes the scratch folder (and its work/) with it.
    assert (storage.chat_dir(chat_id) / "work" / "land_gen.py").exists()
    assert (await client.delete(f"/map-chat/chats/{chat_id}")).status_code == 204
    assert not storage.chat_dir(chat_id).exists()


async def test_stop_kills_a_running_script():
    ctx = GenCtx(allow_python=True)
    turn = chat_session.Turn(conn=None, chat_id=ctx.chat_id)
    turn.get_options = lambda: _const({"generators": True, "allowPython": True})  # type: ignore[assignment]
    turn.send = ctx.send  # type: ignore[assignment]
    await tools.run_tool(turn, "write_file", {"name": "slow.py", "content": "import time\ntime.sleep(60)\n"})
    task = asyncio.ensure_future(tools.run_tool(turn, "run_script", {"script": "slow.py", "timeout_s": 120}))
    for _ in range(100):
        if turn.procs:
            break
        await asyncio.sleep(0.05)
    assert turn.procs
    turn.stopped = True
    await asyncio.to_thread(turn.kill_processes)
    out = _json(await asyncio.wait_for(task, 20))
    assert out["status"] == "failed" and out["ms"] < 20000


async def _const(v):
    return v


def test_sandbox_result_tail():
    r = sandbox.SandboxResult(exit_code=0, ms=1, output="\n".join(f"line {i}" for i in range(100)))
    assert r.tail().splitlines()[0] == "line 60" and len(r.tail().splitlines()) == 40
    assert len(sandbox.SandboxResult(0, 1, "x" * 10000).tail()) == 4000
