"""Backlinks: everything whose rich-text body @-mentions a given article (F2.4).

A mention is written two ways, and both are matched:

* rich text (TipTap's EntityRefNode, and what bbcodeToHtml renders) -
  ``<span class="ww-ref" data-ref-type="npc" data-ref-id="<uuid>">Label</span>``
* legacy BBCode bodies not yet re-saved through the editor - ``[ref type="npc" id="<uuid>"]Label[/ref]``

An article is reachable two ways too: directly (place articles are mentioned as ``place`` with
the ARTICLE's id), and through the entity it documents (an article linked to an NPC is what an
``npc`` mention of that NPC is about). So the targets are (place, article.id) plus the linked
entity's mention type, when it has one.

Server-side rather than client-side because the sources are not all in memory anywhere: notes
and session chats are campaign-scoped and loaded lazily per campaign, and a world can have
several campaigns. The SQL is a coarse LIKE on the uuid (a uuid will not appear by accident),
which keeps the scan to the handful of rows that can match; the regexes below then decide
whether it really is a mention of the right type. No index, no migration - the tables are small
and this runs once per article page view.
"""

import html
import re
import uuid
from typing import Any, Optional

from sqlalchemy import String, cast, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Article, Bastion, Campaign, Creature, Faction, Item, Note, Quest, SessionChat, Spell

# Which mention type, if any, points at the entity an article documents. Items, quests and
# bastions are not mentionable, so an article linked to one is only reachable as a place.
_LINKED_REF_TYPES: dict[str, tuple[str, ...]] = {
    "npc": ("npc", "creature"),
    "creature": ("npc", "creature"),
    "spell": ("spell",),
    "faction": ("faction",),
}

_SPAN_RE = re.compile(r"<span\b[^>]*\bdata-ref-id=\"(?P<id>[0-9a-fA-F-]{36})\"[^>]*>(?P<label>.*?)</span>", re.S)
_SPAN_TYPE_RE = re.compile(r"\bdata-ref-type=\"(?P<type>[a-z_]+)\"")
_BBCODE_RE = re.compile(r"\[ref type=\"(?P<type>[a-z_]+)\" id=\"(?P<id>[0-9a-fA-F-]{36})\"\](?P<label>.*?)\[/ref\]", re.S)
_TAG_RE = re.compile(r"<[^>]+>")
# Any remaining BBCode tag in a legacy body - [b], [/list], [h2], [url=...] - for snippets only.
_BBCODE_TAG_RE = re.compile(r"\[/?[a-z0-9*]+(?:=[^\]]*)?(?: [^\]]*)?\]", re.I)

_SNIPPET_RADIUS = 70


def targets_for(article: Article) -> set[tuple[str, str]]:
    targets = {("place", str(article.id))}
    if article.linked_entity_id and article.linked_entity_type in _LINKED_REF_TYPES:
        for ref_type in _LINKED_REF_TYPES[article.linked_entity_type]:
            targets.add((ref_type, str(article.linked_entity_id)))
    return targets


def _find_mention(text: str, targets: set[tuple[str, str]]) -> Optional[str]:
    """The label of the first mention of any target in `text`, or None."""
    if not text:
        return None
    for match in _SPAN_RE.finditer(text):
        type_match = _SPAN_TYPE_RE.search(match.group(0))
        if type_match and (type_match.group("type"), match.group("id").lower()) in targets:
            return _TAG_RE.sub("", match.group("label"))
    for match in _BBCODE_RE.finditer(text):
        if (match.group("type"), match.group("id").lower()) in targets:
            return match.group("label")
    return None


def _snippet(text: str, label: str) -> str:
    plain = _BBCODE_RE.sub(lambda m: m.group("label"), text)
    plain = html.unescape(_BBCODE_TAG_RE.sub(" ", _TAG_RE.sub(" ", plain)))
    plain = re.sub(r"\s+", " ", plain).strip()
    at = plain.find(label) if label else -1
    if at < 0:
        return plain[: _SNIPPET_RADIUS * 2] + ("…" if len(plain) > _SNIPPET_RADIUS * 2 else "")
    start = max(0, at - _SNIPPET_RADIUS)
    end = min(len(plain), at + len(label) + _SNIPPET_RADIUS)
    return ("…" if start > 0 else "") + plain[start:end] + ("…" if end < len(plain) else "")


def _canvas_texts(value: Any) -> list[str]:
    """Every string inside a canvas document - whiteboard items and tree nodes keep their text
    in differently named fields, and this does not need to know which."""
    out: list[str] = []
    if isinstance(value, str):
        out.append(value)
    elif isinstance(value, dict):
        for v in value.values():
            out.extend(_canvas_texts(v))
    elif isinstance(value, list):
        for v in value:
            out.extend(_canvas_texts(v))
    return out


