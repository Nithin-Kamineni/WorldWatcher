"""What the importer does with a Wonderdraft reference we have no match for (a stamp texture, a
font, a border / frame / path / theme texture).

ONE function decides it, `resolve_missing`, and the default lives in ONE constant,
`DEFAULT_ON_MISSING` - changing the final policy is a one-line change here.

Policies (`on_missing`):

* ``substitute`` (DEFAULT, the lead's call 2026-11-29) - the closest candidate of the same type.
  Stamps are ranked by convert.py's `rank_stamp_candidates` (pack-path name tokens, then WD
  category, then size; ties broken by an integer hash of the WD texture path, so a re-import picks
  the same asset); other references by name similarity (difflib ratio), or by the caller's own
  `chooser`. No usable candidate -> falls back to placeholder (and says so).
* ``placeholder`` - keep the item, honestly marked. A stamp points at a deterministic
  placeholder id (uuid5 of the WD texture path) that is in no catalogue, so the editor draws its
  64 px placeholder box (objects/geometry.ts) where the stamp was, and the import report maps
  that id back to the WD texture. An attribute (font, texture name) keeps the WD value, which
  the client draws with its default.
* ``skip`` - an ITEM (a stamp) is dropped; an ATTRIBUTE (font, texture) falls back to our
  default value. Both are reported.
"""
from __future__ import annotations

import difflib
import re
import uuid
from dataclasses import dataclass
from typing import Any, Callable, Optional, Sequence

ON_MISSING_POLICIES = ("placeholder", "substitute", "skip")
DEFAULT_ON_MISSING = "substitute"

#: Namespace for placeholder stamp ids (uuid5 of the WD texture path).
PLACEHOLDER_NS = uuid.UUID("6f1c7a52-3d0e-4b8a-9a51-0c2f5e8b7d13")


@dataclass
class Resolution:
    #: 'substituted' | 'placeholder' | 'skipped'
    status: str
    #: The value to use (an asset id, a font family, a texture key) or None when skipped.
    value: Optional[Any]
    detail: str


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def closest(name: str, candidates: Sequence[tuple[str, Any]]) -> Optional[tuple[Any, str, float]]:
    """(value, candidate name, score) of the best name match, or None when there are none."""
    best = None
    key = _norm(name)
    for cand_name, value in candidates:
        score = difflib.SequenceMatcher(None, key, _norm(cand_name)).ratio()
        if best is None or score > best[2]:
            best = (value, cand_name, score)
    return best


def placeholder_asset_id(texture: str) -> str:
    return str(uuid.uuid5(PLACEHOLDER_NS, texture))


def resolve_missing(
    policy: str,
    kind: str,
    ref: str,
    candidates: Sequence[tuple[str, Any]] = (),
    *,
    item: bool = False,
    default: Any = None,
    placeholder: Any = None,
    chooser: Optional[Callable[[str], Optional[tuple[Any, str]]]] = None,
) -> Resolution:
    """Decide what replaces the missing `ref` (a WD name or path) of `kind` ('stamp', 'font',
    'border', 'frame', 'path_style', 'water_texture', ...).

    `candidates` = (name, value) pairs of the same type/category, for 'substitute'.
    `item` = the reference IS the thing (a stamp): 'skip' drops it. Otherwise it is an attribute
    and 'skip' uses `default`. `placeholder` = the value 'placeholder' keeps (default: `ref`
    itself; stamps pass their placeholder asset id)."""
    if policy not in ON_MISSING_POLICIES:
        policy = DEFAULT_ON_MISSING
    if policy == "skip":
        if item:
            return Resolution("skipped", None, f"no {kind} matches {ref!r}; dropped (on_missing=skip)")
        return Resolution("skipped", default, f"no {kind} matches {ref!r}; using the default {default!r} (on_missing=skip)")
    if policy == "substitute":
        if chooser is not None:
            picked = chooser(ref)
            if picked is not None:
                value, why = picked
                return Resolution("substituted", value, f"no {kind} matches {ref!r}; substituted {why}")
            keep = ref if placeholder is None else placeholder
            return Resolution("placeholder", keep, f"no {kind} matches {ref!r} and no candidate is close enough to substitute; kept as a placeholder ({keep})")
        hit = closest(ref.rsplit("/", 1)[-1], candidates)
        if hit is not None:
            value, name, score = hit
            return Resolution("substituted", value, f"no {kind} matches {ref!r}; substituted {name!r} (name similarity {score:.2f})")
        # nothing of that type at all: be honest rather than invent something
        keep = ref if placeholder is None else placeholder
        return Resolution("placeholder", keep, f"no {kind} matches {ref!r} and there is nothing of that type to substitute; kept as a placeholder")
    keep = ref if placeholder is None else placeholder
    return Resolution("placeholder", keep, f"no {kind} matches {ref!r}; kept as a placeholder ({keep})")
