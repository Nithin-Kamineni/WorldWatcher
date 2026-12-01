"""The map chat wire contract (Plan/11 UI9, §5.10) - mirror of
Client/src/components/editor/chat/mapChatProtocol.ts. Change one, change both.

The editor talks to the backend over the WebSocket ``/ws/map-chat/{project_id}``. Every message is
a JSON object with a ``type``; the shapes below are TypedDicts for documentation and type checks
only (nothing validates against them at runtime beyond the router's own checks).
"""
from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional, TypedDict

# ------------------------------------------------------------------ status

MapChatStatusState = Literal[
    "ready", "checking", "not_installed", "not_signed_in", "usage_limit", "offline", "stopped", "disabled"
]
STATUS_STATES = ("ready", "checking", "not_installed", "not_signed_in", "usage_limit", "offline", "stopped", "disabled")


class _MapChatStatusBase(TypedDict):
    state: str
    message: str


class MapChatStatus(_MapChatStatusBase, total=False):
    resetsAt: Optional[float]
    version: Optional[str]
    authMethod: Optional[str]


# ------------------------------------------------------------------ data

IMAGE_ROLES = ("sketch", "reference", "mood", "view")
IMAGE_MEDIA_TYPES = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}


class _WireImageBase(TypedDict):
    name: str
    role: str
    mediaType: str
    data: str


class WireImage(_WireImageBase, total=False):
    id: str


class _PlanCommandBase(TypedDict):
    name: str


class PlanCommand(_PlanCommandBase, total=False):
    args: Dict[str, Any]


class _PlanStepBase(TypedDict):
    label: str
    commands: List[PlanCommand]


class PlanStep(_PlanStepBase, total=False):
    note: str


class MapChatPlan(TypedDict):
    planId: str
    title: str
    steps: List[PlanStep]


PLAN_ACTIONS = ("kept", "kept-separate", "discarded")


class PlanOutcome(TypedDict):
    planId: str
    action: str
    steps: List[int]


class StoredImageRef(TypedDict):
    id: str
    name: str
    role: str


class _StoredChatMessageBase(TypedDict):
    role: str  # 'user' | 'assistant'
    text: str
    at: str


class StoredChatMessage(_StoredChatMessageBase, total=False):
    images: List[StoredImageRef]
    plan: MapChatPlan
    outcome: Optional[PlanOutcome]


class ChatSummaryRow(TypedDict):
    id: str
    title: str
    updatedAt: str
    messages: int
    appliedPlans: int


class StoredChat(TypedDict):
    id: str
    projectId: str
    title: str
    messages: List[StoredChatMessage]
    createdAt: str
    updatedAt: str


# ------------------------------------------------------------------ editor -> backend

SCOPES = ("map", "visible", "selection")

CLIENT_TYPES = (
    "hello", "status", "send", "stop", "query_result", "new_chat", "open_chat", "list_chats", "delete_chat", "record",
)

# ------------------------------------------------------------------ backend -> editor

SERVER_TYPES = (
    "status", "chat", "chats", "user_message", "thinking", "assistant_text", "plan", "query", "validate",
    "assistant_message", "turn_error", "turn_done",
)


def ws_path(project_id: str) -> str:
    """Same as the client's ``mapChatWsPath``, with the ``/ws`` prefix."""
    return f"/ws/map-chat/{project_id}"
