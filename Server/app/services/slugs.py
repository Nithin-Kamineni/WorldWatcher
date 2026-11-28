"""Readable URL slugs for worlds, campaigns, maps, notes, articles and session chats (R8).

URLs used to be `/w/<uuid>/c/<uuid>/maps/<uuid>`; with slugs they read
`/w/eboron/c/the-last-war/maps/abandoned-church`. The client still keys everything on
ids - a slug is only the URL spelling, resolved back to the id by the client's route gate
(Client/src/routes/) and, when the client has not loaded the row yet, by
`GET /api/slugs/resolve` (api/routers/slugs.py).

UNIQUENESS SCOPES - a slug only has to be unique where the URL needs it to be:

    worlds          global                      /w/<world>
    campaigns       within world_id             /w/<world>/c/<campaign>
    maps            within campaign_id; the     /w/.../c/<campaign>/maps/<map>
                    library (campaign_id NULL)
                    is one scope of its own
    notes           within campaign_id          /w/.../c/<campaign>/notes/<note>
    session_chats   within campaign_id          /w/.../c/<campaign>/chats/<chat>
    articles        within world_id             /w/<world>/manager/entry/<article>
    map_projects    within world_id             the map editor's project route

enforced by unique indexes (alembic e1b5c8d2a7f3; partial ones on `maps`). The column is
NULLable so rows inserted by raw SQL (the seed scripts, an older backend) still insert; a
NULL slug just means the client falls back to the id in that URL, and the row gets a slug
the next time the ORM writes it.

GENERATION happens in one place: a `before_flush` hook (`install_slug_hooks`), installed
from app/models/__init__.py. Every ORM path that creates or renames one of these rows -
the six routers, "Add to campaign" from the map library, revision Restore - goes through a
flush, so none of them has to remember to call anything. A hook is the right tool here
for the same reason it is the wrong one for revisions.py: a slug must exist for EVERY row,
importer-seeded or not, whereas history must not record the importer.

The pure half (`slugify`, `unique_slug`, `looks_like_uuid`) has no dependencies beyond the
standard library, so the seed scripts and the alembic backfill can import it. Self-test:

    Server/.venv/Scripts/python.exe -m app.services.slugs
"""
from __future__ import annotations

import re
import unicodedata
from typing import Any, Iterable, Optional

#: Long enough for "the-sunless-citadel-of-the-dragon-cult", short enough to read.
SLUG_MAX_LEN = 48

#: Words a slug may never be, because a route already uses that path segment as a literal
#: (`/notes/new`, `/manager/entry/new`). Treated as taken, so a note called "New" gets
#: `new-2`.
RESERVED_SLUGS = frozenset({"new"})

_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)
_NON_ALNUM = re.compile(r"[^a-z0-9]+")


def looks_like_uuid(value: Optional[str]) -> bool:
    """True for a canonical 8-4-4-4-12 UUID - which a URL segment that is NOT a slug is.

    >>> looks_like_uuid("5fd1db5e-d8b8-49c0-8575-475fc8fed87c")
    True
    >>> looks_like_uuid("eboron")
    False
    """
    return bool(value) and bool(_UUID_RE.match(value))


def slugify(name: Optional[str], fallback: str = "item", max_len: int = SLUG_MAX_LEN) -> str:
    """Lowercase ASCII words joined by hyphens, cut at a word boundary under `max_len`.

    Accents fold to their base letter rather than vanish; a name with nothing Latin in it
    at all gets `fallback`, since an empty segment is not a URL.

    >>> slugify("The Last War")
    'the-last-war'
    >>> slugify("  Abandoned   Church!! ")
    'abandoned-church'
    >>> slugify("Élan Vital: Ünïcödé")
    'elan-vital-unicode'
    >>> slugify("Session #12 - The Heist (prep)")
    'session-12-the-heist-prep'
    >>> slugify("", fallback="map")
    'map'
    >>> slugify("龍の城", fallback="note")
    'note'
    >>> slugify("a" * 60)[:5], len(slugify("a" * 60))
    ('aaaaa', 48)
    >>> slugify("the sunless citadel of the dragon cult and the lost mine of phandelver")
    'the-sunless-citadel-of-the-dragon-cult-and-the'
    """
    folded = unicodedata.normalize("NFKD", name or "").encode("ascii", "ignore").decode("ascii")
    slug = _NON_ALNUM.sub("-", folded.lower()).strip("-")
    if len(slug) > max_len:
        cut = slug[:max_len]
        # Prefer ending on a whole word; only fall back to a hard cut for one giant word.
        if slug[max_len] != "-" and "-" in cut:
            cut = cut[: cut.rfind("-")]
        slug = cut.strip("-")
    if not slug:
        slug = fallback
    if looks_like_uuid(slug):
        # A name that IS a uuid would be read back as a legacy id link.
        slug = f"{fallback}-{slug}"[:max_len].strip("-")
    return slug


