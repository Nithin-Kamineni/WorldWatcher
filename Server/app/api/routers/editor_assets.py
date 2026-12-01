"""The map editor's stamp catalogue (Phase 4; Plan/05 §3 and §4.3).

``editor_assets`` rows come from three places:

* ``source='wonderdraft'`` - the built-in art, seeded by
  Database/Maintainance/scripts/seed_editor_assets.py. Packed stamps carry
  ``raw_data.atlas = {pack, set, page, frame}`` into ``<assets>/editor/atlases/<pack>/<set>.json``;
  the atlas pages are served from that folder (never bundled into the client, never committed).
* ``source='wd-pack:<name>'`` - community Wonderdraft-format packs, imported by
  scripts/import_wd_packs.py (``POST /editor-assets/rescan-packs`` runs it). Single images.
* ``source='custom'`` - the user's own PNG/WebP uploads. ``campaign_id`` NULL: ONE global library
  shared by every world.
* ``source='bank:<name>'`` (Phase 8) - the asset bank, e.g. ``bank:game-icons`` (CC BY 3.0 icons),
  seeded by scripts/seed_asset_bank.py from scripts/fetch_asset_bank.py's download. Single images.

* ``source='art-pack:<name>'`` / ``'dd-pack:<name>'`` (Plan/09) - imported battlemap art packs
  (Forgotten Adventures, Dungeondraft packs); ``bank:kma|sanson-1688|kenney|wuggy`` - ink symbols.

Source KINDS (``source_kind``) group raw sources for the ``source=`` filter, the facets and the
ranking: community, custom, generated, artpack, symbols, bank, wonderdraft.

The client pages through the catalogue (Plan/09 §5.6), so the server filters, ranks and counts.
Order: preferred style first (``prefer_style``), then the source rank for the ``mode`` (atlas /
battlemap), then name relevance to ``q``, then favourites, then category / set / name / id.
Rows tagged ``content:gore`` are hidden unless asked for.
"""
from __future__ import annotations

import asyncio
import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import uuid
from datetime import datetime, timezone
from dataclasses import dataclass, field, replace
from typing import Annotated, Any, Literal, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, Response
from sqlalchemy import Text, and_, case, cast, func, literal, literal_column, or_, select, text, union_all
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.core.config import settings
from app.core.database import get_db
from app.models import Asset
from app.models.map_projects import EditorAsset
from app.schemas.editor_assets import (
    AtlasImage,
    BrushParams,
    EditorAssetDeleteResult,
    EditorAssetFacets,
    EditorAssetIds,
    EditorAssetPage,
    EditorAssetRead,
    EditorAssetUpdate,
    FacetCount,
    PackRescanResult,
    PackUploadFailure,
    PackUploadResult,
    SingleImage,
)
from app.services.pack_upload import plan_pack_upload, zip_entry_paths

router = APIRouter(prefix="/editor-assets", tags=["editor"])

_SLUG = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")

# ------------------------------------------------------------------------------ source kinds / ranking

#: The ink-symbol banks (Plan/09 §5.1): their own kind, ranked first on atlas maps.
SYMBOL_SOURCES = ("bank:kma", "bank:sanson-1688", "bank:kenney", "bank:wuggy")
SOURCE_KINDS = ("community", "custom", "generated", "artpack", "symbols", "bank", "wonderdraft")
#: Source rank per editor mode; lower first. bank (game-icons) is always last.
SOURCE_RANK: dict[str, dict[str, int]] = {
    "atlas": {"symbols": 0, "community": 1, "custom": 2, "wonderdraft": 3, "generated": 4, "artpack": 5, "bank": 6},
    "battlemap": {"artpack": 0, "community": 1, "custom": 2, "generated": 3, "symbols": 4, "wonderdraft": 5, "bank": 6},
}
GORE_TAG = "content:gore"
#: Plan/11 UI5: a deleted upload some map still uses keeps its row under this kind (soft delete),
#: so `/batch` resolves it and every kind-filtered list skips it.
DELETED_KIND = "deleted"


def source_kind(source: str) -> str:
    """Python mirror of the SQL kind mapping (``_KIND_WHENS``)."""
    if source.startswith("wd-pack:") or source == "community":
        return "community"
    if source in ("custom", "generated"):
        return source
    if source.startswith(("art-pack:", "dd-pack:")):
        return "artpack"
    if source in SYMBOL_SOURCES:
        return "symbols"
    if source.startswith("bank:"):
        return "bank"
    return "wonderdraft"


def _kind_predicate(kind: str):
    """WHERE clause for one source kind (index-friendly: equality / prefix LIKE)."""
    s = EditorAsset.source
    if kind == "community":
        return or_(s.like("wd-pack:%"), s == "community")
    if kind in ("custom", "generated"):
        return s == kind
    if kind == "artpack":
        return or_(s.like("art-pack:%"), s.like("dd-pack:%"))
    if kind == "symbols":
        return s.in_(SYMBOL_SOURCES)
    if kind == "bank":
        return and_(s.like("bank:%"), s.not_in(SYMBOL_SOURCES))
    # wonderdraft = everything else
    return ~or_(*[_kind_predicate(k) for k in SOURCE_KINDS if k != "wonderdraft"])


#: Ordered CASE branches: the first match wins, so 'bank' needs no symbol exclusion here.
def _kind_case(values: dict[str, Any]):
    s = EditorAsset.source
    return case(
        (or_(s.like("wd-pack:%"), s == "community"), values["community"]),
        (s == "custom", values["custom"]),
        (s == "generated", values["generated"]),
        (or_(s.like("art-pack:%"), s.like("dd-pack:%")), values["artpack"]),
        (s.in_(SYMBOL_SOURCES), values["symbols"]),
        (s.like("bank:%"), values["bank"]),
        else_=values["wonderdraft"],
    )


SOURCE_KIND_SQL = _kind_case({k: k for k in SOURCE_KINDS})


def _csv(value: Optional[str]) -> list[str]:
    return [v.strip() for v in (value or "").split(",") if v.strip()]


def _norm_name(text_: str) -> str:
    """The query side of ``_NAME_NORM_SQL``: lower case, ``_`` and ``-`` as spaces."""
    return text_.lower().replace("_", " ").replace("-", " ").strip()


