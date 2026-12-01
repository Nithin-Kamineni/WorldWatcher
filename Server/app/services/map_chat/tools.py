"""WorldWatcher's tools for Claude (Plan/11 UI9, §5.10b) - our code, deterministic.

Each tool does work that would otherwise cost tokens (tracing a coastline, listing border points,
inventing names, reading the asset catalogue) or relays to the open editor. Claude reaches them
through the stdio MCP server (``mcp_server.py`` -> ``POST /api/map-chat/tool``) or, in tests and
replays, directly (``cli.ReplayRunner``); both land in ``run_tool``.

A tool returns an MCP result: ``{"content": [{"type": "text", "text": ...} | {"type": "image",
"data": b64, "mimeType": ...}], "isError": bool}``.

The two editor tools need a live editor on the chat's WebSocket; the context (``session.Turn``)
provides ``send`` (a ServerMessage) and ``ask`` (a ``query`` / ``validate`` request awaiting the
editor's ``query_result``).
"""
from __future__ import annotations

import asyncio
import json
import random
import re
import uuid
import zlib
from typing import Any, Awaitable, Callable, Dict, List, Optional, Protocol, Tuple

import numpy as np

from app.services.map_chat import generators, sandbox, storage

EDITOR_TIMEOUT_S = 20.0
MAX_PLAN_STEPS = 40
MAX_STEP_COMMANDS = 40
MAX_QUERY_TEXT = 12000
MASK_MAX_EDGE = 2048
REGION_MAX_POINTS = 48
NAME_KINDS = ("country", "region", "settlement", "building", "tavern", "dungeon", "water", "terrain", "person")
#: Always offered (``run_generator`` runs a script the DM saved - no code is written).
TOOL_NAMES = (
    "propose_plan", "editor_query", "sketch_to_land", "reference_to_regions", "place_names", "pick_assets", "run_generator",
)
#: Offered only when the chat's ``generators`` switch is on (UI10).
GENERATOR_TOOL_NAMES = ("write_file", "run_script")

#: The thinking line the editor shows while a tool runs.
THINKING = {
    "propose_plan": "Checking the plan…",
    "editor_query": "Looking at the map…",
    "sketch_to_land": "Tracing your sketch…",
    "reference_to_regions": "Reading the reference map…",
    "place_names": "Rolling names…",
    "pick_assets": "Choosing stamps…",
    "write_file": "Writing a generator…",
    "run_script": "Running a generator…",
    "run_generator": "Running a saved generator…",
}


class ToolContext(Protocol):
    chat_id: str
    plan: Optional[dict]
    invalid_plan: Optional[dict]

    async def send(self, msg: dict) -> None: ...

    async def ask(self, kind: str, payload: dict, timeout: float) -> Tuple[bool, Any, Optional[str]]: ...

    def db(self) -> Any: ...  # an async context manager yielding an AsyncSession


def text_result(text: str, is_error: bool = False) -> dict:
    return {"content": [{"type": "text", "text": text}], "isError": is_error}


def json_result(obj: Any) -> dict:
    return text_result(json.dumps(obj, separators=(",", ":"), ensure_ascii=False))


class ToolError(Exception):
    pass


# ------------------------------------------------------------------ propose_plan


def normalize_plan(title: Any, steps: Any) -> Tuple[Optional[dict], List[str]]:
    """The plan as the wire shape (without planId), or the shape problems."""
    problems: List[str] = []
    if not isinstance(title, str) or not title.strip():
        problems.append("title: a non-empty string is required.")
    if not isinstance(steps, list) or not steps:
        problems.append("steps: a non-empty list is required.")
        return None, problems
    if len(steps) > MAX_PLAN_STEPS:
        problems.append(f"steps: at most {MAX_PLAN_STEPS}.")
    out_steps = []
    for i, st in enumerate(steps[:MAX_PLAN_STEPS]):
        where = f"steps[{i}]"
        if not isinstance(st, dict):
            problems.append(f"{where}: must be an object.")
            continue
        label = st.get("label")
        if not isinstance(label, str) or not label.strip():
            problems.append(f"{where}.label: a non-empty string is required.")
        cmds = st.get("commands")
        if not isinstance(cmds, list) or not cmds:
            problems.append(f"{where}.commands: a non-empty list is required.")
            cmds = []
        if len(cmds) > MAX_STEP_COMMANDS:
            problems.append(f"{where}.commands: at most {MAX_STEP_COMMANDS}.")
        out_cmds = []
        for j, c in enumerate(cmds[:MAX_STEP_COMMANDS]):
            if not isinstance(c, dict) or not isinstance(c.get("name"), str) or not c["name"].strip():
                problems.append(f"{where}.commands[{j}]: needs a command name.")
                continue
            args = c.get("args", {})
            if args is None:
                args = {}
            if not isinstance(args, dict):
                problems.append(f"{where}.commands[{j}].args: must be an object.")
                continue
            out_cmds.append({"name": c["name"].strip(), "args": args})
        step = {"label": (label or "").strip() if isinstance(label, str) else "", "commands": out_cmds}
        note = st.get("note")
        if isinstance(note, str) and note.strip():
            step["note"] = note.strip()
        out_steps.append(step)
    if problems:
        return None, problems
    return {"title": title.strip(), "steps": out_steps}, []


