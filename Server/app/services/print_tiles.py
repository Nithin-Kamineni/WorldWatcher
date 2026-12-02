"""Print tiles (Phase 9, ED9): an exported map image -> ONE multi-page PDF to print at home.

The user's calls (2026-11-29): A4 / A3 / Letter at 300 dpi; a battlemap prints at 1 inch per
5 ft square (`mode='scale'`, `px_per_inch` = the export's px per square), an atlas fits N x M
pages (`mode='fit'`); the orientation that needs fewer pages is picked automatically (for a fit,
the one that prints bigger); neighbouring pages overlap by 10 mm (0-20) so they can be trimmed
and taped; crop marks, a page label like "B3" (column letter, row number) and an overview sheet
first.

`plan()` is the tiling maths, pure and mirrored by the client's
`Client/src/editor/core/print/printTiles.ts` (the dialog's page count) - KEEP THE TWO IN STEP;
`tests/test_print_tiles.py` and `printTiles.test.ts` pin the same cases.

The PDF is written here directly (one JPEG XObject per page, streamed page by page), not by
Pillow's PDF plugin: that wants every page in RAM at once, ~26 MB each at A4 300 dpi, and a big
battlemap is 40+ pages.
"""
from __future__ import annotations

import hashlib
import io
import math
import os
import uuid
from typing import Any, Iterable, Optional

from app.core.config import settings

DPI = 300
MM_PER_IN = 25.4
#: Paper sizes in mm, portrait (w, h).
PAPERS: dict[str, tuple[float, float]] = {"a4": (210.0, 297.0), "a3": (297.0, 420.0), "letter": (215.9, 279.4)}
PAPER_LABELS = {"a4": "A4", "a3": "A3", "letter": "Letter"}
#: A plan over this many pages is refused (a typo in px_per_inch would otherwise ask for 10,000).
MAX_PAGES = 200


class PrintError(ValueError):
    pass


def column_label(i: int) -> str:
    """0 -> A, 25 -> Z, 26 -> AA (spreadsheet columns)."""
    out = ""
    i += 1
    while i > 0:
        i, r = divmod(i - 1, 26)
        out = chr(65 + r) + out
    return out


def page_label(col: int, row: int) -> str:
    return f"{column_label(col)}{row + 1}"


def _count(size_px: float, tile_px: float, overlap_px: float) -> int:
    """Pages along one axis: the first covers `tile_px`, each next one `tile_px - overlap_px` more."""
    if size_px <= tile_px + 1e-6:
        return 1
    step = tile_px - overlap_px
    if step <= 0:
        raise PrintError("The overlap is as big as the printable area")
    return 1 + math.ceil((size_px - tile_px) / step - 1e-9)


