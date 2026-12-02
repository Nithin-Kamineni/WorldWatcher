"""Atlas book (F21): every level of a world's atlas as ONE printed PDF - `POST /jobs/atlas-book`.

What the book is (the user's call, 2026-12-02): a cover (title, subtitle, world, date, the first
map), a contents page, one page per map in the order the Atlas page nests them (the hero first,
then the other top-level maps by name, each followed by its detail maps by name - `order_maps`,
also what `GET /atlas/worlds/{id}/book-plan` returns), each map's legend, optional "map view"
pages (a data map the client drew - climate, biomes, magic... - laid over the render) right after
their map, and an index of every named place with its page and a grid reference like "C3".

- **Every map page has a reference grid**: about `GRID_LONG_CELLS` cells on the long side, rows
  chosen so cells come out as square as a whole number allows (`grid_dims`); columns are letters
  along the top and bottom, rows numbers down both sides. The render covers the whole canvas, so a
  place at canvas px (x, y) is at (x / width, y / height) of the grid (`grid_ref`).
- **Each page picks its own orientation and legend placement** (`choose_layout`): portrait or
  landscape, the legend in a side column or a bottom band, whichever prints the MAP biggest. A
  legend is never upscaled more than 2x.
- **Player books are built from player data only**: the player render, the player place index
  (THE player filter + the blackout, services/atlas_places.py) and `resolve_links(player=True)`.
  The router does that gathering; this module only draws what it is handed.
- Pages are drawn as RGB Pillow images at `DPI` and streamed through print_tiles' `_PdfWriter`
  (one JPEG per page - an 80-map book never sits in RAM), with PDF bookmarks for the contents,
  every map (nested by depth, views under their map) and the index.
- Fonts are the asset bank's OFL TTFs (`assets/editor/bank/fonts`, git-ignored - fetched by
  `fetch_asset_bank.py`); without them Pillow's default font is used, so the book still builds.
"""
from __future__ import annotations

import base64
import binascii
import datetime as _dt
import hashlib
import io
import math
import os
import re
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Optional

from app.core.config import settings
from app.services.print_tiles import MM_PER_IN, PAPERS, _PdfWriter, column_label

DPI = 200
MAX_MAPS = 80
MAX_VIEWS = 40
MAX_PNG_BYTES = 12 * 1024 * 1024
#: A legend / overlay over this many px is refused (Pillow's bomb guard is ~179 M).
MAX_PNG_PIXELS = 80_000_000
MAX_DEPTH = 32
GRID_LONG_CELLS = 8

PAPER_BG = (246, 240, 226)  # cover
PAGE_BG = (252, 249, 242)  # every other page
INK = (42, 36, 28)
FAINT = (120, 108, 92)
RULE = (92, 78, 60)

# Page geometry, mm.
MARGIN_MM = 12.0
HEAD_MM = 17.0
FOOT_MM = 9.0
GRID_BAND_MM = 5.0
GAP_MM = 4.0
SIDE_LEGEND_SHARE = 0.32
BOTTOM_LEGEND_SHARE = 0.30


class BookError(ValueError):
    pass


def px(mm: float) -> int:
    return int(round(mm / MM_PER_IN * DPI))


# ------------------------------------------------------------------------------ pure parts


def order_maps(nodes: Iterable[dict[str, Any]], hero_id: Any = None, max_depth: int = MAX_DEPTH) -> list[dict[str, Any]]:
    """Depth-first book order. `nodes`: {id, name, parent_id, ...}. Top-level = no parent, or a
    parent not among the nodes. The hero first, then the other top-level maps by name; each map
    followed by its children by name. Cycles are cut (a map is printed once) and nothing deeper
    than `max_depth` is printed - like the breadcrumb. Each result is the node plus `depth` and
    `chain` ([{id, name}] from the top map down to this one, itself last)."""
    nodes = list(nodes)
    by_id = {n["id"]: n for n in nodes}

    def key(n):
        return ((n.get("name") or "").casefold(), str(n["id"]))

    kids: dict[Any, list] = {}
    tops = []
    for n in nodes:
        pid = n.get("parent_id")
        if pid is None or pid not in by_id or pid == n["id"]:
            tops.append(n)
        else:
            kids.setdefault(pid, []).append(n)
    tops.sort(key=lambda n: (0 if hero_id is not None and str(n["id"]) == str(hero_id) else 1, *key(n)))
    out: list[dict[str, Any]] = []
    seen: set = set()

    def visit(n, chain):
        if n["id"] in seen or len(chain) >= max_depth:
            return
        seen.add(n["id"])
        chain = chain + [{"id": n["id"], "name": n.get("name") or ""}]
        out.append({**n, "depth": len(chain) - 1, "chain": chain})
        for c in sorted(kids.get(n["id"], []), key=key):
            visit(c, chain)

    for t in tops:
        visit(t, [])
    return out


