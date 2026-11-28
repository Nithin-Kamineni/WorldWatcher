"""Step 8 (part): HTML contact sheets for sign-off.

contact_sheets/index.html links one or more pages per category (<= 200 cards per page).
Each card: thumbnail on a checkerboard (so alpha shows), file name, size, set, tags and
flags. Tree cards show the sprite and its colour mask side by side. Quarantined images get
their own sheet with the reason. Thumbnails are cached in contact_sheets/thumbs/ by md5.
"""
from __future__ import annotations

import html
import os
import re
import shutil
from collections import defaultdict
from typing import Dict, List

from PIL import Image

PER_PAGE = 200
THUMB = 160

CSS = """
:root { --bg:#f6f4ef; --fg:#222; --muted:#666; --card:#fff; --line:#ddd; --bad:#b3261e; --warn:#8a5a00;
        --chk1:#ffffff; --chk2:#d9d9d9; }
@media (prefers-color-scheme: dark) { :root { --bg:#1d1d1f; --fg:#eee; --muted:#aaa; --card:#2a2a2d;
        --line:#3a3a3e; --bad:#ff8a80; --warn:#ffcc66; --chk1:#4a4a4a; --chk2:#2e2e2e; } }
* { box-sizing:border-box } body { margin:0; padding:16px; background:var(--bg); color:var(--fg);
        font:13px/1.35 system-ui, sans-serif }
h1 { font-size:20px; margin:0 0 4px } h2 { font-size:15px; margin:20px 0 8px; border-bottom:1px solid var(--line) }
a { color:inherit } .muted { color:var(--muted) } nav { margin:8px 0 12px } nav a { margin-right:8px }
.grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(180px, 1fr)); gap:10px }
.card { background:var(--card); border:1px solid var(--line); border-radius:6px; padding:6px; overflow:hidden }
.card.pair { grid-column:span 2 } .thumbs { display:flex; gap:4px }
.chk { flex:1; height:170px; display:flex; align-items:center; justify-content:center; border-radius:4px;
       background-color:var(--chk1);
       background-image:linear-gradient(45deg,var(--chk2) 25%,transparent 25%,transparent 75%,var(--chk2) 75%),
                        linear-gradient(45deg,var(--chk2) 25%,transparent 25%,transparent 75%,var(--chk2) 75%);
       background-size:16px 16px; background-position:0 0, 8px 8px }
.chk img { max-width:100%; max-height:100%; image-rendering:auto }
.name { font-weight:600; word-break:break-all; margin-top:4px } .meta { color:var(--muted); font-size:12px }
.tag { display:inline-block; padding:0 5px; margin:2px 2px 0 0; border:1px solid var(--line); border-radius:8px; font-size:11px }
.flag { border-color:var(--warn); color:var(--warn) } .bad { color:var(--bad) } .warn { color:var(--warn); font-size:11px }
table { border-collapse:collapse } td, th { border:1px solid var(--line); padding:3px 8px; text-align:left }
@media (max-width:480px) { .card.pair { grid-column:span 1 } .grid { grid-template-columns:repeat(auto-fill, minmax(140px,1fr)) } }
"""


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-") or "x"


def _thumb(out_dir: str, row: dict) -> str:
    rel = os.path.join("thumbs", row["md5"] + ".png")
    dst = os.path.join(out_dir, "contact_sheets", rel)
    if not os.path.exists(dst):
        with Image.open(os.path.join(out_dir, row["png"])) as im:
            im.load()
            im.thumbnail((THUMB, THUMB), Image.LANCZOS)
            if im.mode not in ("RGBA", "RGB", "LA", "L"):
                im = im.convert("RGBA")
            im.save(dst, "PNG")
    return rel.replace(os.sep, "/")


def _card(out_dir: str, row: dict, partner: dict = None) -> str:
    e = html.escape
    imgs = [row] + ([partner] if partner else [])
    th = "".join(
        f'<div class="chk" title="{e(r["path"])}"><img loading="lazy" src="{_thumb(out_dir, r)}" alt=""></div>'
        if r.get("png") else '<div class="chk bad">no PNG</div>' for r in imgs)
    name = row["path"].rsplit("/", 1)[-1]
    size = f'{row["width"]}×{row["height"]}' if row.get("width") else "?"
    meta = [size, row.get("set") or ""]
    if partner:
        meta.append(f'mask {partner["width"]}×{partner["height"]}')
    if row.get("display_name"):
        meta.append(f'“{row["display_name"]}”')
    tags = "".join(f'<span class="tag">{e(t)}</span>' for t in row.get("tags") or [])
    flags = ""
    if row.get("paintable"):
        flags += '<span class="tag flag">paintable</span>'
    if row.get("custom_colours"):
        flags += '<span class="tag flag">custom colours</span>'
    extra = ""
    if row["status"] == "quarantined":
        extra += f'<div class="bad">{e(row["reason"] or "")}</div>'
    if row.get("warnings"):
        extra += f'<div class="warn" title="{e(" | ".join(row["warnings"]))}">⚠ {len(row["warnings"])} note(s)</div>'
    cls = "card pair" if partner else "card"
    return (f'<div class="{cls}"><div class="thumbs">{th}</div><div class="name" title="{e(row["path"])}">{e(name)}</div>'
            f'<div class="meta">{e(" · ".join(m for m in meta if m))}</div><div>{flags}{tags}</div>{extra}</div>')