def plan(
    width: int,
    height: int,
    paper: str = "a4",
    overlap_mm: float = 10.0,
    margin_mm: float = 6.0,
    mode: str = "fit",
    px_per_inch: Optional[float] = None,
    pages_x: int = 2,
    pages_y: int = 2,
    orientation: str = "auto",
) -> dict[str, Any]:
    """The tiling of a `width` x `height` image. Every length in the result is image px or mm.

    Returns {paper, orientation, page_mm, printable_mm, px_per_mm, cols, rows, pages, tiles:
    [{col, row, label, x, y, w, h}]} where (x, y, w, h) is the image rect printed on that page,
    placed at the printable area's top-left at `px_per_mm`."""
    if paper not in PAPERS:
        raise PrintError(f"Unknown paper {paper!r}")
    if width < 1 or height < 1:
        raise PrintError("Empty image")
    overlap_mm = min(20.0, max(0.0, overlap_mm))
    pw, ph = PAPERS[paper]
    options = []
    for orient in ("portrait", "landscape"):
        if orientation != "auto" and orient != orientation:
            continue
        page_w, page_h = (pw, ph) if orient == "portrait" else (ph, pw)
        area_w, area_h = page_w - 2 * margin_mm, page_h - 2 * margin_mm
        if area_w <= overlap_mm or area_h <= overlap_mm:
            raise PrintError("The margins leave no printable area")
        if mode == "scale":
            if not px_per_inch or px_per_inch <= 0:
                raise PrintError("A fixed-scale print needs px_per_inch")
            ppm = px_per_inch / MM_PER_IN
        else:
            nx, ny = max(1, int(pages_x)), max(1, int(pages_y))
            avail_w = nx * area_w - (nx - 1) * overlap_mm
            avail_h = ny * area_h - (ny - 1) * overlap_mm
            ppm = max(width / avail_w, height / avail_h)  # px per mm that fits both ways
        cols = _count(width, area_w * ppm, overlap_mm * ppm)
        rows = _count(height, area_h * ppm, overlap_mm * ppm)
        options.append((orient, page_w, page_h, area_w, area_h, ppm, cols, rows))
    # A fixed scale: fewer pages first. A fit (the user chose the page budget): the bigger print,
    # i.e. fewer px per mm, then fewer pages. Ties: portrait.
    if mode == "fit":
        options.sort(key=lambda o: (round(o[5], 9), o[6] * o[7], 0 if o[0] == "portrait" else 1))
    else:
        options.sort(key=lambda o: (o[6] * o[7], 0 if o[0] == "portrait" else 1))
    orient, page_w, page_h, area_w, area_h, ppm, cols, rows = options[0]
    if cols * rows > MAX_PAGES:
        raise PrintError(f"That would be {cols * rows} pages (the limit is {MAX_PAGES}) - use a smaller scale or bigger paper")
    tw, th, ov = area_w * ppm, area_h * ppm, overlap_mm * ppm
    tiles = []
    for r in range(rows):
        for c in range(cols):
            x = c * (tw - ov)
            y = r * (th - ov)
            tiles.append({
                "col": c, "row": r, "label": page_label(c, r),
                "x": round(x, 3), "y": round(y, 3),
                "w": round(min(tw, width - x), 3), "h": round(min(th, height - y), 3),
            })
    return {
        "paper": paper, "orientation": orient,
        "page_mm": [page_w, page_h], "printable_mm": [round(area_w, 3), round(area_h, 3)],
        "margin_mm": margin_mm, "overlap_mm": overlap_mm,
        "px_per_mm": ppm, "cols": cols, "rows": rows, "pages": cols * rows, "tiles": tiles,
        "print_mm": [round(width / ppm, 1), round(height / ppm, 1)],
    }


# ------------------------------------------------------------------------------ PDF