def grid_dims(width: float, height: float, long_cells: int = GRID_LONG_CELLS) -> tuple[int, int]:
    """(cols, rows): `long_cells` along the long side, the short side as many as keeps the cells
    closest to square (at least 1)."""
    w, h = max(1.0, float(width)), max(1.0, float(height))
    if w >= h:
        return long_cells, max(1, int(round(long_cells * h / w)))
    return max(1, int(round(long_cells * w / h))), long_cells


def grid_ref(x: float, y: float, cols: int, rows: int) -> str:
    """The cell under (x, y) given as FRACTIONS of the grid (0..1 across, 0..1 down): "A1" is the
    top-left cell; the right / bottom edge belongs to the last cell."""
    c = min(cols - 1, max(0, int(math.floor(x * cols))))
    r = min(rows - 1, max(0, int(math.floor(y * rows))))
    return f"{column_label(c)}{r + 1}"


_THE = re.compile(r"^the\s+", re.IGNORECASE)


def index_sort_key(name: str) -> tuple[str, str]:
    """Alphabetical, case-insensitive, a leading "The " ignored ("The Vale" files under V)."""
    s = " ".join((name or "").split())
    return (_THE.sub("", s).casefold(), s.casefold())


def index_letter(name: str) -> str:
    k = index_sort_key(name)[0]
    ch = k[:1].upper()
    return ch if ch.isalpha() else "#"


def page_px(paper: str, orientation: str) -> tuple[int, int]:
    w, h = PAPERS[paper]
    pw, ph = px(w), px(h)
    return (pw, ph) if orientation == "portrait" else (ph, pw)