async def propose_plan(ctx: ToolContext, args: dict) -> dict:
    plan, problems = normalize_plan(args.get("title"), args.get("steps"))
    if problems or plan is None:
        return text_result("The plan is malformed - fix and call propose_plan again:\n- " + "\n- ".join(problems), True)
    plan = {"planId": f"plan-{uuid.uuid4().hex[:10]}", **plan}
    await ctx.send({"type": "plan", "chatId": ctx.chat_id, "plan": plan})
    ok, result, error = await ctx.ask("validate", {"plan": plan}, EDITOR_TIMEOUT_S)
    if not ok:
        ctx.invalid_plan = plan
        return text_result(f"The editor could not check the plan ({error or 'no answer'}). It is shown to the DM unchecked.", True)
    found = [str(p) for p in result] if isinstance(result, list) else ([] if not result else [str(result)])
    if found:
        ctx.invalid_plan = plan
        return text_result(
            "The editor found problems - fix and call propose_plan again (same title):\n- " + "\n- ".join(found[:30]), True
        )
    ctx.plan = plan
    ctx.invalid_plan = None
    return text_result("Shown to the DM as a plan card; nothing has changed yet.")


# ------------------------------------------------------------------ editor_query


async def editor_query(ctx: ToolContext, args: dict) -> dict:
    name = args.get("name")
    if not isinstance(name, str) or not name.strip():
        return text_result("editor_query needs a query name.", True)
    qargs = args.get("args") or {}
    if not isinstance(qargs, dict):
        return text_result("editor_query args must be an object.", True)
    ok, result, error = await ctx.ask("query", {"name": name.strip(), "args": qargs}, EDITOR_TIMEOUT_S)
    if not ok:
        return text_result(f"{name}: {error or 'the editor did not answer'}", True)
    if isinstance(result, dict) and isinstance(result.get("data"), str) and str(result.get("mediaType", "")).startswith("image/"):
        data = result["data"]
        if data.startswith("data:"):
            data = data.split(",", 1)[-1]
        return {"content": [{"type": "image", "data": data, "mimeType": result["mediaType"]}], "isError": False}
    text = json.dumps(result, separators=(",", ":"), ensure_ascii=False)
    if len(text) > MAX_QUERY_TEXT:
        text = text[:MAX_QUERY_TEXT] + f"… (truncated, {len(text)} chars)"
    return text_result(text)


# ------------------------------------------------------------------ images (OpenCV)


def _cv2():
    import cv2  # noqa: PLC0415 - heavy, only when a picture tool runs

    return cv2


def _read_bgr(path) -> np.ndarray:
    """The picture as BGR, transparent pixels on white."""
    cv2 = _cv2()
    raw = np.frombuffer(path.read_bytes(), dtype=np.uint8)
    img = cv2.imdecode(raw, cv2.IMREAD_UNCHANGED)
    if img is None:
        raise ToolError("That picture could not be read.")
    if img.ndim == 2:
        return cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    if img.shape[2] == 4:
        alpha = img[:, :, 3:4].astype(np.float32) / 255.0
        rgb = img[:, :, :3].astype(np.float32)
        return (rgb * alpha + 255.0 * (1 - alpha)).astype(np.uint8)
    return img[:, :, :3]


def _shrink(cv2, img: np.ndarray, edge: int) -> np.ndarray:
    h, w = img.shape[:2]
    s = edge / max(h, w)
    if s >= 1:
        return img
    return cv2.resize(img, (max(1, round(w * s)), max(1, round(h * s))), interpolation=cv2.INTER_AREA)


def _contain(src_w: int, src_h: int, dst_w: int, dst_h: int) -> Tuple[float, float, float]:
    """Contain-fit: scale and offset of the source inside the destination (centred)."""
    s = min(dst_w / src_w, dst_h / src_h)
    return s, (dst_w - src_w * s) / 2.0, (dst_h - src_h * s) / 2.0