def _page(title: str, nav: str, body: str) -> str:
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{html.escape(title)}</title><style>{CSS}</style></head><body>'
            f'<h1>{html.escape(title)}</h1>{nav}{body}</body></html>')


def build(manifest: List[dict], out_dir: str) -> str:
    cs = os.path.join(out_dir, "contact_sheets")
    keep_thumbs = os.path.join(cs, "thumbs")
    if os.path.isdir(cs):
        for f in os.listdir(cs):
            p = os.path.join(cs, f)
            if f != "thumbs":
                (shutil.rmtree if os.path.isdir(p) else os.remove)(p)
    os.makedirs(keep_thumbs, exist_ok=True)

    by_path = {m["path"]: m for m in manifest}
    groups: Dict[str, List[tuple]] = defaultdict(list)
    for m in manifest:
        if not m["entry_type"].startswith("image:"):
            continue
        if m["status"] == "quarantined":
            groups["~ quarantined"].append((m, None))
            continue
        if m["kind"] == "colour_mask" and m["mask_pair"] and by_path[m["mask_pair"]]["status"] == "decoded":
            continue  # shown on its tree's card
        partner = None
        if m["kind"] == "stamp" and m["category"] == "trees" and m["mask_pair"]:
            p = by_path[m["mask_pair"]]
            partner = p if p["status"] == "decoded" else None
        groups[m["category"]].append((m, partner))

    index_rows = []
    for cat in sorted(groups, key=lambda c: (c.startswith("~"), c.lower())):
        items = sorted(groups[cat], key=lambda t: (t[0].get("set") or "", t[0]["path"]))
        pages = [items[i:i + PER_PAGE] for i in range(0, len(items), PER_PAGE)]
        files = [f"{_slug(cat)}-{i + 1}.html" for i in range(len(pages))]
        n_imgs = sum(1 + (1 if p else 0) for _, p in items)
        for i, (page, fname) in enumerate(zip(pages, files)):
            nav = ('<nav><a href="index.html">← index</a>' + "".join(
                f'<a href="{f}">{"<b>" if j == i else ""}page {j + 1}{"</b>" if j == i else ""}</a>'
                for j, f in enumerate(files)) + "</nav>")
            body, cur = [], None
            for m, partner in page:
                s = m.get("set") or ""
                if s != cur:
                    if cur is not None:
                        body.append("</div>")
                    body.append(f"<h2>{html.escape(s)}</h2><div class='grid'>")
                    cur = s
                body.append(_card(out_dir, m, partner))
            body.append("</div>")
            title = f"{cat} — page {i + 1} of {len(pages)}"
            with open(os.path.join(cs, fname), "w", encoding="utf-8") as f:
                f.write(_page(title, nav, "".join(body)))
        links = " ".join(f'<a href="{f}">{j + 1}</a>' for j, f in enumerate(files))
        sets = len({m.get("set") for m, _ in items})
        index_rows.append(f"<tr><td><a href='{files[0]}'>{html.escape(cat)}</a></td><td>{len(items)}</td>"
                          f"<td>{n_imgs}</td><td>{sets}</td><td>{links}</td></tr>")

    total = sum(1 for m in manifest if m["entry_type"].startswith("image:"))
    body = (f"<p class='muted'>{total} image entries. Cards show the decoded PNG on a checkerboard; "
            "tree cards show the sprite and its colour mask. Hover a name for its pack path, a ⚠ for notes. "
            "Full accounting: <a href='../report.md'>report.md</a> · <a href='../manifest.json'>manifest.json</a>.</p>"
            "<table><tr><th>category</th><th>cards</th><th>images</th><th>sets</th><th>pages</th></tr>"
            + "".join(index_rows) + "</table>")
    with open(os.path.join(cs, "index.html"), "w", encoding="utf-8") as f:
        f.write(_page("Wonderdraft assets — contact sheets", "", body))
    return os.path.join(cs, "index.html")