class _PdfWriter:
    """Just enough PDF 1.4 for full-page JPEG images: one DCTDecode XObject + one content
    stream per page. Pages are added one at a time and written straight to the file."""

    def __init__(self, fh):
        self.fh = fh
        self.offsets: dict[int, int] = {}
        self.pages: list[int] = []
        self.outlines: list[tuple[str, int, int]] = []
        self.next_id = 3  # 1 = catalog, 2 = pages
        fh.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")

    def _obj(self, oid: int, body: bytes, stream: Optional[bytes] = None) -> None:
        self.offsets[oid] = self.fh.tell()
        self.fh.write(f"{oid} 0 obj\n".encode())
        self.fh.write(body)
        if stream is not None:
            self.fh.write(b"\nstream\n")
            self.fh.write(stream)
            self.fh.write(b"\nendstream")
        self.fh.write(b"\nendobj\n")

    def add_page(self, jpeg: bytes, px_w: int, px_h: int, page_w_pt: float, page_h_pt: float) -> None:
        img, content, page = self.next_id, self.next_id + 1, self.next_id + 2
        self.next_id += 3
        self._obj(img, (f"<< /Type /XObject /Subtype /Image /Width {px_w} /Height {px_h} /ColorSpace /DeviceRGB "
                        f"/BitsPerComponent 8 /Filter /DCTDecode /Length {len(jpeg)} >>").encode(), jpeg)
        draw = f"q {page_w_pt:.3f} 0 0 {page_h_pt:.3f} 0 0 cm /Im0 Do Q".encode()
        self._obj(content, f"<< /Length {len(draw)} >>".encode(), draw)
        self._obj(page, (f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {page_w_pt:.3f} {page_h_pt:.3f}] "
                         f"/Resources << /XObject << /Im0 {img} 0 R >> >> /Contents {content} 0 R >>").encode())
        self.pages.append(page)

    def add_outline(self, title: str, page_index: int, level: int = 0) -> None:
        """A bookmark (F21 atlas book) to the page at `page_index` (0-based, added or still to
        come). `level` nests it under the nearest earlier bookmark of a lower level."""
        self.outlines.append((title, int(page_index), max(0, int(level))))

    @staticmethod
    def _text(s: str) -> str:
        return "<FEFF" + s.encode("utf-16-be").hex().upper() + ">"

    def _write_outlines(self) -> Optional[int]:
        items = self.outlines
        if not items or not self.pages:
            return None
        root = self.next_id
        ids = list(range(root + 1, root + 1 + len(items)))
        self.next_id = root + 1 + len(items)
        parent: list[int] = []
        children: dict[int, list[int]] = {-1: []}
        stack: list[tuple[int, int]] = []
        for i, (_, _, lvl) in enumerate(items):
            lvl = min(lvl, stack[-1][0] + 1) if stack else 0
            while stack and stack[-1][0] >= lvl:
                stack.pop()
            par = stack[-1][1] if stack else -1
            parent.append(par)
            children.setdefault(par, []).append(i)
            children[i] = []
            stack.append((lvl, i))

        def oid(i: int) -> int:
            return root if i == -1 else ids[i]

        def descendants(i: int) -> int:
            return sum(1 + descendants(c) for c in children[i])

        for i, (title, page, _) in enumerate(items):
            sibs = children[parent[i]]
            k = sibs.index(i)
            page_obj = self.pages[max(0, min(len(self.pages) - 1, page))]
            body = f"<< /Title {self._text(title)} /Parent {oid(parent[i])} 0 R /Dest [{page_obj} 0 R /Fit]"
            if k > 0:
                body += f" /Prev {oid(sibs[k - 1])} 0 R"
            if k < len(sibs) - 1:
                body += f" /Next {oid(sibs[k + 1])} 0 R"
            if children[i]:
                body += f" /First {oid(children[i][0])} 0 R /Last {oid(children[i][-1])} 0 R /Count {descendants(i)}"
            self._obj(ids[i], (body + " >>").encode())
        top = children[-1]
        self._obj(root, f"<< /Type /Outlines /First {oid(top[0])} 0 R /Last {oid(top[-1])} 0 R /Count {descendants(-1)} >>".encode())
        return root

    def close(self) -> None:
        kids = " ".join(f"{p} 0 R" for p in self.pages)
        self._obj(2, f"<< /Type /Pages /Kids [{kids}] /Count {len(self.pages)} >>".encode())
        outlines = self._write_outlines()
        if outlines is None:
            self._obj(1, b"<< /Type /Catalog /Pages 2 0 R >>")
        else:
            self._obj(1, f"<< /Type /Catalog /Pages 2 0 R /Outlines {outlines} 0 R /PageMode /UseOutlines >>".encode())
        xref = self.fh.tell()
        n = self.next_id
        self.fh.write(f"xref\n0 {n}\n0000000000 65535 f \n".encode())
        for oid in range(1, n):
            self.fh.write(f"{self.offsets.get(oid, 0):010d} 00000 {'n' if oid in self.offsets else 'f'} \n".encode())
        self.fh.write(f"trailer\n<< /Size {n} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())


def _font(size: int):
    from PIL import ImageFont

    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # Pillow < 10.1
        return ImageFont.load_default()


def _mm(v: float) -> int:
    return int(round(v / MM_PER_IN * DPI))


def _crop_resized(src, x: float, y: float, w: float, h: float, out_w: int, out_h: int):
    """Image rect (float px) -> out_w x out_h RGB PIL image."""
    import cv2
    from PIL import Image

    H, W = src.shape[:2]
    x0, y0 = max(0, int(math.floor(x))), max(0, int(math.floor(y)))
    x1, y1 = min(W, int(math.ceil(x + w))), min(H, int(math.ceil(y + h)))
    crop = src[y0:y1, x0:x1]
    interp = cv2.INTER_AREA if out_w < crop.shape[1] else cv2.INTER_CUBIC
    crop = cv2.resize(crop, (max(1, out_w), max(1, out_h)), interpolation=interp)
    return Image.fromarray(cv2.cvtColor(crop, cv2.COLOR_BGR2RGB))


def _render_pages(src, p: dict[str, Any], *, crop_marks: bool, labels: bool, overview: bool, title: str) -> Iterable[Any]:
    """Yield each page as an RGB PIL image at 300 dpi (overview first)."""
    from PIL import Image, ImageDraw

    page_w, page_h = p["page_mm"]
    PW, PH = _mm(page_w), _mm(page_h)
    margin = _mm(p["margin_mm"])
    ppm = p["px_per_mm"]
    H, W = src.shape[:2]
    small, big = _font(_mm(3.2)), _font(_mm(5))
    ink, faint = (40, 34, 28), (150, 140, 128)
    scale_note = f"{PAPER_LABELS[p['paper']]} {p['orientation']} · {p['cols']} x {p['rows']} pages · print {p['print_mm'][0] / 10:.1f} x {p['print_mm'][1] / 10:.1f} cm"

    if overview:
        page = Image.new("RGB", (PW, PH), "white")
        d = ImageDraw.Draw(page)
        head = _mm(16)
        d.text((margin, margin), title or "Map", font=big, fill=ink)
        d.text((margin, margin + _mm(7)), scale_note + f" · {p['overlap_mm']:g} mm overlap", font=small, fill=faint)
        box_w, box_h = PW - 2 * margin, PH - 2 * margin - head
        k = min(box_w / W, box_h / H)
        ow, oh = max(1, int(W * k)), max(1, int(H * k))
        ox, oy = margin + (box_w - ow) // 2, margin + head + (box_h - oh) // 2
        page.paste(_crop_resized(src, 0, 0, W, H, ow, oh), (ox, oy))
        for t in p["tiles"]:
            rx0, ry0 = ox + t["x"] * k, oy + t["y"] * k
            rx1, ry1 = rx0 + t["w"] * k, ry0 + t["h"] * k
            d.rectangle([rx0, ry0, rx1, ry1], outline=(200, 40, 30), width=max(2, _mm(0.35)))
            d.text(((rx0 + rx1) / 2, (ry0 + ry1) / 2), t["label"], font=big, fill=(200, 40, 30), anchor="mm",
                   stroke_width=max(2, _mm(0.5)), stroke_fill="white")
        yield page

    mark = _mm(4)
    ov = p["overlap_mm"]
    for t in p["tiles"]:
        page = Image.new("RGB", (PW, PH), "white")
        d = ImageDraw.Draw(page)
        out_w, out_h = max(1, int(round(t["w"] / ppm / MM_PER_IN * DPI))), max(1, int(round(t["h"] / ppm / MM_PER_IN * DPI)))
        page.paste(_crop_resized(src, t["x"], t["y"], t["w"], t["h"], out_w, out_h), (margin, margin))
        x0, y0, x1, y1 = margin, margin, margin + out_w, margin + out_h
        if crop_marks:
            # Corner marks in the margin, plus ticks where the overlap with the next page starts:
            # trim one page along its tick line and tape it over its neighbour's edge.
            w = max(1, _mm(0.2))
            for cx in (x0, x1):
                d.line([cx, y0 - mark, cx, y0 - _mm(1)], fill=ink, width=w)
                d.line([cx, y1 + _mm(1), cx, y1 + mark], fill=ink, width=w)
            for cy in (y0, y1):
                d.line([x0 - mark, cy, x0 - _mm(1), cy], fill=ink, width=w)
                d.line([x1 + _mm(1), cy, x1 + mark, cy], fill=ink, width=w)
            if ov > 0 and t["col"] < p["cols"] - 1:
                tx = x0 + out_w - _mm(ov)
                d.line([tx, y0 - mark, tx, y0 - _mm(1)], fill=faint, width=w)
                d.line([tx, y1 + _mm(1), tx, y1 + mark], fill=faint, width=w)
            if ov > 0 and t["row"] < p["rows"] - 1:
                ty = y0 + out_h - _mm(ov)
                d.line([x0 - mark, ty, x0 - _mm(1), ty], fill=faint, width=w)
                d.line([x1 + _mm(1), ty, x1 + mark, ty], fill=faint, width=w)
        if labels:
            # The label sits in the bottom margin (never over the art), so it is trimmed away.
            d.text((x0, min(PH - _mm(1), y1 + _mm(1.2))), f"{t['label']}   {title}".rstrip(), font=small, fill=ink)
            d.text((PW - margin, min(PH - _mm(1), y1 + _mm(1.2))), f"{t['label']} · {scale_note}", font=small, fill=faint, anchor="ra")
        yield page


def build_pdf(src, p: dict[str, Any], dest: str, *, crop_marks: bool = True, labels: bool = True, overview: bool = True, title: str = "") -> int:
    """Write the PDF to `dest`; returns its page count. `src` is a BGR uint8 image."""
    page_w, page_h = p["page_mm"]
    pt_w, pt_h = page_w / MM_PER_IN * 72, page_h / MM_PER_IN * 72
    count = 0
    with open(dest, "wb") as fh:
        pdf = _PdfWriter(fh)
        for page in _render_pages(src, p, crop_marks=crop_marks, labels=labels, overview=overview, title=title):
            buf = io.BytesIO()
            page.save(buf, "JPEG", quality=90, dpi=(DPI, DPI))
            pdf.add_page(buf.getvalue(), page.width, page.height, pt_w, pt_h)
            count += 1
        pdf.close()
    return count


def _read_image(path: str):
    import cv2

    img = cv2.imread(path, cv2.IMREAD_UNCHANGED)
    if img is None:
        raise PrintError("The exported image does not decode")
    if img.ndim == 2:
        img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    elif img.shape[2] == 4:
        # Composite transparency onto white paper.
        alpha = img[..., 3:4].astype("float32") / 255.0
        img = (img[..., :3].astype("float32") * alpha + 255.0 * (1 - alpha)).astype("uint8")
    return img


def _make_pdf(full_src: str, payload, tmp_dest: str) -> tuple[dict[str, Any], int]:
    src = _read_image(full_src)
    H, W = src.shape[:2]
    p = plan(W, H, payload.paper, payload.overlap_mm, payload.margin_mm, payload.mode, payload.px_per_inch,
             payload.pages_x, payload.pages_y, payload.orientation)
    pages = build_pdf(src, p, tmp_dest, crop_marks=payload.crop_marks, labels=payload.labels,
                      overview=payload.overview, title=(payload.title or "").strip())
    return p, pages


async def create_print(db, asset, payload) -> dict[str, Any]:
    """Build the PDF from `asset` (an exported image), file it as an asset, return its id."""
    from sqlalchemy import select
    from starlette.concurrency import run_in_threadpool

    from app.models import Asset

    root = os.path.abspath(settings.assets_dir)
    src = os.path.normpath(os.path.join(root, asset.storage_path or ""))
    if not src.startswith(root) or not os.path.isfile(src):
        raise PrintError("The exported image is missing on disk")
    if not (asset.mime_type or "").startswith("image/"):
        raise PrintError("Print tiles need an exported image")
    folder = os.path.join(root, "uploads", "map_print")
    os.makedirs(folder, exist_ok=True)
    tmp = os.path.join(folder, f"{uuid.uuid4().hex}.pdf.tmp")
    try:
        p, pages = await run_in_threadpool(_make_pdf, src, payload, tmp)
        with open(tmp, "rb") as fh:
            sha = hashlib.sha256(fh.read()).hexdigest()
        rel = f"uploads/map_print/{sha}.pdf"
        full = os.path.join(root, "uploads", "map_print", f"{sha}.pdf")
        os.replace(tmp, full)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    row = (await db.execute(select(Asset).where(Asset.sha256 == sha))).scalar_one_or_none()
    if row is None:
        stem = os.path.splitext(asset.filename or "map")[0]
        row = Asset(filename=f"{stem}-print-{payload.paper}.pdf", storage_path=rel, asset_type="other",  # the CHECK has no print type (no migration in Phase 9); source says it
                    mime_type="application/pdf", file_size=os.path.getsize(full), sha256=sha, source="map_print",
                    raw_data={"source_asset_id": str(asset.id), "pages": pages, "paper": payload.paper})
        db.add(row)
        await db.commit()
        await db.refresh(row)
    plan_summary = {k: v for k, v in p.items() if k != "tiles"}
    plan_summary["labels"] = [t["label"] for t in p["tiles"]]
    return {"asset_id": row.id, "url": f"/assets/{row.id}/file", "pages": pages, "tiles": len(p["tiles"]), "plan": plan_summary}