def trace_sketch(path, canvas_w: int, canvas_h: int, invert: bool = False) -> Tuple[np.ndarray, float]:
    """A sketch -> a land mask of the canvas aspect (uint8, 255 = land, long edge <= 2048).

    Land is what the outside cannot reach: dark filled shapes, and areas enclosed by drawn lines
    (the outside is flooded from the border; whatever it can't reach is land). An opening then
    drops loose strokes (open lines, text) that enclose nothing, and specks are removed."""
    cv2 = _cv2()
    if canvas_w < 1 or canvas_h < 1:
        raise ToolError("canvas_width and canvas_height must be positive.")
    gray = cv2.cvtColor(_shrink(cv2, _read_bgr(path), 1024), cv2.COLOR_BGR2GRAY)
    h, w = gray.shape
    long_edge = max(h, w)
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    _, ink = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    if invert:
        ink = 255 - ink
    k = max(3, (long_edge // 200) | 1)
    ink = cv2.morphologyEx(ink, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))

    # A frame drawn round the whole sketch would enclose everything: drop thin ink that spans it.
    n, labels, stats, _ = cv2.connectedComponentsWithStats(ink, 8)
    for i in range(1, n):
        x, y, bw, bh, area = stats[i]
        if bw >= 0.9 * w and bh >= 0.9 * h and area < 0.12 * w * h:
            ink[labels == i] = 0

    # Flood the outside from a 1 px free border.
    free = np.pad((ink == 0).astype(np.uint8) * 255, 1, constant_values=255)
    flood_mask = np.zeros((free.shape[0] + 2, free.shape[1] + 2), np.uint8)
    cv2.floodFill(free, flood_mask, (0, 0), 128)
    outside = (free[1:-1, 1:-1] == 128)
    land = np.where(outside, 0, 255).astype(np.uint8)

    # Loose strokes enclose nothing: an opening wider than a stroke removes them.
    ok = max(5, (long_edge // 90) | 1)
    land = cv2.morphologyEx(land, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ok, ok)))
    n, labels, stats, _ = cv2.connectedComponentsWithStats(land, 8)
    min_area = 0.0008 * w * h
    for i in range(1, n):
        if stats[i][4] < min_area:
            land[labels == i] = 0

    # Contain-fit into the canvas aspect, long edge <= MASK_MAX_EDGE.
    s_out = min(1.0, MASK_MAX_EDGE / max(canvas_w, canvas_h))
    out_w, out_h = max(1, round(canvas_w * s_out)), max(1, round(canvas_h * s_out))
    s, ox, oy = _contain(w, h, out_w, out_h)
    m = np.float32([[s, 0, ox], [0, s, oy]])
    mask = cv2.warpAffine(land, m, (out_w, out_h), flags=cv2.INTER_LINEAR, borderValue=0)
    fraction = float(mask.mean() / 255.0)
    return mask, fraction


def _write_png(path, arr: np.ndarray) -> None:
    cv2 = _cv2()
    ok, buf = cv2.imencode(".png", arr)
    if not ok:
        raise ToolError("Could not encode the mask.")
    path.write_bytes(buf.tobytes())


def _image_or_error(ctx: ToolContext, image_id: Any):
    p = storage.image_path(ctx.chat_id, str(image_id or ""))
    if p is None:
        raise ToolError(f"No attached picture {image_id!r} in this chat (ids look like 'img1').")
    return p


def _canvas(args: dict) -> Tuple[int, int]:
    try:
        cw, ch = int(args.get("canvas_width")), int(args.get("canvas_height"))
    except (TypeError, ValueError) as exc:
        raise ToolError("canvas_width and canvas_height are required integers.") from exc
    if not (1 <= cw <= 65536 and 1 <= ch <= 65536):
        raise ToolError("canvas_width / canvas_height out of range.")
    return cw, ch


async def sketch_to_land(ctx: ToolContext, args: dict) -> dict:
    path = _image_or_error(ctx, args.get("image_id"))
    cw, ch = _canvas(args)
    invert = bool(args.get("invert", False))
    mask, fraction = await asyncio.to_thread(trace_sketch, path, cw, ch, invert)
    name = f"land-{uuid.uuid4().hex[:10]}.png"
    out = storage.masks_dir(ctx.chat_id, create=True) / name
    await asyncio.to_thread(_write_png, out, mask)
    return json_result({
        "maskUrl": f"/api/map-chat/masks/{ctx.chat_id}/{name}",
        "landFraction": round(fraction, 4),
        "width": int(mask.shape[1]),
        "height": int(mask.shape[0]),
        "hint": "use land.fromImage {url: maskUrl}" + (" - almost no land was found; is the sketch inverted?" if fraction < 0.01 else ""),
    })


def _simplify(cv2, contour: np.ndarray, max_points: int) -> np.ndarray:
    peri = cv2.arcLength(contour, True)
    eps = 0.003 * peri
    approx = cv2.approxPolyDP(contour, eps, True)
    while len(approx) > max_points and eps < peri:
        eps *= 1.4
        approx = cv2.approxPolyDP(contour, eps, True)
    return approx.reshape(-1, 2)


def find_regions(path, canvas_w: int, canvas_h: int, max_regions: int = 8) -> List[dict]:
    """Coloured regions of a reference map, largest first: k-means in Lab, clusters with nearly
    the same colour merged, the background (the border's colour), near-white, near-black (ink) and
    tiny clusters ignored; per cluster its largest outline, simplified, in canvas px."""
    cv2 = _cv2()
    max_regions = max(1, min(16, int(max_regions)))
    img = _shrink(cv2, _read_bgr(path), 512)
    img = cv2.medianBlur(img, 5)
    h, w = img.shape[:2]
    lab = cv2.cvtColor(img.astype(np.float32) / 255.0, cv2.COLOR_BGR2Lab).reshape(-1, 3)
    k = min(max_regions + 4, 16)
    cv2.setRNGSeed(12345)
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 30, 0.5)
    _, labels, centers = cv2.kmeans(lab, k, None, criteria, 3, cv2.KMEANS_PP_CENTERS)
    labels = labels.reshape(-1)

    # Merge clusters whose colours are nearly the same (k-means splits a flat colour happily).
    parent = list(range(k))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for a in range(k):
        for b in range(a + 1, k):
            if np.linalg.norm(centers[a] - centers[b]) < 14.0:
                parent[find(a)] = find(b)
    roots = np.array([find(i) for i in range(k)])
    merged = roots[labels].reshape(h, w)

    border = np.concatenate([merged[0, :], merged[-1, :], merged[:, 0], merged[:, -1]])
    background = int(np.bincount(border).argmax())
    s, ox, oy = _contain(w, h, canvas_w, canvas_h)
    total = float(h * w)
    regions = []
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    for r in sorted(set(roots.tolist())):
        if r == background:
            continue
        sel = merged == r
        area = float(sel.sum())
        if area / total < 0.01:
            continue
        mean_lab = lab[sel.reshape(-1)].mean(axis=0)
        lightness, chroma = float(mean_lab[0]), float(np.hypot(mean_lab[1], mean_lab[2]))
        if (lightness > 90 and chroma < 10) or lightness < 18:
            continue  # paper or ink
        mask = cv2.morphologyEx(sel.astype(np.uint8) * 255, cv2.MORPH_OPEN, kernel)
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        if not contours:
            continue
        biggest = max(contours, key=cv2.contourArea)
        if cv2.contourArea(biggest) < 0.005 * total:
            continue
        pts = _simplify(cv2, biggest, REGION_MAX_POINTS)
        if len(pts) < 3:
            continue
        flat: List[float] = []
        for x, y in pts:
            flat += [round(float(x) * s + ox, 1), round(float(y) * s + oy, 1)]
        b, g, rr = img.reshape(-1, 3)[sel.reshape(-1)].mean(axis=0)
        regions.append({
            "colour": "#{:02x}{:02x}{:02x}".format(int(rr), int(g), int(b)),
            "points": flat,
            "areaFraction": round(area / total, 4),
        })
    regions.sort(key=lambda r: -r["areaFraction"])
    return regions[:max_regions]


