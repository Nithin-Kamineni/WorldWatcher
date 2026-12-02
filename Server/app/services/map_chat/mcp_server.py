"""WorldWatcher's tools for Claude Code, as a stdio MCP server (Plan/11 UI9, §5.10b).

Claude Code starts this once per turn (the backend writes the MCP config that names it); it runs
under the backend's venv python and must stay STDLIB-ONLY (Python 3.9+, no app imports). It only
relays: each ``tools/call`` POSTs ``{chatId, token, tool, args}`` to ``WW_MAP_CHAT_URL`` (the
backend's ``/api/map-chat/tool``, loopback, token per turn) and returns the backend's content list
(text and image items). The real work and every rule live in ``app/services/map_chat/tools.py``.

Protocol: newline-delimited JSON-RPC 2.0 on stdin/stdout. ``initialize`` echoes the client's
protocol version; ``tools/list``; ``tools/call``; other requests get ``{}``; notifications are
ignored. Nothing but JSON-RPC may be written to stdout - diagnostics go to stderr.
"""
import json
import os
import sys
import urllib.error
import urllib.request

SERVER_NAME = "ww"
SERVER_VERSION = "1.0.0"
#: run_script may wait up to 5 min for the DM's answer and then run up to 5 min (UI10).
CALL_TIMEOUT_S = 660

_STR = {"type": "string"}
_INT = {"type": "integer"}

TOOLS = [
    {
        "name": "propose_plan",
        "description": (
            "Show the DM a plan card: an ordered list of steps, each a few WorldWatcher automation commands "
            "(only names from the vocabulary). Changes NOTHING by itself - the DM previews and applies it. "
            "The editor checks every command; problems come back as this tool's result: fix them and call "
            "propose_plan again. One plan per request; a refinement re-proposes the whole plan with the same title."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "Short plan title."},
                "steps": {
                    "type": "array",
                    "minItems": 1,
                    "items": {
                        "type": "object",
                        "properties": {
                            "label": {"type": "string", "description": "What the DM reads, e.g. 'Raise an archipelago'."},
                            "commands": {
                                "type": "array",
                                "minItems": 1,
                                "items": {
                                    "type": "object",
                                    "properties": {"name": _STR, "args": {"type": "object"}},
                                    "required": ["name"],
                                },
                            },
                            "note": {"type": "string", "description": "Optional one-line reason."},
                        },
                        "required": ["label", "commands"],
                    },
                },
            },
            "required": ["title", "steps"],
        },
    },
    {
        "name": "editor_query",
        "description": "Run one READ-ONLY editor query (a query name from the vocabulary, e.g. world.describe - start with it -, label.list, territory.list, view.screenshot) and get its result.",
        "inputSchema": {
            "type": "object",
            "properties": {"name": _STR, "args": {"type": "object"}},
            "required": ["name"],
        },
    },
    {
        "name": "sketch_to_land",
        "description": (
            "Trace an attached sketch (image id like 'img1') into a land mask fitted to the canvas: dark filled shapes "
            "and areas enclosed by drawn coastlines become land. Returns maskUrl - use it in a land.fromImage step. "
            "invert=true when the sketch draws the WATER dark."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "image_id": _STR,
                "canvas_width": _INT,
                "canvas_height": _INT,
                "invert": {"type": "boolean"},
            },
            "required": ["image_id", "canvas_width", "canvas_height"],
        },
    },
    {
        "name": "reference_to_regions",
        "description": "Find the coloured regions of an attached reference map (image id) and return each as an outline in canvas px (flat [x0,y0,x1,y1,...]) with its colour, for territory.add steps.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "image_id": _STR,
                "canvas_width": _INT,
                "canvas_height": _INT,
                "max_regions": {"type": "integer", "minimum": 1, "maximum": 16},
            },
            "required": ["image_id", "canvas_width", "canvas_height"],
        },
    },
    {
        "name": "place_names",
        "description": "Roll distinct place names from the DM's name tables. kind: country, region, settlement, building, tavern, dungeon, water, terrain, person. style: optional word to prefer tables whose name contains it.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "kind": _STR,
                "count": {"type": "integer", "minimum": 1, "maximum": 50},
                "style": _STR,
                "seed": _INT,
            },
            "required": ["kind", "count"],
        },
    },
    {
        "name": "pick_assets",
        "description": "Ranked stamp asset ids for search terms (e.g. ['volcano','pine forest']), for scatter.fill / stamp.place 'assets'.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "terms": {"type": "array", "items": _STR, "minItems": 1, "maxItems": 12},
                "style": _STR,
                "mode": {"type": "string", "enum": ["atlas", "battlemap"]},
                "limit": {"type": "integer", "minimum": 1, "maximum": 24},
            },
            "required": ["terms"],
        },
    },
    {
        "name": "run_generator",
        "description": (
            "Run a generator the DM saved (listed under [Saved generators] in the message) in a sandbox - no code to "
            "write, nothing asked. Returns JSON {status, exitCode, ms, output, outputs:[{name,url,width,height}]}: put "
            "an output url in a propose_plan step - land.fromImage {url} (white = land), elevation.fromImage {url} "
            "(white = high) or colour.fromImage {url}."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "The saved generator's slug (or name)."},
                "args": {"type": "array", "items": _STR, "maxItems": 32},
                "timeout_s": {"type": "integer", "minimum": 1, "maximum": 300},
            },
            "required": ["name"],
        },
    },
]