_NAME_NORM_SQL = func.lower(func.replace(func.replace(EditorAsset.name, "_", " "), "-", " "))


THUMB_SIZES = (96, 192)
#: Custom uploads: raster stamps only (an SVG would be served inline from this origin).
UPLOAD_MAX_SIDE = 8192
UPLOAD_MAX_MB = 20


# ------------------------------------------------------------------------------ atlases

def _atlas_root() -> str:
    return os.path.join(os.path.abspath(settings.assets_dir), "editor", "atlases")


_ATLAS_CACHE: dict[tuple[str, str], tuple[float, dict, dict]] = {}


def _atlas_doc(pack: str, set_slug: str) -> Optional[tuple[dict, dict]]:
    """(set document, frames by name) for an atlas set, or None. Cached by file mtime."""
    if not (_SLUG.match(pack or "") and _SLUG.match(set_slug or "")):
        return None
    path = os.path.join(_atlas_root(), pack, f"{set_slug}.json")
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        return None
    hit = _ATLAS_CACHE.get((pack, set_slug))
    if hit and hit[0] == mtime:
        return hit[1], hit[2]
    try:
        with open(path, encoding="utf-8") as fh:
            doc = json.load(fh)
    except (OSError, ValueError):
        return None
    frames = {f["name"]: f for f in doc.get("frames", [])}
    _ATLAS_CACHE[(pack, set_slug)] = (mtime, doc, frames)
    return doc, frames


def _page_file(doc: dict, page: int) -> Optional[dict]:
    for p in doc.get("pages", []):
        if p.get("index") == page:
            return p
    return None


def _image_for(row: EditorAsset) -> tuple[Any, Optional[dict]]:
    """(AtlasImage | SingleImage, atlas frame or None)."""
    atlas = (row.raw_data or {}).get("atlas") if isinstance(row.raw_data, dict) else None
    if isinstance(atlas, dict):
        found = _atlas_doc(str(atlas.get("pack")), str(atlas.get("set")))
        if found:
            doc, frames = found
            f = frames.get(atlas.get("frame"))
            page = _page_file(doc, int(atlas.get("page", 0))) if f else None
            if f and page:
                return AtlasImage(
                    url=f"/editor-assets/atlas/{doc['pack']}/{doc['set']}/{page['index']}",
                    page_width=page["width"], page_height=page["height"],
                    x=f["x"], y=f["y"], w=f["w"], h=f["h"],
                    trim_x=f.get("trim_x", 0), trim_y=f.get("trim_y", 0),
                ), f
    # Not packed (or the atlases aren't on this machine): the extracted file itself.
    return SingleImage(url=f"/assets/{row.asset_id}/file"), None


def to_read(row: EditorAsset) -> EditorAssetRead:
    raw = row.raw_data if isinstance(row.raw_data, dict) else {}
    image, frame = _image_for(row)
    mask = None
    mask_source = None
    if row.colour_mask_asset_id:
        mask, mask_source = SingleImage(url=f"/assets/{row.colour_mask_asset_id}/file"), "asset"
    elif (row.custom_colours or 0) > 0:
        # Wonderdraft's custom_colors shader reads the R/G/B keys out of the sprite itself.
        mask, mask_source = image, "self"
    atlas = raw.get("atlas") if isinstance(raw.get("atlas"), dict) else None
    radius = (frame or {}).get("radius", raw.get("radius"))
    deleted = row.kind == DELETED_KIND
    kind = str(raw.get("deletedKind") or "stamp") if deleted else row.kind
    return EditorAssetRead(
        id=row.id, source=row.source, kind=kind, deleted=deleted, pack=row.pack, set_name=row.set_name,
        atlas_set=(atlas or {}).get("set"), category=row.category, name=row.name,
        tags=list(row.tags or []), width=row.width or 0, height=row.height or 0,
        anchor_x=0.5 if row.anchor_x is None else row.anchor_x,
        anchor_y=1.0 if row.anchor_y is None else row.anchor_y,
        default_scale=row.default_scale or 1.0, paintable=bool(row.paintable),
        custom_colours=row.custom_colours or 0, draw_mode=raw.get("draw_mode"),
        radius=float(radius) if isinstance(radius, (int, float)) else None,
        is_favorite=bool(row.is_favorite), asset_id=row.asset_id,
        colour_mask_asset_id=row.colour_mask_asset_id, image=image, mask=mask, mask_source=mask_source,
        thumb_url=f"/editor-assets/{row.id}/thumb",
        credit=raw.get("credit") if isinstance(raw.get("credit"), str) else None,
        brush=BrushParams(**raw["brush"]) if isinstance(raw.get("brush"), dict) else None,
        style=_style_of(raw, row.tags or []),
        px_per_square=float(raw["pxPerSquare"]) if isinstance(raw.get("pxPerSquare"), (int, float))
        and not isinstance(raw.get("pxPerSquare"), bool) else None,
        footprint=_footprint_of(raw.get("footprint")),
    )


def _style_of(raw: dict, tags: list[str]) -> Optional[str]:
    style = raw.get("style")
    if isinstance(style, str) and style:
        return style
    for t in tags:
        if t.startswith("style:") and len(t) > 6:
            return t[6:]
    return None


def _footprint_of(fp: Any) -> Optional[str]:
    if isinstance(fp, str):
        return fp or None
    if isinstance(fp, dict):
        w, h = fp.get("w"), fp.get("h")
        if isinstance(w, (int, float)) and isinstance(h, (int, float)):
            def num(v: float) -> str:
                return str(int(v)) if float(v).is_integer() else f"{v:g}"
            return f"{num(w)}x{num(h)}"
    return None


# ------------------------------------------------------------------------------ list / search

@dataclass
class _Filters:
    """Every list/facet filter. ``facet`` groups (category, pack, set, tag, source, style) can be
    dropped one at a time for faceted counts (``without``)."""
    kind: Optional[str] = None
    category: Optional[str] = None
    pack: Optional[str] = None
    set_name: Optional[str] = None
    tags: list[str] = field(default_factory=list)
    q: Optional[str] = None
    source: Optional[str] = None
    style: Optional[str] = None
    favorites: Optional[bool] = None
    include_hidden: bool = False

    def without(self, group: str) -> "_Filters":
        return replace(self, **{group: [] if group == "tags" else None})