async def reference_to_regions(ctx: ToolContext, args: dict) -> dict:
    path = _image_or_error(ctx, args.get("image_id"))
    cw, ch = _canvas(args)
    regions = await asyncio.to_thread(find_regions, path, cw, ch, int(args.get("max_regions") or 8))
    if not regions:
        return text_result("No coloured regions found (the picture looks like line art or a single colour).")
    return json_result({"regions": regions, "hint": "territory.add {points, colour, name}"})


# ------------------------------------------------------------------ place_names


_KIND_SUFFIX = re.compile(r"\s+(?:town|city|village|hamlet|metropolis|capital|military outpost|outpost|fortress|port)$", re.I)


def clean_name(raw: str) -> str:
    """Python twin of names.ts ``cleanName``: roll numbers, trailing glosses and kind words go."""
    orig = re.sub(r"\s+", " ", raw or "").strip()
    s = re.sub(r"^\d+(?:\s*[-–]\s*\d+)?[.)]?\s+", "", orig)
    s = re.sub(r"\s*\([^)]*\)\s*$", "", s)
    s = re.sub(r"\s+[-–—:]\s+.*$", "", s)
    if len(s.split(" ")) >= 2:
        s = _KIND_SUFFIX.sub("", s)
    s = re.sub(r"[.;,]+$", "", s).strip()
    return s or orig


async def _name_tables(db, kind: str) -> List[Tuple[str, str]]:
    from sqlalchemy import text as sql  # noqa: PLC0415

    rows = await db.execute(sql(
        """SELECT rt.id::text, rt.name FROM random_tables rt
           JOIN random_table_tag rtt ON rtt.table_id = rt.id
           JOIN tag t ON t.id = rtt.tag_id
           WHERE t.namespace = 'names' AND t.value = :kind
           ORDER BY rt.name, rt.id"""
    ), {"kind": kind})
    return [(r[0], r[1]) for r in rows]


async def _table_rows(db, table_id: str) -> dict:
    from sqlalchemy import text as sql  # noqa: PLC0415

    t = (await db.execute(sql("SELECT name, combine_template FROM random_tables WHERE id = :id"), {"id": table_id})).first()
    if not t:
        return {"name": "", "template": None, "columns": []}
    cols = (await db.execute(sql(
        "SELECT id::text, name, die_count, die_sides, die_modifier FROM table_columns WHERE table_id = :id ORDER BY sort_order, name"
    ), {"id": table_id})).all()
    columns = []
    for cid, cname, dc, ds, dm in cols:
        entries = (await db.execute(sql(
            """SELECT e.min, e.max, e.weight, e.kind, e.text, e.target_table_id::text,
                      COALESCE(c.name, n.name, i.name) AS ref_name
               FROM table_entries e
               LEFT JOIN creatures c ON c.id = e.creature_id
               LEFT JOIN creatures n ON n.id = e.npc_id
               LEFT JOIN items i ON i.id = e.item_id
               WHERE e.column_id = :cid ORDER BY e.sort_order, e.min NULLS LAST, e.id"""
        ), {"cid": cid})).all()
        columns.append({"name": cname, "dice": (dc or 1, ds or 0, dm or 0), "entries": [tuple(e) for e in entries]})
    return {"name": t[0], "template": t[1], "columns": columns}