def unique_slug(base: str, taken: Iterable[str], max_len: int = SLUG_MAX_LEN) -> str:
    """`base` if free, else `base-2`, `base-3`, ... - trimming `base` so the suffix fits.

    >>> unique_slug("abandoned-church", set())
    'abandoned-church'
    >>> unique_slug("abandoned-church", {"abandoned-church", "abandoned-church-2"})
    'abandoned-church-3'
    >>> unique_slug("new", set())
    'new-2'
    >>> s = unique_slug("x" * 48, {"x" * 48}); s.endswith("-2"), len(s)
    (True, 48)
    """
    taken_set = set(taken) | RESERVED_SLUGS
    if base not in taken_set:
        return base
    n = 2
    while True:
        suffix = f"-{n}"
        candidate = f"{base[: max_len - len(suffix)].rstrip('-')}{suffix}"
        if candidate not in taken_set:
            return candidate
        n += 1


# ---------------------------------------------------------------- the tables that carry one

#: table name -> (scope column or None for global, fallback word for an unsluggable name)
SLUG_TABLES: dict[str, tuple[Optional[str], str]] = {
    "worlds": (None, "world"),
    "campaigns": ("world_id", "campaign"),
    "maps": ("campaign_id", "map"),
    "notes": ("campaign_id", "note"),
    "session_chats": ("campaign_id", "chat"),
    "articles": ("world_id", "article"),
    # Map editor projects (b5e2c7a9d4f1), named in the editor's route under its world.
    "map_projects": ("world_id", "map"),
}


def assign_slugs(rows: Iterable[tuple[Any, Any, Optional[str]]], fallback: str) -> dict[Any, str]:
    """Slugs for a batch of `(id, scope, name)` rows, unique per scope, first come first
    served - what the migration backfill and the library seed use. Pass rows oldest first
    so the original keeps the bare slug and later duplicates get the `-2`.

    >>> assign_slugs([(1, "a", "Inn"), (2, "a", "Inn"), (3, "b", "Inn"), (4, None, "")], "note")
    {1: 'inn', 2: 'inn-2', 3: 'inn', 4: 'note'}
    """
    taken: dict[Any, set[str]] = {}
    out: dict[Any, str] = {}
    for row_id, scope, name in rows:
        seen = taken.setdefault(scope, set())
        slug = unique_slug(slugify(name, fallback), seen)
        seen.add(slug)
        out[row_id] = slug
    return out


# ---------------------------------------------------------------- the ORM hook

_installed = False


def install_slug_hooks() -> None:
    """Registers the before_flush hook on every SQLAlchemy Session (the async session runs
    its flush through a sync Session, so this covers it). Idempotent."""
    global _installed
    if _installed:
        return
    from sqlalchemy import event
    from sqlalchemy.orm import Session

    event.listen(Session, "before_flush", _before_flush)
    _installed = True


def _changed(obj: Any, key: str) -> bool:
    from sqlalchemy import inspect as sa_inspect

    hist = sa_inspect(obj).attrs[key].history
    if not hist.added:
        return False
    return list(hist.added) != list(hist.deleted)


def _taken_in_db(session: Any, table: Any, scope_col: Optional[str], scope_val: Any, own_id: Any, base: str) -> set[str]:
    """Slugs already used in this scope that could collide with `base` or `base-N`."""
    from sqlalchemy import select

    stmt = select(table.c.slug).where(table.c.slug.like(f"{base[:40]}%"))
    if own_id is not None:
        stmt = stmt.where(table.c.id != own_id)
    if scope_col is not None:
        col = table.c[scope_col]
        stmt = stmt.where(col.is_(None) if scope_val is None else col == scope_val)
    with session.no_autoflush:
        return {s for (s,) in session.execute(stmt) if s}


def _before_flush(session: Any, flush_context: Any, instances: Any) -> None:
    # Slugs handed out earlier in THIS flush, which the DB query cannot see yet.
    pending: dict[tuple[str, Any], set[str]] = {}
    candidates = [(o, True) for o in session.new] + [(o, False) for o in session.dirty]
    for obj, is_new in candidates:
        table = getattr(obj, "__table__", None)
        spec = SLUG_TABLES.get(getattr(table, "name", None)) if table is not None else None
        if spec is None or "slug" not in table.c:
            continue
        scope_col, fallback = spec
        current = getattr(obj, "slug", None)
        if is_new:
            # A slug the caller supplied (a restored snapshot, a copy) is kept if it is free.
            base = current or slugify(getattr(obj, "name", None), fallback)
        else:
            renamed = _changed(obj, "name")
            moved = scope_col is not None and _changed(obj, scope_col)
            reslugged = _changed(obj, "slug")
            if not (renamed or moved or reslugged or not current):
                continue
            base = slugify(obj.name, fallback) if (renamed or not current) else current
        scope_val = getattr(obj, scope_col) if scope_col else None
        key = (table.name, scope_val)
        own_id = getattr(obj, "id", None)
        taken = _taken_in_db(session, table, scope_col, scope_val, own_id, base) | pending.get(key, set())
        slug = unique_slug(base, taken)
        pending.setdefault(key, set()).add(slug)
        if slug != current:
            obj.slug = slug


def _self_test() -> None:
    import doctest
    import sys

    failures, tests = doctest.testmod(sys.modules[__name__])
    print(f"slugs: {tests} doctests, {failures} failures")
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    _self_test()

__all__ = [
    "SLUG_MAX_LEN",
    "RESERVED_SLUGS",
    "SLUG_TABLES",
    "assign_slugs",
    "install_slug_hooks",
    "looks_like_uuid",
    "slugify",
    "unique_slug",
]