def _source_condition(source: str):
    conds = []
    for s in _csv(source):
        conds.append(_kind_predicate(s) if s in SOURCE_KINDS else EditorAsset.source == s)
    return or_(*conds) if conds else None


#: Everything ``q`` searches, as one string (one ILIKE per word instead of five).
_SEARCH_TEXT_SQL = func.concat_ws(
    " ", EditorAsset.name, EditorAsset.set_name, EditorAsset.category, EditorAsset.pack,
    func.array_to_string(EditorAsset.tags, " "),
)


#: Some tag starts with "style:". The tags joined with (and led by) a unit separator, so the
#: prefix test is per element, without a per-row unnest subquery.
_HAS_STYLE_SQL = func.concat("\x1f", func.array_to_string(EditorAsset.tags, "\x1f")).like("%\x1fstyle:%")


def _common_conditions(f: _Filters) -> list:
    """Filters that are not facet groups: they apply to every facet count."""
    conds: list = []
    if f.kind:
        conds.append(EditorAsset.kind.in_(_csv(f.kind)))
    else:
        conds.append(EditorAsset.kind != DELETED_KIND)
    if not f.include_hidden and GORE_TAG not in f.tags:
        conds.append(~EditorAsset.tags.overlap(cast([GORE_TAG], ARRAY(Text))))
    if f.favorites is not None:
        conds.append(func.coalesce(EditorAsset.is_favorite, False).is_(f.favorites))
    for word in (f.q or "").split():
        # COLLATE "C": the Windows locale's case folding made this ILIKE ~2.3x slower (75 vs 32 ms
        # at 40k rows). Case-insensitive for ASCII only - names and tags are ASCII.
        conds.append(_SEARCH_TEXT_SQL.collate("C").ilike(f"%{word}%"))
    return conds


def _group_conditions(f: _Filters) -> dict[str, Any]:
    """Facet-group filters, keyed by the facet group they belong to (only the ones in use)."""
    conds: dict[str, Any] = {}
    if f.category:
        conds["category"] = EditorAsset.category.in_(_csv(f.category))
    if f.pack:
        conds["pack"] = EditorAsset.pack.in_(_csv(f.pack))
    if f.set_name:
        sets = _csv(f.set_name)
        conds["set_name"] = or_(EditorAsset.set_name.in_(sets), EditorAsset.raw_data["atlas"]["set"].astext.in_(sets))
    if f.tags:
        conds["tags"] = EditorAsset.tags.contains(f.tags)
    if f.source:
        cond = _source_condition(f.source)
        if cond is not None:
            conds["source"] = cond
    styles = [f"style:{s}" for s in _csv(f.style)]
    if styles:
        # A row with no style at all (custom uploads, anything unstyled) passes every style filter;
        # only rows carrying a DIFFERENT style are dropped (the client's local filter agrees).
        conds["style"] = or_(EditorAsset.tags.overlap(cast(styles, ARRAY(Text))), ~_HAS_STYLE_SQL)
    return conds


def _filtered(stmt, f: _Filters):
    conds = [*_common_conditions(f), *_group_conditions(f).values()]
    return stmt.where(*conds) if conds else stmt


def _ordering(*, mode: str, prefer_style: Optional[str], q: Optional[str]) -> list:
    """The catalogue order (Plan/09 §5.1/§5.6), deterministic: preferred style, source rank for
    the mode, name relevance to ``q``, favourites, then category / set / name / id."""
    order: list = []
    preferred = [f"style:{s}" for s in _csv(prefer_style)]
    if preferred:
        # Unstyled rows count as a match (same rule as the style filter): only off-style art sinks.
        order.append(case((or_(EditorAsset.tags.overlap(cast(preferred, ARRAY(Text))), ~_HAS_STYLE_SQL), 0), else_=1))
    order.append(_kind_case(SOURCE_RANK[mode]))
    qn = _norm_name(q or "")
    if qn:
        order.append(case(
            (_NAME_NORM_SQL == qn, 0),
            (func.strpos(_NAME_NORM_SQL, qn) == 1, 1),
            (func.strpos(_NAME_NORM_SQL, qn) > 0, 2),
            else_=3,
        ))
    # Byte order ("C") for the text keys: the DB's Windows locale collation made sorting 40k rows
    # ~2.5x slower, and the order only has to be deterministic (the client re-ranks each page).
    order += [
        func.coalesce(EditorAsset.is_favorite, False).desc(),
        EditorAsset.category.collate("C"), EditorAsset.set_name.collate("C"), EditorAsset.name.collate("C"),
        EditorAsset.id,
    ]
    return order