def _pick_entry(col: dict, rng: random.Random):
    es = [e for e in col["entries"] if e[3] != "text" or (e[4] or "").strip()]
    if not es:
        return None
    dc, ds, dm = col["dice"]
    if ds > 0 and all(e[0] is not None and e[1] is not None for e in es):
        t = dm + sum(rng.randint(1, ds) for _ in range(max(1, dc)))
        for e in es:
            if e[0] <= t <= e[1]:
                return e
    weights = [max(0, e[2] if e[2] is not None else 1) for e in es]
    if sum(weights) <= 0:
        return rng.choice(es)
    return rng.choices(es, weights=weights, k=1)[0]


async def _roll(db, table: dict, rng: random.Random, cache: dict, depth: int = 0) -> str:
    parts: List[Tuple[str, str]] = []
    for col in table["columns"]:
        e = _pick_entry(col, rng)
        if not e:
            continue
        kind, text_, target, ref = e[3], e[4], e[5], e[6]
        if kind == "table_ref" and target and depth < 4:
            if target not in cache:
                cache[target] = await _table_rows(db, target)
            val = await _roll(db, cache[target], rng, cache, depth + 1) or (text_ or "")
        elif kind == "text":
            val = text_ or ""
        else:
            val = ref or text_ or ""
        val = clean_name(val) if val else ""
        if val:
            parts.append((col["name"], val))
    if not parts:
        return ""
    tpl = table.get("template")
    if tpl:
        by = dict(parts)
        missing = []

        def sub(m):
            key = m.group(1)
            if key in by:
                return by[key]
            cm = re.match(r"^col(\d+)$", key)
            if cm and int(cm.group(1)) < len(parts):
                return parts[int(cm.group(1))][1]
            missing.append(key)
            return ""

        out = re.sub(r"\{([^{}]*)\}", sub, tpl)
        if not missing and out.strip():
            return re.sub(r"\s+", " ", out).strip()
    return " ".join(p[1] for p in parts)


async def roll_names(db, kind: str, count: int, style: Optional[str] = None, seed: int = 1) -> Tuple[List[str], List[str]]:
    """Distinct names of ``kind`` (deterministic for the same rows and seed) and the tables used."""
    tables = await _name_tables(db, kind)
    if style:
        styled = [t for t in tables if style.lower() in t[1].lower()]
        tables = styled or tables
    if not tables:
        return [], []
    rng = random.Random(seed)
    cache: Dict[str, dict] = {}
    names: List[str] = []
    seen = set()
    used: List[str] = []
    attempts = 0
    while len(names) < count and attempts < count * 12:
        attempts += 1
        tid, tname = tables[rng.randrange(len(tables))]
        if tid not in cache:
            cache[tid] = await _table_rows(db, tid)
        name = await _roll(db, cache[tid], rng, cache)
        if name and name.lower() not in seen:
            seen.add(name.lower())
            names.append(name)
            if tname not in used:
                used.append(tname)
    return names, used


async def place_names(ctx: ToolContext, args: dict) -> dict:
    kind = str(args.get("kind") or "").strip().lower()
    if kind not in NAME_KINDS:
        return text_result(f"kind must be one of: {', '.join(NAME_KINDS)}.", True)
    try:
        count = max(1, min(50, int(args.get("count") or 1)))
    except (TypeError, ValueError):
        count = 1
    style = args.get("style") if isinstance(args.get("style"), str) and args.get("style").strip() else None
    seed = args.get("seed")
    if not isinstance(seed, int):
        seed = zlib.crc32(f"{ctx.chat_id}:{kind}:{count}:{style or ''}".encode())
    async with ctx.db() as db:
        names, used = await roll_names(db, kind, count, style, seed)
    if not names:
        return text_result(f"No name tables are tagged names:{kind} in this database; invent names sparingly or ask the DM.")
    return json_result({"names": names, "tables": used, "seed": seed})


# ------------------------------------------------------------------ pick_assets


async def search_assets(db, terms: List[str], style: Optional[str], mode: str, limit: int) -> List[dict]:
    """Per term, the stamp rows the catalogue search ranks first (same filters and order as
    ``GET /editor-assets``)."""
    from sqlalchemy import select  # noqa: PLC0415

    from app.api.routers.editor_assets import _Filters, _filtered, _ordering  # noqa: PLC0415
    from app.models.map_projects import EditorAsset  # noqa: PLC0415

    out = []
    for term in terms:
        f = _Filters(kind="stamp", q=term)
        stmt = (
            _filtered(select(EditorAsset.id, EditorAsset.name, EditorAsset.category, EditorAsset.source), f)
            .order_by(*_ordering(mode=mode, prefer_style=style, q=term))
            .limit(limit)
        )
        rows = (await db.execute(stmt)).all()
        out.append({
            "term": term,
            "assets": [{"id": str(r[0]), "name": r[1], "category": r[2], "source": r[3]} for r in rows],
        })
    return out