#: UI10: offered only when the chat's generators switch is on (WW_MAP_CHAT_GENERATORS=1).
GENERATOR_TOOLS = [
    {
        "name": "write_file",
        "description": (
            "Write a text file (.py, .json, .txt or .csv; a plain name, no folders; <= 200 kB) into this chat's "
            "scratch folder, for run_script. Overwrites a file of the same name."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {"name": _STR, "content": _STR},
            "required": ["name", "content"],
        },
    },
    {
        "name": "run_script",
        "description": (
            "Run `python <script> [args]` (a .py you wrote with write_file) in a sandbox: cwd = the scratch folder, "
            "writes only inside it, reads only it and the chat's attached pictures (one folder up: ../img1.png), "
            "no network, no processes. numpy and opencv-python are installed. "
            "The DM is asked to allow every run first; if denied it did not run - do not retry the same thing. "
            "Write PNG masks (e.g. cv2.imwrite('land.png', mask)) at the canvas size; they come back as "
            "outputs:[{name,url,width,height}] - never as pixels. Put an output url in a propose_plan step: "
            "land.fromImage {url} (white = land), elevation.fromImage {url} (white = high) or colour.fromImage {url}."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "script": _STR,
                "args": {"type": "array", "items": _STR, "maxItems": 32},
                "timeout_s": {"type": "integer", "minimum": 1, "maximum": 300, "description": "Default 60."},
            },
            "required": ["script"],
        },
    },
]


def advertised_tools():
    """TOOLS, plus write_file / run_script when the chat's generators switch is on."""
    if os.environ.get("WW_MAP_CHAT_GENERATORS", "") == "1":
        return TOOLS + GENERATOR_TOOLS
    return TOOLS


def _log(msg):
    sys.stderr.write(f"[ww-mcp] {msg}\n")
    sys.stderr.flush()


def _send(obj):
    # Bytes, so Windows text mode never turns the newline into \r\n.
    out = sys.stdout.buffer if hasattr(sys.stdout, "buffer") else None
    line = json.dumps(obj, separators=(",", ":")) + "\n"
    if out is not None:
        out.write(line.encode("utf-8"))
        out.flush()
    else:
        sys.stdout.write(line)
        sys.stdout.flush()


def _call_backend(tool, args):
    url = os.environ.get("WW_MAP_CHAT_URL", "")
    body = json.dumps({
        "chatId": os.environ.get("WW_MAP_CHAT_ID", ""),
        "token": os.environ.get("WW_MAP_CHAT_TOKEN", ""),
        "tool": tool,
        "args": args or {},
    }).encode("utf-8")
    req = urllib.request.Request(url, data=body, method="POST", headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=CALL_TIMEOUT_S) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[:500]
        return {"content": [{"type": "text", "text": f"WorldWatcher refused the call ({exc.code}): {detail}"}], "isError": True}
    except Exception as exc:  # noqa: BLE001 - any failure is reported to Claude, never raised
        return {"content": [{"type": "text", "text": f"WorldWatcher is not reachable: {exc}"}], "isError": True}
    content = data.get("content") if isinstance(data, dict) else None
    if not isinstance(content, list):
        content = [{"type": "text", "text": json.dumps(data)}]
    return {"content": content, "isError": bool(isinstance(data, dict) and data.get("isError"))}


def handle(msg):
    """One JSON-RPC message -> the reply object, or None (notifications)."""
    if not isinstance(msg, dict):
        return None
    mid = msg.get("id")
    method = msg.get("method")
    if mid is None:
        return None
    if method == "initialize":
        params = msg.get("params") or {}
        return {
            "jsonrpc": "2.0",
            "id": mid,
            "result": {
                "protocolVersion": params.get("protocolVersion") or "2024-11-05",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            },
        }
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": mid, "result": {"tools": advertised_tools()}}
    if method == "tools/call":
        params = msg.get("params") or {}
        name = params.get("name")
        if name not in {t["name"] for t in advertised_tools()}:
            return {"jsonrpc": "2.0", "id": mid, "result": {"content": [{"type": "text", "text": f"Unknown tool {name!r}."}], "isError": True}}
        return {"jsonrpc": "2.0", "id": mid, "result": _call_backend(name, params.get("arguments") or {})}
    if method == "ping":
        return {"jsonrpc": "2.0", "id": mid, "result": {}}
    return {"jsonrpc": "2.0", "id": mid, "result": {}}


def main():
    stdin = sys.stdin.buffer if hasattr(sys.stdin, "buffer") else sys.stdin
    for raw in stdin:
        line = raw.decode("utf-8", "replace").strip() if isinstance(raw, bytes) else raw.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            _log(f"bad json: {line[:200]}")
            continue
        try:
            reply = handle(msg)
        except Exception as exc:  # noqa: BLE001
            _log(f"error: {exc}")
            reply = {"jsonrpc": "2.0", "id": msg.get("id"), "error": {"code": -32603, "message": str(exc)}} if isinstance(msg, dict) and msg.get("id") is not None else None
        if reply is not None:
            _send(reply)


if __name__ == "__main__":
    main()