@router.get("", response_model=EditorAssetPage)
async def list_editor_assets(
    kind: Optional[str] = None,
    category: Optional[str] = None,
    pack: Optional[str] = None,
    set: Optional[str] = Query(default=None, description="set_name or atlas set slug; comma-separated"),
    tag: Annotated[list[str], Query()] = [],  # noqa: B006 - FastAPI copies Query defaults
    q: Optional[str] = None,
    source: Optional[str] = Query(default=None, description="comma-separated source kinds (community, custom, generated, artpack, symbols, bank, wonderdraft) or exact raw sources ('wd-pack:<name>', 'bank:<name>', ...)"),
    style: Optional[str] = Query(default=None, description="comma-separated style ids: rows tagged style:<any of them>"),
    prefer_style: Optional[str] = Query(default=None, description="comma-separated style ids ranked first (ordering only)"),
    mode: Literal["atlas", "battlemap"] = "atlas",
    favorites: Optional[bool] = None,
    include_hidden: bool = Query(default=False, description="include rows tagged content:gore"),
    limit: Annotated[int, Query(ge=1, le=5000)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
    *,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Browse / search the catalogue, one page at a time (Plan/09 §5.6). ``limit`` still goes to
    5000 for callers that page through everything."""
    f = _Filters(kind=kind, category=category, pack=pack, set_name=set, tags=[t for t in tag if t], q=q,
                 source=source, style=style, favorites=favorites, include_hidden=include_hidden)
    total = (await db.execute(_filtered(select(func.count()).select_from(EditorAsset), f))).scalar_one()
    # Sort ids only, then fetch the page's full rows: sorting whole rows (raw_data and all) spilled
    # to disk at 40k rows. (A count(*) OVER () here would defeat the top-N sort - ~4x slower.)
    ids = list((await db.execute(
        _filtered(select(EditorAsset.id), f)
        .order_by(*_ordering(mode=mode, prefer_style=prefer_style, q=q)).limit(limit).offset(offset)
    )).scalars())
    by_id = {r.id: r for r in (await db.execute(select(EditorAsset).where(EditorAsset.id.in_(ids)))).scalars()} if ids else {}
    rows = [by_id[i] for i in ids if i in by_id]
    page = EditorAssetPage(items=[to_read(r) for r in rows], total=total, limit=limit, offset=offset)
    return _maybe_gzip(page.model_dump_json().encode(), request)


#: ED4a 9: the whole stamp catalogue is 1.1 MB+ of JSON (gzips ~10x). Only this route is
#: compressed - an app-wide GZipMiddleware would also re-deflate PNG/WebP tiles for nothing.
GZIP_MIN_BYTES = 32 * 1024


def _maybe_gzip(body: bytes, request: Request) -> Response:
    if len(body) >= GZIP_MIN_BYTES and "gzip" in request.headers.get("accept-encoding", "").lower():
        return Response(gzip.compress(body, compresslevel=5), media_type="application/json",
                        headers={"Content-Encoding": "gzip", "Vary": "Accept-Encoding"})
    return Response(body, media_type="application/json", headers={"Vary": "Accept-Encoding"})


FACET_SETS_LIMIT = 200
FACET_TAGS_LIMIT = 80


#: Facet answers by (table fingerprint, filters); oldest dropped first.
_FACET_CACHE: dict[tuple, bytes] = {}
_FACET_CACHE_MAX = 256


@router.get("/facets", response_model=EditorAssetFacets)
async def editor_asset_facets(
    kind: Optional[str] = "stamp",
    category: Optional[str] = None,
    pack: Optional[str] = None,
    set: Optional[str] = Query(default=None, description="set_name or atlas set slug; comma-separated"),
    tag: Annotated[list[str], Query()] = [],  # noqa: B006
    q: Optional[str] = None,
    source: Optional[str] = None,
    style: Optional[str] = None,
    favorites: Optional[bool] = None,
    include_hidden: bool = False,
    *,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Faceted counts for the filter chips. ``total`` applies every filter; each group is counted
    over the rows matching every filter except that group's own (sources ignores ``source``,
    categories ``category``, packs ``pack``, styles ``style``, sets ``set``, tags ``tag``)."""
    f = _Filters(kind=kind, category=category, pack=pack, set_name=set, tags=[t for t in tag if t], q=q,
                 source=source, style=style, favorites=favorites, include_hidden=include_hidden)

    # Plan/09 §5.6: facets over ~40k rows cost ~100-200 ms, and the browser asks for the same few
    # filter sets over and over. Cache the answer per filter set, keyed on a 7 ms fingerprint of
    # the table (row count + newest xmin: any insert, update or delete - from this router, a seed
    # script or a test - changes it), so a cached answer is never stale.
    fp = tuple((await db.execute(text("SELECT count(*), max(xmin::text::bigint) FROM editor_assets"))).one())
    key = (fp, repr(f))
    body = _FACET_CACHE.get(key)
    if body is not None:
        return _maybe_gzip(body, request)

    # ONE statement: the common filters (kind, q, favourites, gore) are applied once in a
    # materialised CTE that also evaluates each facet group's own filter as a boolean column; every
    # group then counts over the CTE rows whose OTHER group flags hold. Seven separate queries,
    # each re-running the q ILIKEs over the table, cost ~1.4 s at 40k rows.
    groups = _group_conditions(f)
    base = select(
        SOURCE_KIND_SQL.label("src"), EditorAsset.category.label("category"), EditorAsset.pack.label("pack"),
        EditorAsset.set_name.label("set_name"), EditorAsset.tags.label("tags"),
        *[cond.label(f"f_{g}") for g, cond in groups.items()],
    ).where(*_common_conditions(f)).cte("facet_base").prefix_with("MATERIALIZED", dialect="postgresql")

    def others(group: Optional[str]):
        return [base.c[f"f_{g}"].is_(True) for g in groups if g != group]

    def branch(name: str, value, group: Optional[str], *, extra=(), limit: Optional[int] = None):
        """One column group's counts over the CTE rows passing every other group's filter."""
        v = value.label("v")
        stmt = select(literal(name).label("g"), v, func.count().label("n")).select_from(base).where(
            *others(group), *extra)
        if name != "total":
            stmt = stmt.group_by(literal_column("v")).order_by(func.count().desc(), literal_column("v"))
        if limit:
            stmt = stmt.limit(limit)
        return select(stmt.subquery())

    # Styles and tags share ONE unnest: per tag, a count filtered for each of the two groups.
    unnested = select(func.unnest(base.c.tags).label("t"), *[base.c[f"f_{g}"] for g in groups]).subquery("tu")

    def counted_without(group: str):
        conds = [unnested.c[f"f_{g}"].is_(True) for g in groups if g != group]
        return func.count().filter(and_(*conds)) if conds else func.count()

    tag_counts = select(
        unnested.c.t, counted_without("style").label("n_style"), counted_without("tags").label("n_tags"),
    ).group_by(unnested.c.t).cte("facet_tags")
    tc = tag_counts.c

    def tag_branch(name: str, n, where, limit: Optional[int] = None):
        stmt = select(literal(name).label("g"), tc.t.label("v"), n.label("n")).where(where, n > 0).order_by(
            n.desc(), tc.t)
        if limit:
            stmt = stmt.limit(limit)
        return select(stmt.subquery())

    stmt = union_all(
        branch("total", cast(None, Text), None),
        branch("sources", base.c.src, "source"),
        branch("categories", base.c.category, "category", extra=[base.c.category.is_not(None)]),
        branch("packs", base.c.pack, "pack", extra=[base.c.pack.is_not(None)]),
        branch("sets", base.c.set_name, "set_name", extra=[base.c.set_name.is_not(None)], limit=FACET_SETS_LIMIT),
        tag_branch("styles", tc.n_style, tc.t.like("style:%")),
        tag_branch("tags", tc.n_tags, and_(tc.t.not_like("style:%"), tc.t.not_like("content:%")), FACET_TAGS_LIMIT),
    )
    out: dict[str, list[FacetCount]] = {k: [] for k in ("sources", "categories", "packs", "sets", "styles", "tags")}
    total = 0
    for g, v, n in (await db.execute(stmt)).all():
        if g == "total":
            total = n
        elif v is not None:
            out[g].append(FacetCount(value=v[6:] if g == "styles" else v, count=n))
    facets = EditorAssetFacets(total=total, **out)
    body = facets.model_dump_json().encode()
    if len(_FACET_CACHE) >= _FACET_CACHE_MAX:
        _FACET_CACHE.pop(next(iter(_FACET_CACHE)))
    _FACET_CACHE[key] = body
    return _maybe_gzip(body, request)


@router.post("/batch", response_model=list[EditorAssetRead])
async def get_editor_assets_batch(payload: EditorAssetIds, db: AsyncSession = Depends(get_db)):
    """Rows for a set of ids (the client's AssetCatalog.ensure when a document opens). Unknown
    ids are simply absent from the answer."""
    if not payload.ids:
        return []
    rows = (await db.execute(select(EditorAsset).where(EditorAsset.id.in_(payload.ids)))).scalars().all()
    return [to_read(r) for r in rows]


# ------------------------------------------------------------------------------ files

@router.get("/atlas/{pack}/{set_slug}/{page}")
async def get_atlas_page(pack: str, set_slug: str, page: int):
    """One atlas page PNG, straight from ``<assets>/editor/atlases`` (git-ignored WD art)."""
    found = _atlas_doc(pack, set_slug)
    p = _page_file(found[0], page) if found else None
    if not p or not _SLUG.match(str(p.get("file", ""))):
        raise HTTPException(status_code=404, detail=f"No atlas page {pack}/{set_slug}/{page} (are the atlases built?)")
    full = os.path.join(_atlas_root(), pack, p["file"])
    if not os.path.isfile(full):
        raise HTTPException(status_code=404, detail="Atlas page missing on disk")
    return FileResponse(full, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


def _safe(rel: str) -> str:
    root = os.path.abspath(settings.assets_dir)
    full = os.path.abspath(os.path.join(root, rel))
    if os.path.commonpath([root, full]) != root:
        raise HTTPException(status_code=400, detail="Invalid storage path")
    return full


def _thumb_path(asset_row_id: uuid.UUID, edge: int) -> str:
    return _safe(os.path.join("_thumbs", "editor", str(edge), f"{asset_row_id}.png"))


def _make_thumb(src: str, crop: Optional[tuple[int, int, int, int]], dst: str, edge: int) -> None:
    from PIL import Image

    with Image.open(src) as im:
        im = im.convert("RGBA")
        if crop:
            x, y, w, h = crop
            im = im.crop((x, y, x + w, y + h))
        im.thumbnail((edge, edge), Image.LANCZOS)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        tmp = dst + ".tmp"
        im.save(tmp, format="PNG", optimize=True)
    os.replace(tmp, dst)


@router.get("/{asset_id}/thumb")
async def get_editor_asset_thumb(asset_id: uuid.UUID, size: int = 96, db: AsyncSession = Depends(get_db)):
    """A small PNG (alpha kept, unlike /assets/{id}/thumb's JPEG) for the browser grid; cut out of
    the atlas page for packed stamps. Disk-cached under ``_thumbs/editor/<edge>/``."""
    edge = min(THUMB_SIZES, key=lambda s: abs(s - size))
    row = await db.get(EditorAsset, asset_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Editor asset not found")
    dst = _thumb_path(asset_id, edge)
    if not os.path.isfile(dst):
        image, _ = _image_for(row)
        if isinstance(image, AtlasImage):
            atlas = row.raw_data["atlas"]
            doc, _f = _atlas_doc(atlas["pack"], atlas["set"])  # type: ignore[misc]
            src = os.path.join(_atlas_root(), atlas["pack"], _page_file(doc, image_page(image))["file"])  # type: ignore[index]
            crop = (image.x, image.y, image.w, image.h)
        else:
            asset = await db.get(Asset, row.asset_id)
            if asset is None:
                raise HTTPException(status_code=404, detail="Image row missing")
            src, crop = _safe(asset.storage_path), None
        if not os.path.isfile(src):
            raise HTTPException(status_code=404, detail="Image file missing on disk")
        try:
            await run_in_threadpool(_make_thumb, src, crop, dst, edge)
        except Exception as exc:  # noqa: BLE001 - an unreadable image is a 404, not a 500
            raise HTTPException(status_code=404, detail=f"Could not make a thumbnail: {exc}") from exc
    return FileResponse(dst, media_type="image/png", headers={"Cache-Control": "public, max-age=604800"})


def image_page(image: AtlasImage) -> int:
    return int(image.url.rsplit("/", 1)[-1])


# ------------------------------------------------------------------------------ edits

@router.patch("/{asset_id}", response_model=EditorAssetRead)
async def update_editor_asset(asset_id: uuid.UUID, payload: EditorAssetUpdate, db: AsyncSession = Depends(get_db)):
    """Favourite any row; rename / retag / re-anchor only the user's own uploads (catalogue rows
    are re-seeded, so an edit to them would not stick)."""
    row = await db.get(EditorAsset, asset_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Editor asset not found")
    data = payload.model_dump(exclude_unset=True)
    meta = {k: v for k, v in data.items() if k != "is_favorite"}
    if meta and row.source != "custom" and set(meta) - {"default_scale"}:
        raise HTTPException(status_code=400, detail="Only your own uploads can be renamed, retagged or re-anchored")
    brush = data.pop("brush", None)
    if brush is not None:
        # Phase 9: an upload becomes a brush tip (kept out of the stamp browser by its kind).
        row.kind = "brush"
        row.raw_data = {**(row.raw_data if isinstance(row.raw_data, dict) else {}), "brush": brush}
    category = data.pop("category", None)
    for k, v in data.items():
        if k == "tags" and v is not None:
            v = _clean_tags(v)
        if k == "name" and v is not None:
            v = v.strip()[:200] or row.name
        setattr(row, k, v)
    if category is not None:
        # Plan/11 UI5 "Category…": an upload's category is also its set and one of its tags
        # (upload_custom_asset), so the facets and the per-category ranking move with it.
        old = (row.category or "").strip().lower()
        cat = category.strip().lower()[:64] or "custom"
        tags = [t for t in (row.tags or []) if t != old or t == "custom"]
        row.tags = _clean_tags([*tags, cat])
        row.category = cat
        row.set_name = cat
    await db.commit()
    await db.refresh(row)
    return to_read(row)


def _clean_tags(tags: list[str]) -> list[str]:
    out: list[str] = []
    for t in tags:
        t = t.strip().lower()[:40]
        if t and t not in out:
            out.append(t)
    return out[:32]


def _sniff(head: bytes) -> Optional[str]:
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    return None


def _measure(content: bytes) -> tuple[int, int, bool]:
    """(width, height, has_alpha); raises ValueError if the image does not decode."""
    from PIL import Image

    with Image.open(io.BytesIO(content)) as im:
        im.verify()
    with Image.open(io.BytesIO(content)) as im:
        im.load()
        return im.width, im.height, im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info


class _UploadError(Exception):
    """One image refused by `_store_custom_image` (status + detail, like an HTTPException)."""

    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


async def _store_custom_image(
    db: AsyncSession, content: bytes, filename: str, *, name: Optional[str], category: Optional[str],
    pack: Optional[str], tags: Optional[str], anchor_x: float = 0.5, anchor_y: float = 0.5,
    kind: str = "stamp", brush: Optional[dict] = None,
) -> EditorAsset:
    """Validate one PNG/WebP and add it to the custom library (flushed, not committed). The same
    bytes already uploaded as this kind return the existing row. Shared by `/upload` and
    `/upload-pack`, so a zipped pack is held to exactly the single-file rules."""
    max_bytes = UPLOAD_MAX_MB * 1024 * 1024
    if not content:
        raise _UploadError(400, "Uploaded file is empty")
    if len(content) > max_bytes:
        raise _UploadError(413, f"File exceeds {UPLOAD_MAX_MB} MB")
    fmt = _sniff(content[:16])
    if fmt is None:
        raise _UploadError(415, "Stamps must be PNG or WebP")
    ext = os.path.splitext(filename or "")[1].lower()
    if ext and ext != f".{fmt}":
        raise _UploadError(415, f"File extension '{ext}' does not match its {fmt.upper()} content")
    try:
        width, height, _alpha = await run_in_threadpool(_measure, content)
    except Exception as exc:  # noqa: BLE001
        raise _UploadError(415, f"Image does not decode: {exc}") from exc
    if width < 1 or height < 1 or width > UPLOAD_MAX_SIDE or height > UPLOAD_MAX_SIDE:
        raise _UploadError(400, f"Stamps must be 1-{UPLOAD_MAX_SIDE} px on each side (got {width}x{height})")

    sha = hashlib.sha256(content).hexdigest()
    asset = (await db.execute(select(Asset).where(Asset.sha256 == sha))).scalar_one_or_none()
    if asset is not None:
        # A soft-deleted row has kind 'deleted', so re-uploading its bytes makes a fresh row.
        existing = (await db.execute(
            select(EditorAsset).where(and_(EditorAsset.asset_id == asset.id, EditorAsset.source == "custom", EditorAsset.kind == kind))
        )).scalars().first()
        if existing is not None:
            return existing
    else:
        storage_path = f"uploads/editor_asset/{sha}.{fmt}"
        full = _safe(storage_path)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "wb") as fh:
            fh.write(content)
        asset = Asset(filename=filename or f"{sha}.{fmt}", storage_path=storage_path, asset_type="editor_asset",
                      mime_type=f"image/{fmt}", width=width, height=height, file_size=len(content), sha256=sha,
                      source="custom")
        db.add(asset)
        await db.flush()

    stem = os.path.splitext(os.path.basename(filename or ""))[0] or "stamp"
    clean_name = (name or stem).strip()[:200] or "stamp"
    cat = (category or "custom").strip().lower()[:64] or "custom"
    pack_name = (pack or "").strip()[:80] or "custom"
    tag_list = _clean_tags([*(tags or "").split(","), "custom", cat, *([pack_name] if pack_name != "custom" else [])])
    row = EditorAsset(
        source="custom", kind=kind, pack=pack_name, set_name=cat, category=cat, name=clean_name, tags=tag_list,
        asset_id=asset.id, width=width, height=height, anchor_x=anchor_x, anchor_y=anchor_y, default_scale=1.0,
        paintable=False, custom_colours=0, campaign_id=None, is_favorite=False,
        raw_data={"filename": filename, "sha256": sha, "format": fmt, **({"brush": brush} if brush else {})},
    )
    db.add(row)
    await db.flush()
    return row


@router.post("/upload", response_model=EditorAssetRead, status_code=201)
async def upload_custom_asset(
    file: UploadFile = File(...),
    name: Optional[str] = Query(default=None, max_length=200),
    category: Optional[str] = Query(default=None, max_length=64),
    pack: Optional[str] = Query(default=None, max_length=80, description="Your PNG pack (a dropped folder's name); default 'custom'"),
    tags: Optional[str] = Query(default=None, description="comma-separated"),
    anchor_x: float = Query(default=0.5, ge=0, le=1),
    anchor_y: float = Query(default=0.5, ge=0, le=1),
    kind: Literal["stamp", "brush"] = Query(default="stamp", description="'brush': a custom brush tip (Phase 9)"),
    spacing: float = Query(default=0.25, ge=0.02, le=4),
    scatter: float = Query(default=0, ge=0, le=4),
    rotation_jitter: float = Query(default=0, ge=0, le=1),
    db: AsyncSession = Depends(get_db),
):
    """Add a PNG/WebP to the custom stamp library (source 'custom', one global library for every
    world). Re-uploading the same bytes returns the existing row. Metadata rides in the query
    string, like POST /assets/upload (the client's apiUpload)."""
    max_bytes = UPLOAD_MAX_MB * 1024 * 1024
    if file.size is not None and file.size > max_bytes:
        raise HTTPException(status_code=413, detail=f"File exceeds {UPLOAD_MAX_MB} MB")
    content = await file.read(max_bytes + 1)
    try:
        row = await _store_custom_image(
            db, content, file.filename or "", name=name, category=category, pack=pack, tags=tags,
            anchor_x=anchor_x, anchor_y=anchor_y, kind=kind,
            brush={"spacing": spacing, "scatter": scatter, "rotationJitter": rotation_jitter} if kind == "brush" else None,
        )
    except _UploadError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    await db.commit()
    await db.refresh(row)
    return to_read(row)


# ------------------------------------------------------------------------------ zip packs (Plan/11 UI5)

#: The whole .zip as uploaded.
PACK_ZIP_MAX_MB = 200
#: Entries in the central directory (directories and skipped files count too).
PACK_MAX_ENTRIES = 2000
#: Sum of the image entries' uncompressed sizes.
PACK_MAX_TOTAL_BYTES = 1024 * 1024 * 1024
#: An entry this compressed (uncompressed / compressed) and bigger than PACK_BOMB_MIN_BYTES is
#: taken for a zip bomb and the whole zip is refused. Real PNG / WebP barely compress at all.
PACK_BOMB_RATIO = 200
PACK_BOMB_MIN_BYTES = 1024 * 1024

_DRIVE = re.compile(r"^[A-Za-z]:")


def _unsafe_entry(name: str) -> bool:
    n = name.replace("\\", "/")
    return n.startswith("/") or bool(_DRIVE.match(n)) or any(p == ".." for p in n.split("/"))


def _ignored_entry(name: str) -> bool:
    """Directories, dotfiles (``._x.png``, ``.DS_Store``) and macOS resource forks: dropped
    silently, as the client drops dotfiles from a folder upload."""
    n = name.replace("\\", "/")
    parts = [p for p in n.split("/") if p]
    return n.endswith("/") or not parts or parts[0] == "__MACOSX" or any(p.startswith(".") for p in parts)


@router.post("/upload-pack", response_model=PackUploadResult, status_code=201)
async def upload_custom_pack(
    file: UploadFile = File(...),
    pack: Optional[str] = Query(default=None, max_length=80, description="Pack name; default the zip's top folder or its file name"),
    tags: Optional[str] = Query(default=None, description="comma-separated, added to every stamp"),
    db: AsyncSession = Depends(get_db),
):
    """Upload a .zip of PNG / WebP stamps as one of your packs (ED4a 9). Unpacked in memory, never
    onto disk by entry name; each image gets the same checks and the same category guess
    (services/pack_upload.py == the client's packUpload.ts) as a folder upload. A bad image is
    listed in ``failed``; a bad ZIP (traversal, too many entries, a bomb, not a zip) is a 4xx."""
    import zipfile

    max_zip = PACK_ZIP_MAX_MB * 1024 * 1024
    if file.size is not None and file.size > max_zip:
        raise HTTPException(status_code=413, detail=f"Pack exceeds {PACK_ZIP_MAX_MB} MB")
    body = await file.read(max_zip + 1)
    if len(body) > max_zip:
        raise HTTPException(status_code=413, detail=f"Pack exceeds {PACK_ZIP_MAX_MB} MB")
    try:
        zf = zipfile.ZipFile(io.BytesIO(body))
        infos = zf.infolist()
    except (zipfile.BadZipFile, ValueError, OSError) as exc:
        raise HTTPException(status_code=400, detail=f"Not a readable .zip file: {exc}") from exc
    if len(infos) > PACK_MAX_ENTRIES:
        raise HTTPException(status_code=400, detail=f"A pack can hold at most {PACK_MAX_ENTRIES} files (this one has {len(infos)})")
    for info in infos:
        if _unsafe_entry(info.filename):
            raise HTTPException(status_code=400, detail=f"Unsafe path in the zip: {info.filename!r}")
        if info.file_size > PACK_BOMB_MIN_BYTES and info.file_size > PACK_BOMB_RATIO * max(info.compress_size, 1):
            raise HTTPException(status_code=400, detail=f"Refusing a likely zip bomb ({info.filename!r} expands {info.file_size // max(info.compress_size, 1)}x)")

    kept = [i for i in infos if not i.is_dir() and not _ignored_entry(i.filename)]
    by_name = {i.filename: i for i in kept}
    stem = os.path.splitext(os.path.basename(file.filename or ""))[0] or "pack"
    paths = zip_entry_paths(list(by_name), stem)
    entry_of = {p: n for n, p in paths.items()}
    plan, skipped = plan_pack_upload(list(paths.values()))
    total = sum(by_name[entry_of[u["path"]]].file_size for u in plan)
    if total > PACK_MAX_TOTAL_BYTES:
        raise HTTPException(status_code=413, detail=f"Pack expands to more than {PACK_MAX_TOTAL_BYTES // (1024 * 1024)} MB")

    override = (pack or "").strip()[:80] or None
    max_entry = UPLOAD_MAX_MB * 1024 * 1024
    items: list[EditorAsset] = []
    failed: list[PackUploadFailure] = []
    read_total = 0
    for u in plan:
        info = by_name[entry_of[u["path"]]]
        if info.flag_bits & 0x1:
            failed.append(PackUploadFailure(path=u["path"], detail="Encrypted entries are not supported"))
            continue
        if info.file_size > max_entry:
            failed.append(PackUploadFailure(path=u["path"], detail=f"File exceeds {UPLOAD_MAX_MB} MB"))
            continue
        try:
            with zf.open(info) as fh:
                content = fh.read(max_entry + 1)  # bounded: a lying header cannot blow memory
        except (zipfile.BadZipFile, RuntimeError, OSError, ValueError, NotImplementedError) as exc:
            failed.append(PackUploadFailure(path=u["path"], detail=f"Could not read it from the zip: {exc}"))
            continue
        read_total += len(content)
        if read_total > PACK_MAX_TOTAL_BYTES:
            raise HTTPException(status_code=413, detail=f"Pack expands to more than {PACK_MAX_TOTAL_BYTES // (1024 * 1024)} MB")
        try:
            async with db.begin_nested():
                row = await _store_custom_image(
                    db, content, os.path.basename(u["path"]), name=u["name"], category=u["category"],
                    pack=override or u["pack"], tags=tags,
                )
        except _UploadError as exc:
            failed.append(PackUploadFailure(path=u["path"], detail=exc.detail))
            continue
        if all(r.id != row.id for r in items):
            items.append(row)
    await db.commit()
    for r in items:
        await db.refresh(r)
    pack_name = override or (plan[0]["pack"] if plan and plan[0]["pack"] else stem)
    return PackUploadResult(pack=pack_name, items=[to_read(r) for r in items], skipped=skipped, failed=failed)


# ------------------------------------------------------------------------------ delete

async def _project_references(db: AsyncSession, asset_id: uuid.UUID) -> int:
    """How many map projects, snapshots and templates mention this asset id anywhere in their
    document (placed objects, palettes, scatter settings...). A text scan - a delete is rare."""
    needle = f"%{asset_id}%"
    return int((await db.execute(text(
        "SELECT (SELECT count(*) FROM map_projects WHERE document::text LIKE :n)"
        " + (SELECT count(*) FROM map_project_snapshots WHERE document::text LIKE :n)"
        " + (SELECT count(*) FROM map_project_templates WHERE document::text LIKE :n)"
    ), {"n": needle})).scalar_one())


@router.delete("/{asset_id}", response_model=EditorAssetDeleteResult)
async def delete_custom_asset(asset_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    """Delete one of the user's uploads (Plan/11 UI5). If any map project, snapshot or template
    still mentions it, it is SOFT-deleted (kind 'deleted': hidden from every list, still resolved
    by `/batch`, image kept) so those maps keep drawing it; otherwise the row, its image (when
    nothing else uses it) and its thumbnails go. Deleting a soft-deleted row re-checks."""
    row = await db.get(EditorAsset, asset_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Editor asset not found")
    if row.source != "custom":
        raise HTTPException(status_code=400, detail="Only your own uploads can be deleted")
    used_by = await _project_references(db, asset_id)
    if used_by > 0:
        if row.kind != DELETED_KIND:
            raw = dict(row.raw_data) if isinstance(row.raw_data, dict) else {}
            raw["deletedKind"] = row.kind
            raw["deletedAt"] = datetime.now(timezone.utc).isoformat()
            row.raw_data = raw
            row.kind = DELETED_KIND
            await db.commit()
        return EditorAssetDeleteResult(id=asset_id, mode="soft", used_by=used_by)
    image_id = row.asset_id
    await db.delete(row)
    await db.commit()
    still_used = (await db.execute(
        select(EditorAsset.id).where(or_(EditorAsset.asset_id == image_id, EditorAsset.colour_mask_asset_id == image_id)).limit(1)
    )).first()
    storage_path = None
    if not still_used:
        asset = await db.get(Asset, image_id)
        if asset is not None and asset.source == "custom":
            storage_path = asset.storage_path
            try:
                await db.delete(asset)
                await db.commit()
            except Exception:  # noqa: BLE001 - referenced elsewhere (a map token?): keep the image
                await db.rollback()
                storage_path = None
    await run_in_threadpool(_remove_files, asset_id, storage_path)
    return EditorAssetDeleteResult(id=asset_id, mode="hard", used_by=0)


def _remove_files(row_id: uuid.UUID, storage_path: Optional[str]) -> None:
    for edge in THUMB_SIZES:
        try:
            os.remove(_thumb_path(row_id, edge))
        except FileNotFoundError:
            pass
    if storage_path:
        try:
            os.remove(_safe(storage_path))
        except FileNotFoundError:
            pass


# ------------------------------------------------------------------------------ community packs

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", ".."))
IMPORT_SCRIPT = os.path.join(REPO_ROOT, "Database", "Maintainance", "scripts", "import_wd_packs.py")


def wonderdraft_assets_root() -> str:
    env = os.environ.get("WW_WONDERDRAFT_ASSETS")
    if env:
        return env
    appdata = os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Roaming")
    return os.path.join(appdata, "Wonderdraft", "assets")


_RESCAN_LOCK = asyncio.Lock()


def _run_import(root: str, prune: bool) -> PackRescanResult:
    args = [sys.executable, IMPORT_SCRIPT, "--root", root, "--assets-dir", os.path.abspath(settings.assets_dir), "--json"]
    if prune:
        args.append("--prune")
    env = dict(os.environ)
    # The script reads the DB settings the server uses (WW_DB_* or Server/.env).
    for key in ("ww_db_host", "ww_db_port", "ww_db_name", "ww_db_user", "ww_db_password"):
        env[key.upper()] = str(getattr(settings, key))
    proc = subprocess.run(args, capture_output=True, text=True, timeout=1800, env=env, cwd=REPO_ROOT)
    out = proc.stdout.strip().splitlines()
    try:
        data = json.loads(out[-1]) if out else {}
    except ValueError:
        data = {}
    if proc.returncode != 0 or not data:
        return PackRescanResult(ok=False, root=root, problems=[(proc.stderr or proc.stdout or "import failed")[-2000:]],
                                log=proc.stdout[-4000:])
    return PackRescanResult(ok=True, log="\n".join(out[:-1])[-4000:], **{k: v for k, v in data.items() if k in PackRescanResult.model_fields and k not in ("ok", "log")})


@router.post("/rescan-packs", response_model=PackRescanResult)
async def rescan_wonderdraft_packs(prune: bool = True):
    """Import every community pack (folder or .zip) in the Wonderdraft assets folder
    (``%APPDATA%\\Wonderdraft\\assets``, or ``WW_WONDERDRAFT_ASSETS``). Idempotent; with ``prune``
    (default) rows of packs or files that are gone are removed. User state (favourites, scale)
    survives a rescan."""
    if _RESCAN_LOCK.locked():
        raise HTTPException(status_code=409, detail="A pack rescan is already running")
    async with _RESCAN_LOCK:
        return await run_in_threadpool(_run_import, wonderdraft_assets_root(), prune)