async def pick_assets(ctx: ToolContext, args: dict) -> dict:
    terms = args.get("terms")
    if isinstance(terms, str):
        terms = [terms]
    if not isinstance(terms, list) or not terms:
        return text_result("pick_assets needs terms: a list of search words.", True)
    terms = [str(t).strip() for t in terms if str(t).strip()][:12]
    mode = args.get("mode") if args.get("mode") in ("atlas", "battlemap") else "atlas"
    style = args.get("style") if isinstance(args.get("style"), str) and args.get("style").strip() else None
    try:
        limit = max(1, min(24, int(args.get("limit") or 8)))
    except (TypeError, ValueError):
        limit = 8
    async with ctx.db() as db:
        found = await search_assets(db, terms, style, mode, limit)
    return json_result({"results": found})


# ------------------------------------------------------------------ Claude's own generators (UI10)
#
# write_file / run_script exist only while the chat's `generators` switch is on; run_script asks
# the DM first (a `permission` request the editor answers allow / deny / allow-always) unless the
# chat's `allowPython` is on. A denied, unanswered or stopped ask NEVER starts a process. Runs go
# through sandbox.py; the PNGs a run wrote are copied to masks/ as gen-<n>-<stem>.png and handed
# back as URLs (never as image content - that would cost tokens). run_generator runs a script the
# DM saved (generators.py) without asking, in a fresh copy.
#
# The context may provide (all optional, so a bare FakeCtx works): get_options() / options,
# set_options(patch), runs (a list the turn stores on the assistant message) and
# on_process_start(proc) (the turn kills it on Stop).

PERMISSION_TIMEOUT_S = 300.0
RUN_TIMEOUT_DEFAULT_S = 60
RUN_TIMEOUT_MAX_S = 300
MAX_CODE_CHARS = 20000
MAX_SCRIPT_ARGS = 32
MAX_ARG_CHARS = 500
MAX_RUN_OUTPUTS = 12
MAX_RUN_OUTPUT_BYTES = 64 * 1024 * 1024
DEFAULT_OPTIONS = {"generators": False, "allowPython": False}
_PNG_SIG = b"\x89PNG\r\n\x1a\n"
_STEM_RE = re.compile(r"[^A-Za-z0-9_-]+")
_PICTURE_RE = re.compile(r"^img\d+\.(png|jpg|webp)$")
_GENERATORS_OFF = (
    "Writing and running your own scripts is off in this chat (the DM can turn it on under the chat's "
    "Advanced options). Use the built-in commands, or run_generator for a generator the DM saved."
)


def normalize_options(raw: Any) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    return {"generators": bool(raw.get("generators")), "allowPython": bool(raw.get("allowPython"))}


async def _options(ctx: ToolContext) -> dict:
    fn = getattr(ctx, "get_options", None)
    if fn is not None:
        return normalize_options(await fn())
    return normalize_options(getattr(ctx, "options", None))


async def _allow_python(ctx: ToolContext) -> None:
    fn = getattr(ctx, "set_options", None)
    if fn is not None:
        await fn({"allowPython": True})
        return
    opts = normalize_options(getattr(ctx, "options", None))
    opts["allowPython"] = True
    try:
        ctx.options = opts  # type: ignore[attr-defined]
    except AttributeError:
        pass


async def _emit_run(ctx: ToolContext, run: dict) -> None:
    snap = {**run, **({"outputs": [dict(o) for o in run["outputs"]]} if "outputs" in run else {})}
    runs = getattr(ctx, "runs", None)
    if isinstance(runs, list):
        for i, r in enumerate(runs):
            if r.get("runId") == snap["runId"]:
                runs[i] = snap
                break
        else:
            runs.append(snap)
    await ctx.send({"type": "script_run", "chatId": ctx.chat_id, "run": snap})


def _next_run_number(chat_id: str) -> int:
    """The chat's run counter (kept beside work/, where no script can touch it)."""
    f = storage.chat_dir(chat_id, create=True) / ".run_counter"
    try:
        n = int(f.read_text(encoding="ascii").strip() or 0)
    except (OSError, ValueError):
        n = 0
    n += 1
    f.write_text(str(n), encoding="ascii")
    return n


def _script_args(raw: Any) -> List[str]:
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ToolError("args must be a list of strings.")
    if len(raw) > MAX_SCRIPT_ARGS:
        raise ToolError(f"At most {MAX_SCRIPT_ARGS} args.")
    out = []
    for a in raw:
        if isinstance(a, bool) or not isinstance(a, (str, int, float)):
            raise ToolError("args must be strings (or numbers).")
        s = str(a)
        if len(s) > MAX_ARG_CHARS or "\x00" in s:
            raise ToolError(f"Each arg must be under {MAX_ARG_CHARS} characters.")
        out.append(s)
    return out


def _run_timeout(raw: Any) -> int:
    if raw is None:
        return RUN_TIMEOUT_DEFAULT_S
    try:
        v = int(raw)
    except (TypeError, ValueError):
        raise ToolError("timeout_s must be an integer (seconds).") from None
    return max(1, min(RUN_TIMEOUT_MAX_S, v))