def choose_layout(img_w: float, img_h: float, legend: Optional[tuple[int, int]], paper: str) -> dict[str, Any]:
    """Where a map page puts the map and its legend. Tries portrait / landscape x legend at the
    side / at the bottom and keeps whichever prints the MAP biggest (ties: portrait, then side).
    Returns {orientation, page: (w, h), map: (x, y, w, h), legend: (x, y, w, h) | None} in page
    px at DPI; `map` is the image itself - the grid band is around it."""
    if paper not in PAPERS:
        raise BookError(f"Unknown paper {paper!r}")
    iw0, ih0 = max(1.0, float(img_w)), max(1.0, float(img_h))
    m, head, foot, g, gap = px(MARGIN_MM), px(HEAD_MM), px(FOOT_MM), px(GRID_BAND_MM), px(GAP_MM)
    has_legend = bool(legend and legend[0] > 0 and legend[1] > 0)
    best = None
    for orient in ("portrait", "landscape"):
        PW, PH = page_px(paper, orient)
        cx, cy, cw, ch = m, m + head, PW - 2 * m, PH - 2 * m - head - foot
        for place in (("side", "bottom") if has_legend else ("none",)):
            lw = lh = 0.0
            if place == "side":
                s = min(2.0, SIDE_LEGEND_SHARE * cw / legend[0], ch / legend[1])
                lw, lh = legend[0] * s, legend[1] * s
                mw, mh = cw - lw - gap - 2 * g, ch - 2 * g
            elif place == "bottom":
                s = min(2.0, BOTTOM_LEGEND_SHARE * ch / legend[1], cw / legend[0])
                lw, lh = legend[0] * s, legend[1] * s
                mw, mh = cw - 2 * g, ch - lh - gap - 2 * g
            else:
                mw, mh = cw - 2 * g, ch - 2 * g
            if mw <= 0 or mh <= 0:
                continue
            k = min(mw / iw0, mh / ih0)
            score = (round(k, 9), orient == "portrait", place == "side")
            if best is None or score > best[0]:
                best = (score, orient, (PW, PH), (cx, cy, cw, ch), place, k, lw, lh)
    if best is None:
        raise BookError("The page has no room for the map")
    _, orient, (PW, PH), (cx, cy, cw, ch), place, k, lw, lh = best
    iw, ih = max(1, int(iw0 * k)), max(1, int(ih0 * k))
    lw, lh = int(lw), int(lh)
    if place == "side":
        total = iw + 2 * g + gap + lw
        x0 = cx + (cw - total) // 2
        y0 = cy + (ch - ih - 2 * g) // 2
        map_rect = (x0 + g, y0 + g, iw, ih)
        leg = (x0 + iw + 2 * g + gap, y0 + g, lw, lh)
    elif place == "bottom":
        total = ih + 2 * g + gap + lh
        y0 = cy + (ch - total) // 2
        x0 = cx + (cw - iw - 2 * g) // 2
        map_rect = (x0 + g, y0 + g, iw, ih)
        leg = (cx + (cw - lw) // 2, y0 + ih + 2 * g + gap, lw, lh)
    else:
        map_rect = (cx + (cw - iw) // 2, cy + (ch - ih) // 2, iw, ih)
        leg = None
    return {"orientation": orient, "page": (PW, PH), "map": map_rect, "legend": leg, "placement": place}


def decode_png(b64: str, what: str) -> tuple[bytes, int, int]:
    """Base64 (no data: prefix) -> (PNG bytes, width, height); BookError when it is not a PNG,
    is over MAX_PNG_BYTES, or does not decode."""
    from PIL import Image

    try:
        raw = base64.b64decode((b64 or "").strip(), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise BookError(f"{what} is not valid base64") from exc
    if len(raw) > MAX_PNG_BYTES:
        raise BookError(f"{what} is over {MAX_PNG_BYTES // (1024 * 1024)} MB")
    if not raw.startswith(b"\x89PNG\r\n\x1a\n"):
        raise BookError(f"{what} is not a PNG")
    try:
        with Image.open(io.BytesIO(raw)) as im:
            w, h = im.size
            if w * h > MAX_PNG_PIXELS:
                raise BookError(f"{what} is too large ({w} x {h})")
            im.load()
    except BookError:
        raise
    except Exception as exc:  # noqa: BLE001 - any decoder failure is the caller's bad input
        raise BookError(f"{what} does not decode as a PNG") from exc
    return raw, w, h


# ------------------------------------------------------------------------------ inputs


@dataclass
class Place:
    name: str
    kind: str
    x: float
    y: float


@dataclass
class BookView:
    title: str
    overlay: bytes
    opacity: float = 0.7
    legend: Optional[bytes] = None
    legend_size: Optional[tuple[int, int]] = None


@dataclass
class BookMap:
    id: Any
    name: str
    depth: int
    chain: list[str]  # ancestor names, top first (not this map)
    render_path: str
    width: int  # canvas px
    height: int
    legend: Optional[bytes] = None
    legend_size: Optional[tuple[int, int]] = None
    places: list[Place] = field(default_factory=list)
    views: list[BookView] = field(default_factory=list)


# ------------------------------------------------------------------------------ drawing


_FONT_FILES = {
    "display": ("cinzel/cinzel-regular.ttf", "im-fell-english-sc/im-fell-english-sc-regular.ttf"),
    "body": ("alegreya/alegreya-regular.ttf", "eb-garamond/eb-garamond-regular.ttf", "cardo/cardo-regular.ttf"),
    "title": ("almendra-display/almendra-display-regular.ttf", "cinzel/cinzel-regular.ttf"),
}
_font_cache: dict[tuple[str, int], Any] = {}


def font_dirs() -> list[Path]:
    """Where the asset bank's fonts may be: under the configured assets dir, then the repo's."""
    out = [Path(settings.assets_dir) / "editor" / "bank" / "fonts"]
    repo = Path(__file__).resolve().parents[3]
    out.append(repo / "Database" / "Maintainance" / "assets" / "editor" / "bank" / "fonts")
    return out


def _font(role: str, size: int):
    from PIL import ImageFont

    size = max(6, int(size))
    hit = _font_cache.get((role, size))
    if hit is not None:
        return hit
    font = None
    for d in font_dirs():
        for rel in _FONT_FILES[role]:
            p = d / rel
            if p.is_file():
                try:
                    font = ImageFont.truetype(str(p), size)
                    break
                except OSError:
                    continue
        if font is not None:
            break
    if font is None:
        try:
            font = ImageFont.load_default(size=size)
        except TypeError:  # Pillow < 10.1
            font = ImageFont.load_default()
    _font_cache[(role, size)] = font
    return font


def _fit(d, text: str, font, max_w: float) -> str:
    if d.textlength(text, font=font) <= max_w:
        return text
    while text and d.textlength(text + "…", font=font) > max_w:
        text = text[:-1]
    return (text.rstrip() + "…") if text else ""


def _new_page(size: tuple[int, int], bg=PAGE_BG):
    from PIL import Image, ImageDraw

    page = Image.new("RGB", size, bg)
    return page, ImageDraw.Draw(page)


def _footer(d, size, number: int, title: str) -> None:
    PW, PH = size
    y = PH - px(MARGIN_MM) - px(FOOT_MM) // 2 + px(2)
    d.text((PW // 2, y), str(number), font=_font("body", px(3.6)), fill=INK, anchor="mm")
    d.text((px(MARGIN_MM), y), _fit(d, title, _font("display", px(2.6)), PW * 0.35), font=_font("display", px(2.6)), fill=FAINT, anchor="lm")


def _load_fitted(path: str, w: int, h: int):
    """The render at exactly w x h, RGB (alpha composited onto the page colour)."""
    import cv2
    import numpy as np

    img = cv2.imread(path, cv2.IMREAD_UNCHANGED)
    if img is None:
        raise BookError(f"The render {os.path.basename(path)} does not decode")
    if img.ndim == 2:
        img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    if img.dtype != np.uint8:
        img = (img / 257).astype(np.uint8)
    interp = cv2.INTER_AREA if w < img.shape[1] else cv2.INTER_CUBIC
    img = cv2.resize(img, (max(1, w), max(1, h)), interpolation=interp)
    if img.shape[2] == 4:
        a = img[..., 3:4].astype(np.float32) / 255.0
        bg = np.array(PAGE_BG[::-1], dtype=np.float32)
        img = (img[..., :3].astype(np.float32) * a + bg * (1 - a)).astype(np.uint8)
    return cv2.cvtColor(img, cv2.COLOR_BGR2RGB)


def _overlay(rgb, png: bytes, opacity: float):
    """Alpha-composite an RGBA overlay PNG, stretched to the whole map, at `opacity`."""
    import cv2
    import numpy as np

    ov = cv2.imdecode(np.frombuffer(png, dtype=np.uint8), cv2.IMREAD_UNCHANGED)
    if ov is None:
        return rgb
    if ov.ndim == 2:
        ov = cv2.cvtColor(ov, cv2.COLOR_GRAY2BGRA)
    elif ov.shape[2] == 3:
        ov = cv2.cvtColor(ov, cv2.COLOR_BGR2BGRA)
    if ov.dtype != np.uint8:
        ov = (ov / 257).astype(np.uint8)
    h, w = rgb.shape[:2]
    interp = cv2.INTER_AREA if w < ov.shape[1] else cv2.INTER_LINEAR
    ov = cv2.resize(ov, (w, h), interpolation=interp)
    a = ov[..., 3:4].astype(np.float32) / 255.0 * max(0.0, min(1.0, float(opacity)))
    col = cv2.cvtColor(ov[..., :3], cv2.COLOR_BGR2RGB).astype(np.float32)
    return (rgb.astype(np.float32) * (1 - a) + col * a).astype(np.uint8)


def _paste_legend(page, d, png: bytes, rect) -> None:
    from PIL import Image

    x, y, w, h = rect
    if w < 2 or h < 2:
        return
    with Image.open(io.BytesIO(png)) as im:
        leg = im.convert("RGBA").resize((int(w), int(h)), Image.LANCZOS)
    page.paste(leg, (int(x), int(y)), leg)
    d.rectangle([x - px(1), y - px(1), x + w + px(1), y + h + px(1)], outline=RULE, width=max(1, px(0.25)))


def _draw_grid(d, rect, cols: int, rows: int) -> None:
    """The reference frame: a band round the image with letters top/bottom, numbers left/right,
    ticks at every cell edge and faint lines across the map."""
    x, y, w, h = rect
    g = px(GRID_BAND_MM)
    thin, hair = max(1, px(0.3)), max(1, px(0.12))
    f = _font("display", px(2.8))
    d.rectangle([x - g, y - g, x + w + g, y + h + g], outline=RULE, width=thin)
    d.rectangle([x - 1, y - 1, x + w, y + h], outline=RULE, width=hair)
    for c in range(cols + 1):
        cx = x + w * c / cols
        if 0 < c < cols:
            d.line([cx, y, cx, y + h], fill=(70, 60, 48), width=hair)
        d.line([cx, y - g, cx, y], fill=RULE, width=hair)
        d.line([cx, y + h, cx, y + h + g], fill=RULE, width=hair)
        if c < cols:
            mid = x + w * (c + 0.5) / cols
            lab = column_label(c)
            d.text((mid, y - g / 2), lab, font=f, fill=INK, anchor="mm")
            d.text((mid, y + h + g / 2), lab, font=f, fill=INK, anchor="mm")
    for r in range(rows + 1):
        ry = y + h * r / rows
        if 0 < r < rows:
            d.line([x, ry, x + w, ry], fill=(70, 60, 48), width=hair)
        d.line([x - g, ry, x, ry], fill=RULE, width=hair)
        d.line([x + w, ry, x + w + g, ry], fill=RULE, width=hair)
        if r < rows:
            mid = y + h * (r + 0.5) / rows
            d.text((x - g / 2, mid), str(r + 1), font=f, fill=INK, anchor="mm")
            d.text((x + w + g / 2, mid), str(r + 1), font=f, fill=INK, anchor="mm")


def _map_page(m: BookMap, layout: dict, rgb, number: int, book_title: str, world_name: str,
              title: str, legend: Optional[bytes]):
    from PIL import Image

    page, d = _new_page(layout["page"])
    PW, _ = layout["page"]
    mg = px(MARGIN_MM)
    eyebrow = "  ·  ".join([world_name, *m.chain]) if world_name else "  ·  ".join(m.chain)
    d.text((mg, mg), _fit(d, eyebrow.upper(), _font("display", px(2.8)), PW - 2 * mg), font=_font("display", px(2.8)), fill=FAINT, anchor="la")
    d.text((mg, mg + px(5)), _fit(d, title, _font("display", px(7)), PW - 2 * mg), font=_font("display", px(7)), fill=INK, anchor="la")
    d.line([mg, mg + px(HEAD_MM) - px(3), PW - mg, mg + px(HEAD_MM) - px(3)], fill=RULE, width=max(1, px(0.25)))
    x, y, w, h = layout["map"]
    page.paste(Image.fromarray(rgb), (int(x), int(y)))
    cols, rows = grid_dims(m.width, m.height)
    _draw_grid(d, layout["map"], cols, rows)
    if legend is not None and layout["legend"] is not None:
        _paste_legend(page, d, legend, layout["legend"])
    _footer(d, layout["page"], number, book_title)
    return page


def _cover(size, title: str, subtitle: str, world_name: str, date_text: str, first: Optional[BookMap]):
    from PIL import Image

    page, d = _new_page(size, PAPER_BG)
    PW, PH = size
    m = px(MARGIN_MM)
    d.rectangle([m, m, PW - m, PH - m], outline=RULE, width=max(2, px(0.6)))
    d.rectangle([m + px(2), m + px(2), PW - m - px(2), PH - m - px(2)], outline=RULE, width=max(1, px(0.25)))
    inner = PW - 2 * m - px(16)
    y = m + px(26)
    tf = _font("title", px(15))
    d.text((PW // 2, y), _fit(d, title, tf, inner), font=tf, fill=INK, anchor="mm")
    y += px(13)
    if subtitle:
        sf = _font("body", px(6))
        d.text((PW // 2, y), _fit(d, subtitle, sf, inner), font=sf, fill=INK, anchor="mm")
        y += px(9)
    d.line([PW // 2 - px(30), y, PW // 2 + px(30), y], fill=RULE, width=max(1, px(0.3)))
    y += px(7)
    if world_name:
        wf = _font("display", px(4.2))
        d.text((PW // 2, y), _fit(d, world_name.upper(), wf, inner), font=wf, fill=FAINT, anchor="mm")
        y += px(7)
    bottom = PH - m - px(20)
    if first is not None:
        box_x0, box_y0 = m + px(12), y + px(6)
        box_w, box_h = PW - 2 * (m + px(12)), bottom - box_y0
        if box_w > 10 and box_h > 10:
            k = min(box_w / max(1, first.width), box_h / max(1, first.height))
            iw, ih = max(1, int(first.width * k)), max(1, int(first.height * k))
            ox, oy = box_x0 + (box_w - iw) // 2, box_y0 + (box_h - ih) // 2
            page.paste(Image.fromarray(_load_fitted(first.render_path, iw, ih)), (ox, oy))
            d.rectangle([ox - px(1.5), oy - px(1.5), ox + iw + px(1.5), oy + ih + px(1.5)], outline=RULE, width=max(2, px(0.5)))
            d.rectangle([ox - px(3), oy - px(3), ox + iw + px(3), oy + ih + px(3)], outline=RULE, width=max(1, px(0.2)))
    df = _font("body", px(4))
    d.text((PW // 2, PH - m - px(11)), date_text, font=df, fill=FAINT, anchor="mm")
    return page


def _contents_layout(size) -> tuple[int, int, int]:
    """(first line y on the first page, first line y on later pages, line height)."""
    m = px(MARGIN_MM)
    return m + px(24), m + px(6), px(7)


def contents_per_page(size) -> tuple[int, int]:
    _, PH = size
    first, later, lh = _contents_layout(size)
    bottom = PH - px(MARGIN_MM) - px(FOOT_MM)
    return max(1, (bottom - first) // lh), max(1, (bottom - later) // lh)


def paginate(n: int, first: int, later: int) -> list[tuple[int, int]]:
    """Split n items into pages holding `first` then `later` each: [(start, end)]."""
    out, i, cap = [], 0, first
    while i < n or not out:
        out.append((i, min(n, i + cap)))
        i += cap
        cap = later
    return out


def _contents_pages(size, entries: list[tuple[str, int, int]], first_number: int, book_title: str):
    """entries: (text, page number, level). Yields pages."""
    PW, _ = size
    m = px(MARGIN_MM)
    y_first, y_later, lh = _contents_layout(size)
    per_first, per_later = contents_per_page(size)
    for pi, (a, b) in enumerate(paginate(len(entries), per_first, per_later)):
        page, d = _new_page(size)
        y = y_later
        if pi == 0:
            hf = _font("display", px(9))
            d.text((PW // 2, m + px(8)), "Contents", font=hf, fill=INK, anchor="mm")
            d.line([PW // 2 - px(25), m + px(15), PW // 2 + px(25), m + px(15)], fill=RULE, width=max(1, px(0.3)))
            y = y_first
        for text, number, level in entries[a:b]:
            f = _font("body", px(4.6) if level == 0 else px(4.0))
            x0 = m + px(4) + level * px(7)
            num = str(number)
            nw = d.textlength(num, font=f)
            right = PW - m - px(4)
            label = _fit(d, text, f, right - x0 - nw - px(12))
            d.text((x0, y), label, font=f, fill=INK if level == 0 else (70, 60, 48), anchor="ls")
            lw = d.textlength(label, font=f)
            _leaders(d, x0 + lw + px(2), right - nw - px(2), y, f)
            d.text((right, y), num, font=f, fill=INK, anchor="rs")
            y += lh
        _footer(d, size, first_number + pi, book_title)
        yield page


def _leaders(d, x0: float, x1: float, y: float, f) -> None:
    step = max(4, int(d.textlength(". ", font=f)))
    x = x0 + (step - (x0 % step))
    while x + step <= x1:
        d.text((x, y), ".", font=f, fill=FAINT, anchor="ls")
        x += step


@dataclass
class IndexEntry:
    name: str
    kind: str
    map_name: str
    page: int
    ref: str


def index_entries(maps: list[BookMap], pages: dict[Any, int]) -> list[IndexEntry]:
    """Every named place of every map, with the map's page and the cell it sits in; places off
    the canvas are left out; identical (name, map, ref) lines once; sorted by `index_sort_key`."""
    out: list[IndexEntry] = []
    seen: set = set()
    for m in maps:
        cols, rows = grid_dims(m.width, m.height)
        for p in m.places:
            name = " ".join((p.name or "").split())
            if not name or not (0 <= p.x <= m.width and 0 <= p.y <= m.height):
                continue
            ref = grid_ref(p.x / max(1, m.width), p.y / max(1, m.height), cols, rows)
            k = (name.casefold(), m.id, ref)
            if k in seen:
                continue
            seen.add(k)
            out.append(IndexEntry(name, p.kind, m.name, pages[m.id], ref))
    out.sort(key=lambda e: (*index_sort_key(e.name), e.page, e.ref, e.kind))
    return out


def _index_geometry(size, columns: int):
    PW, PH = size
    m = px(MARGIN_MM)
    gutter = px(8)
    col_w = (PW - 2 * m - gutter * (columns - 1)) / columns
    lh = px(4.4)
    top_first, top_later = m + px(22), m + px(4)
    bottom = PH - m - px(FOOT_MM)
    return col_w, gutter, lh, top_first, top_later, bottom


def paginate_index(entries: list[IndexEntry], size, columns: int) -> list[list[list[tuple[str, Any]]]]:
    """pages -> columns -> tokens: ('letter', 'V') / ('entry', IndexEntry). A letter heading takes
    two lines and never ends a column (it moves with its first entry)."""
    _, _, lh, top_first, top_later, bottom = _index_geometry(size, columns)
    tokens: list[tuple[str, Any]] = []
    last = None
    for e in entries:
        L = index_letter(e.name)
        if L != last:
            tokens.append(("letter", L))
            last = L
        tokens.append(("entry", e))
    pages: list[list[list[tuple[str, Any]]]] = []
    i = 0
    while i < len(tokens) or not pages:
        cap = (bottom - (top_first if not pages else top_later)) // lh
        page = []
        for _ in range(columns):
            col, used = [], 0
            while i < len(tokens):
                kind = tokens[i][0]
                need = 2 if kind == "letter" else 1
                if kind == "letter" and used + need + 1 > cap and col:
                    break
                if used + need > cap:
                    break
                col.append(tokens[i])
                used += need
                i += 1
            page.append(col)
        pages.append(page)
        if i < len(tokens) and not any(page):
            raise BookError("The index page has no room")  # pragma: no cover - geometry guard
    return pages


def _index_pages(size, layout_pages, columns: int, first_number: int, book_title: str):
    PW, _ = size
    m = px(MARGIN_MM)
    col_w, gutter, lh, top_first, top_later, _ = _index_geometry(size, columns)
    nf, rf, hf = _font("body", px(3.2)), _font("body", px(2.7)), _font("display", px(4.4))
    for pi, cols in enumerate(layout_pages):
        page, d = _new_page(size)
        top = top_later
        if pi == 0:
            tf = _font("display", px(9))
            d.text((PW // 2, m + px(8)), "Index", font=tf, fill=INK, anchor="mm")
            d.line([PW // 2 - px(25), m + px(15), PW // 2 + px(25), m + px(15)], fill=RULE, width=max(1, px(0.3)))
            top = top_first
        for ci, col in enumerate(cols):
            x0 = m + ci * (col_w + gutter)
            x1 = x0 + col_w
            y = top + lh
            for kind, val in col:
                if kind == "letter":
                    y += lh * 0.6
                    d.text((x0, y), val, font=hf, fill=INK, anchor="ls")
                    d.line([x0 + px(7), y - px(1.4), x1, y - px(1.4)], fill=RULE, width=max(1, px(0.15)))
                    y += lh * 1.4
                    continue
                e: IndexEntry = val
                tail = f"{e.kind} · {e.map_name} · p.{e.page} {e.ref}"
                if d.textlength(tail, font=rf) > col_w * 0.62:
                    head = f" · p.{e.page} {e.ref}"
                    room = col_w * 0.62 - d.textlength(f"{e.kind} · " + head, font=rf)
                    tail = f"{e.kind} · {_fit(d, e.map_name, rf, max(px(6), room))}{head}"
                tw = d.textlength(tail, font=rf)
                name = _fit(d, e.name, nf, col_w - tw - px(4))
                d.text((x0, y), name, font=nf, fill=INK, anchor="ls")
                _leaders(d, x0 + d.textlength(name, font=nf) + px(1), x1 - tw - px(1), y, rf)
                d.text((x1, y), tail, font=rf, fill=FAINT, anchor="rs")
                y += lh
        _footer(d, size, first_number + pi, book_title)
        yield page


def build_book(
    dest: str,
    *,
    title: str,
    subtitle: str,
    world_name: str,
    paper: str,
    maps: list[BookMap],
    index: bool = True,
    date_text: Optional[str] = None,
) -> dict[str, Any]:
    """Draw the whole book into `dest` (PDF). Returns {pages, index_entries}. Blocking."""
    if paper not in PAPERS:
        raise BookError(f"Unknown paper {paper!r}")
    if not maps:
        raise BookError("A book needs at least one map")
    date_text = date_text or _dt.date.today().strftime("%d %B %Y").lstrip("0")
    portrait = page_px(paper, "portrait")

    # Page numbers first: the contents and the index both point forward.
    n_entries = sum(1 + len(m.views) for m in maps) + (1 if index else 0)
    per_first, per_later = contents_per_page(portrait)
    n_contents = len(paginate(n_entries, per_first, per_later))
    number = 2 + n_contents  # 1 = cover
    pages: dict[Any, int] = {}
    view_pages: list[list[int]] = []
    for m in maps:
        pages[m.id] = number
        number += 1
        view_pages.append(list(range(number, number + len(m.views))))
        number += len(m.views)
    index_first = number
    entries = index_entries(maps, pages) if index else []
    columns = 3 if paper == "a3" else 2
    index_layout = paginate_index(entries, portrait, columns) if index else []

    contents: list[tuple[str, int, int]] = []
    for m, vps in zip(maps, view_pages):
        contents.append((m.name, pages[m.id], min(m.depth, 6)))
        for v, vp in zip(m.views, vps):
            contents.append((f"{v.title} (map view)", vp, min(m.depth, 6) + 1))
    if index:
        contents.append(("Index", index_first, 0))

    count = 0
    with open(dest, "wb") as fh:
        pdf = _PdfWriter(fh)

        def emit(page) -> None:
            nonlocal count
            buf = io.BytesIO()
            page.save(buf, "JPEG", quality=88, dpi=(DPI, DPI))
            pw_pt, ph_pt = page.width / DPI * 72, page.height / DPI * 72
            pdf.add_page(buf.getvalue(), page.width, page.height, pw_pt, ph_pt)
            count += 1

        emit(_cover(portrait, title, subtitle, world_name, date_text, maps[0]))
        pdf.add_outline("Contents", count, 0)
        for page in _contents_pages(portrait, contents, 2, title):
            emit(page)
        for m in maps:
            layout = choose_layout(m.width, m.height, m.legend_size, paper)
            _, _, iw, ih = layout["map"]
            rgb = _load_fitted(m.render_path, iw, ih)
            pdf.add_outline(m.name, count, m.depth)
            emit(_map_page(m, layout, rgb, pages[m.id], title, world_name, m.name, m.legend))
            for v in m.views:
                vl = choose_layout(m.width, m.height, v.legend_size, paper)
                _, _, vw, vh = vl["map"]
                base = rgb if (vw, vh) == (iw, ih) else _load_fitted(m.render_path, vw, vh)
                pdf.add_outline(v.title, count, m.depth + 1)
                emit(_map_page(m, vl, _overlay(base, v.overlay, v.opacity), count + 1, title, world_name, f"{m.name} - {v.title}", v.legend))
            del rgb
        if index:
            pdf.add_outline("Index", count, 0)
            for page in _index_pages(portrait, index_layout, columns, index_first, title):
                emit(page)
        pdf.close()
    return {"pages": count, "index_entries": len(entries)}


# ------------------------------------------------------------------------------ filing


def _safe_filename(title: str) -> str:
    s = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", title).strip().strip(".") or "Atlas"
    return f"{s[:120]}.pdf"


async def file_book(db, *, world_id: uuid.UUID, title: str, subtitle: str, world_name: str, paper: str,
                    player: bool, index: bool, maps: list[BookMap]) -> dict[str, Any]:
    """Build the book in a thread and file it as an asset, exactly like print tiles."""
    from sqlalchemy import select
    from starlette.concurrency import run_in_threadpool

    from app.models import Asset

    root = os.path.abspath(settings.assets_dir)
    folder = os.path.join(root, "uploads", "map_book")
    os.makedirs(folder, exist_ok=True)
    tmp = os.path.join(folder, f"{uuid.uuid4().hex}.pdf.tmp")
    try:
        res = await run_in_threadpool(
            lambda: build_book(tmp, title=title, subtitle=subtitle, world_name=world_name, paper=paper, maps=maps, index=index)
        )
        with open(tmp, "rb") as fh:
            sha = hashlib.sha256(fh.read()).hexdigest()
        rel = f"uploads/map_book/{sha}.pdf"
        full = os.path.join(folder, f"{sha}.pdf")
        os.replace(tmp, full)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    row = (await db.execute(select(Asset).where(Asset.sha256 == sha))).scalar_one_or_none()
    if row is None:
        row = Asset(filename=_safe_filename(title), storage_path=rel, asset_type="other",
                    mime_type="application/pdf", file_size=os.path.getsize(full), sha256=sha, source="atlas_book",
                    raw_data={"world_id": str(world_id), "pages": res["pages"], "player": bool(player),
                              "maps": [str(m.id) for m in maps]})
        db.add(row)
        await db.commit()
        await db.refresh(row)
    return {"asset_id": row.id, "url": f"/assets/{row.id}/file", "pages": res["pages"], "maps": len(maps),
            "index_entries": res["index_entries"]}