async def find_backlinks(db: AsyncSession, article: Article) -> list[dict[str, Any]]:
    targets = targets_for(article)
    ids = sorted({target_id for _, target_id in targets})
    hits: list[dict[str, Any]] = []

    def like_any(column):
        return or_(*[column.ilike(f"%{target_id}%") for target_id in ids])

    # Other articles in the same world (an article mentioning itself is not a backlink).
    rows = (
        await db.execute(
            select(Article).where(
                Article.world_id == article.world_id,
                Article.id != article.id,
                like_any(Article.body) | like_any(cast(Article.field_values, String)),
            )
        )
    ).scalars().all()
    for row in rows:
        texts = [row.body or ""] + _canvas_texts(row.field_values)
        for text in texts:
            label = _find_mention(text, targets)
            if label is not None:
                hits.append({"kind": "article", "id": row.id, "name": row.name, "category": row.category,
                             "campaign_id": None, "snippet": _snippet(text, label), "updated_at": row.updated_at})
                break

    campaign_ids = select(Campaign.id).where(Campaign.world_id == article.world_id)

    notes = (
        await db.execute(
            select(Note).where(
                Note.campaign_id.in_(campaign_ids),
                like_any(Note.body) | like_any(cast(Note.canvas, String)),
            )
        )
    ).scalars().all()
    for note in notes:
        texts = [note.body or ""] + _canvas_texts(note.canvas)
        for text in texts:
            label = _find_mention(text, targets)
            if label is not None:
                hits.append({"kind": "note", "id": note.id, "name": note.name, "category": note.doc_type,
                             "campaign_id": note.campaign_id, "snippet": _snippet(text, label),
                             "updated_at": note.updated_at})
                break

    chats = (
        await db.execute(
            select(SessionChat).where(
                SessionChat.campaign_id.in_(campaign_ids),
                like_any(cast(SessionChat.messages, String)),
            )
        )
    ).scalars().all()
    for chat in chats:
        messages = chat.messages if isinstance(chat.messages, list) else []
        mentioning = [
            (m, label)
            for m in messages
            if isinstance(m, dict)
            for label in [_find_mention(str(m.get("text") or ""), targets)]
            if label is not None
        ]
        if mentioning:
            message, label = mentioning[-1]
            hits.append({"kind": "chat", "id": chat.id, "name": chat.name, "category": None,
                         "campaign_id": chat.campaign_id,
                         "snippet": _snippet(str(message.get("text") or ""), label),
                         "count": len(mentioning), "updated_at": chat.updated_at})

    hits.sort(key=lambda h: h["updated_at"], reverse=True)
    return hits

def _all_mentions(text: str) -> set[tuple[str, str]]:
    found: set[tuple[str, str]] = set()
    if not text:
        return found
    for match in _SPAN_RE.finditer(text):
        type_match = _SPAN_TYPE_RE.search(match.group(0))
        if type_match:
            found.add((type_match.group("type"), match.group("id").lower()))
    for match in _BBCODE_RE.finditer(text):
        found.add((match.group("type"), match.group("id").lower()))
    return found


_ENTITY_MODELS = {
    "npc": Creature,
    "creature": Creature,
    "spell": Spell,
    "item": Item,
    "faction": Faction,
    "quest": Quest,
    "bastion": Bastion,
}


async def needs_attention(db: AsyncSession, world_id: uuid.UUID) -> dict[str, list[uuid.UUID]]:
    """The World Manager Overview's server-side "Needs attention" signals (OVW5) - the two that
    need data the client does not hold:

    * `unreferenced` - articles nothing mentions: no article, note or session chat in the world
      @-mentions them, as a place or through their linked entity. One pass over every mention
      in the world instead of one backlinks query per article.
    * `dangling_links` - articles whose linked NPC / creature / spell / item / faction / quest /
      bastion no longer exists (F2.6: deleted before unlink-on-delete).
    """
    articles = (await db.execute(select(Article).where(Article.world_id == world_id))).scalars().all()
    campaign_ids = select(Campaign.id).where(Campaign.world_id == world_id)

    mentioned: set[tuple[str, str]] = set()
    # Mentions an article makes of itself do not count, so collect per-article first.
    self_mentions: dict[uuid.UUID, set[tuple[str, str]]] = {}
    for article in articles:
        found: set[tuple[str, str]] = set()
        for text in [article.body or ""] + _canvas_texts(article.field_values):
            found |= _all_mentions(text)
        self_mentions[article.id] = found

    notes = (
        await db.execute(
            select(Note.body, Note.canvas).where(
                Note.campaign_id.in_(campaign_ids),
                Note.body.ilike("%ref%") | cast(Note.canvas, String).ilike("%ref%"),
            )
        )
    ).all()
    for body, canvas in notes:
        for text in [body or ""] + _canvas_texts(canvas):
            mentioned |= _all_mentions(text)
    chats = (
        await db.execute(
            select(SessionChat.messages).where(
                SessionChat.campaign_id.in_(campaign_ids), cast(SessionChat.messages, String).ilike("%ref%")
            )
        )
    ).scalars().all()
    for messages in chats:
        for message in messages if isinstance(messages, list) else []:
            if isinstance(message, dict):
                mentioned |= _all_mentions(str(message.get("text") or ""))

    # How many articles mention each target, so "mentioned by an article other than itself"
    # is a subtraction rather than a re-scan per article.
    article_mention_counts: dict[tuple[str, str], int] = {}
    for found in self_mentions.values():
        for target in found:
            article_mention_counts[target] = article_mention_counts.get(target, 0) + 1

    unreferenced: list[uuid.UUID] = []
    for article in articles:
        own = self_mentions[article.id]
        referenced = any(
            target in mentioned or article_mention_counts.get(target, 0) - (1 if target in own else 0) > 0
            for target in targets_for(article)
        )
        if not referenced:
            unreferenced.append(article.id)

    dangling: list[uuid.UUID] = []
    by_type: dict[str, list[Article]] = {}
    for article in articles:
        if article.linked_entity_id and article.linked_entity_type in _ENTITY_MODELS:
            by_type.setdefault(article.linked_entity_type, []).append(article)
    for entity_type, linked in by_type.items():
        model = _ENTITY_MODELS[entity_type]
        ids = {a.linked_entity_id for a in linked}
        existing = set((await db.execute(select(model.id).where(model.id.in_(ids)))).scalars().all())
        dangling.extend(a.id for a in linked if a.linked_entity_id not in existing)

    return {"unreferenced": unreferenced, "dangling_links": dangling}