def _command(script: str, argv: List[str]) -> str:
    import subprocess  # noqa: PLC0415

    return "python " + subprocess.list2cmdline([script, *argv])


def _png_size(path) -> Optional[Tuple[int, int]]:
    try:
        with open(path, "rb") as fh:
            head = fh.read(24)
    except OSError:
        return None
    if len(head) < 24 or not head.startswith(_PNG_SIG) or head[12:16] != b"IHDR":
        return None
    return int.from_bytes(head[16:20], "big"), int.from_bytes(head[20:24], "big")


def _png_snapshot(workdir) -> Dict[str, Tuple[int, int]]:
    import os  # noqa: PLC0415

    snap: Dict[str, Tuple[int, int]] = {}
    for dirpath, dirnames, filenames in os.walk(workdir):
        dirnames[:] = [d for d in dirnames if d != "_tmp"]
        for fn in filenames:
            if fn.lower().endswith(".png"):
                p = os.path.join(dirpath, fn)
                try:
                    st = os.stat(p)
                except OSError:
                    continue
                snap[os.path.relpath(p, workdir).replace("\\", "/")] = (st.st_mtime_ns, st.st_size)
    return snap


def _collect_outputs(chat_id: str, workdir, before: Dict[str, Tuple[int, int]], n: int) -> List[dict]:
    """Copies every PNG the run wrote or changed into masks/ as gen-<n>-<stem>.png."""
    import shutil  # noqa: PLC0415
    from pathlib import Path  # noqa: PLC0415

    after = _png_snapshot(workdir)
    changed = sorted(k for k, v in after.items() if before.get(k) != v)
    masks = storage.masks_dir(chat_id, create=True)
    out: List[dict] = []
    used = set()
    for rel in changed:
        if len(out) >= MAX_RUN_OUTPUTS:
            break
        p = Path(workdir) / rel
        try:
            if p.stat().st_size > MAX_RUN_OUTPUT_BYTES:
                continue
        except OSError:
            continue
        size = _png_size(p)
        if not size:
            continue
        stem = _STEM_RE.sub("-", Path(rel).stem).strip("-")[:40] or "image"
        name = f"gen-{n}-{stem}.png"
        i = 2
        while name in used:
            name = f"gen-{n}-{stem}-{i}.png"
            i += 1
        used.add(name)
        shutil.copyfile(p, masks / name)
        out.append({"name": rel, "url": f"/api/map-chat/masks/{chat_id}/{name}", "width": size[0], "height": size[1]})
    return out


def _picture_files(chat_id: str) -> list:
    try:
        d = storage.chat_dir(chat_id)
    except ValueError:
        return []
    if not d.is_dir():
        return []
    return [f for f in d.iterdir() if f.is_file() and _PICTURE_RE.match(f.name)]


async def _execute(ctx: ToolContext, run: dict, workdir, script: str, argv: List[str], timeout_s: int, n: int) -> dict:
    run["status"] = "running"
    await _emit_run(ctx, run)
    before = await asyncio.to_thread(_png_snapshot, workdir)
    res = await asyncio.to_thread(
        sandbox.run_python, workdir, script, argv, timeout_s, _picture_files(ctx.chat_id), getattr(ctx, "on_process_start", None)
    )
    outputs = await asyncio.to_thread(_collect_outputs, ctx.chat_id, workdir, before, n)
    if res.timed_out:
        status = "timeout"
    elif res.blocked:
        status = "blocked"
    elif res.exit_code == 0:
        status = "ok"
    else:
        status = "failed"
    run.update({"status": status, "exitCode": res.exit_code, "ms": res.ms, "output": res.tail(), "outputs": outputs})
    if res.blocked:
        run["blocked"] = res.blocked[0]
    await _emit_run(ctx, run)
    body: dict = {"status": status, "exitCode": res.exit_code, "ms": res.ms, "output": run["output"], "outputs": outputs}
    if res.blocked:
        body["blocked"] = res.blocked
        body["hint"] = (
            "The sandbox refused that. A script may only write inside its own folder, read that folder and the "
            "chat's pictures, and has no network, no processes and no ctypes."
        )
    elif status == "timeout":
        body["hint"] = f"Stopped after {timeout_s} s. Make it faster (smaller arrays, vectorised numpy) or pass a larger timeout_s (max {RUN_TIMEOUT_MAX_S})."
    elif outputs:
        body["hint"] = (
            "Use an output's url in a propose_plan step: land.fromImage {url} (white = land), elevation.fromImage {url} "
            "(white = high) or colour.fromImage {url}. The DM can untick or re-roll that step."
        )
    elif status == "ok":
        body["hint"] = "The script wrote no PNG. Write masks with cv2.imwrite('name.png', array) at the canvas size (or its aspect)."
    return text_result(json.dumps(body, ensure_ascii=False), status != "ok")


async def write_file(ctx: ToolContext, args: dict) -> dict:
    if not (await _options(ctx))["generators"]:
        return text_result(_GENERATORS_OFF, True)
    name = args.get("name")
    content = args.get("content")
    if not generators.plain_name(name):
        return text_result("name must be a plain file name ending in .py, .json, .txt or .csv (no folders, no '..').", True)
    if not isinstance(content, str):
        return text_result("content must be a string.", True)
    data = content.encode("utf-8")
    if len(data) > generators.MAX_FILE_BYTES:
        return text_result(f"Too big: at most {generators.MAX_FILE_BYTES // 1024} kB per file.", True)
    work = generators.work_dir(ctx.chat_id, create=True)
    target = work / name
    if not target.exists():
        count = sum(1 for f in work.iterdir() if f.is_file() and generators.plain_name(f.name))
        if count >= generators.MAX_FILES:
            return text_result(f"The scratch folder already holds {generators.MAX_FILES} files; overwrite one instead.", True)
    await asyncio.to_thread(target.write_bytes, data)
    return json_result({"written": name, "bytes": len(data), "hint": "run_script {script} runs a .py here; the DM is asked first."})


async def run_script(ctx: ToolContext, args: dict) -> dict:
    opts = await _options(ctx)
    if not opts["generators"]:
        return text_result(_GENERATORS_OFF, True)
    script = args.get("script")
    if not generators.plain_name(script, (".py",)):
        return text_result("script must be a plain .py file name in the scratch folder (write_file it first).", True)
    work = generators.work_dir(ctx.chat_id, create=True)
    path = work / script
    if not path.is_file():
        return text_result(f"No {script} in the scratch folder - write_file it first.", True)
    argv = _script_args(args.get("args"))
    timeout_s = _run_timeout(args.get("timeout_s"))
    code = path.read_text(encoding="utf-8", errors="replace")
    run: dict = {"runId": f"run-{uuid.uuid4().hex[:10]}", "script": script, "command": _command(script, argv), "status": "asking"}
    if not opts["allowPython"]:
        await _emit_run(ctx, run)
        ok, result, error = await ctx.ask("permission", {
            "chatId": ctx.chat_id,
            "run": dict(run),
            "code": code[:MAX_CODE_CHARS],
            "codeTruncated": len(code) > MAX_CODE_CHARS,
        }, PERMISSION_TIMEOUT_S)
        decision = result.get("decision") if ok and isinstance(result, dict) else None
        if decision not in ("allow", "allow-always"):
            run["status"] = "denied"
            await _emit_run(ctx, run)
            why = "The DM denied it" if ok else f"No answer ({error or 'timed out'}), so it was treated as denied"
            return text_result(
                f"{why}: `{run['command']}` did NOT run. Do not retry the same command - continue without it, "
                "or say in your reply what it would have done so the DM can decide.", True,
            )
        if decision == "allow-always":
            await _allow_python(ctx)
    n = await asyncio.to_thread(_next_run_number, ctx.chat_id)
    return await _execute(ctx, run, work, script, argv, timeout_s, n)


async def run_generator(ctx: ToolContext, args: dict) -> dict:
    name = str(args.get("name") or "").strip()
    gen = await asyncio.to_thread(generators.find, name)
    if gen is None:
        saved = [g["slug"] for g in await asyncio.to_thread(generators.list_generators)]
        return text_result(f"No saved generator {name!r}. Saved: {', '.join(saved) if saved else 'none yet'}.", True)
    argv = _script_args(args.get("args"))
    timeout_s = _run_timeout(args.get("timeout_s"))
    n = await asyncio.to_thread(_next_run_number, ctx.chat_id)
    workdir = generators.work_dir(ctx.chat_id, create=True) / f"_gen-{gen['slug']}-{n}"
    await asyncio.to_thread(generators.copy_into, gen, workdir)
    run = {
        "runId": f"run-{uuid.uuid4().hex[:10]}", "script": gen["script"], "command": _command(gen["script"], argv),
        "status": "running", "generator": gen["slug"],
    }
    return await _execute(ctx, run, workdir, gen["script"], argv, timeout_s, n)


# ------------------------------------------------------------------ dispatch

_TOOLS: Dict[str, Callable[[ToolContext, dict], Awaitable[dict]]] = {
    "propose_plan": propose_plan,
    "editor_query": editor_query,
    "sketch_to_land": sketch_to_land,
    "reference_to_regions": reference_to_regions,
    "place_names": place_names,
    "pick_assets": pick_assets,
    "write_file": write_file,
    "run_script": run_script,
    "run_generator": run_generator,
}


def bare_name(name: str) -> str:
    """``mcp__ww__propose_plan`` -> ``propose_plan``."""
    return name.split("__")[-1] if name.startswith("mcp__") else name


async def run_tool(ctx: ToolContext, name: str, args: Any) -> dict:
    fn = _TOOLS.get(bare_name(name or ""))
    if fn is None:
        return text_result(f"Unknown tool {name!r}.", True)
    if not isinstance(args, dict):
        args = {}
    try:
        return await fn(ctx, args)
    except ToolError as exc:
        return text_result(str(exc), True)
    except Exception as exc:  # noqa: BLE001 - a tool failure goes back to Claude, never kills the turn
        return text_result(f"{bare_name(name)} failed: {type(exc).__name__}: {exc}", True)
