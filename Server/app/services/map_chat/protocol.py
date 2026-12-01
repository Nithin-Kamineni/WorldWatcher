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


class MapChatOptions(TypedDict):
    """UI10: per-chat switches. generators = Claude may write and run its own Python scripts in the
    chat's scratch folder (every run asked first unless allowPython)."""
    generators: bool
    allowPython: bool


DEFAULT_CHAT_OPTIONS: MapChatOptions = {"generators": False, "allowPython": False}


class ScriptOutput(TypedDict):
    name: str
    url: str  # /api/map-chat/masks/<chat>/<file>
    width: int
    height: int


ScriptRunStatus = Literal["asking", "running", "ok", "failed", "denied", "timeout", "blocked"]
SCRIPT_RUN_STATUSES = ("asking", "running", "ok", "failed", "denied", "timeout", "blocked")


class _ScriptRunBase(TypedDict):
    runId: str
    script: str
    command: str
    status: str


class ScriptRun(_ScriptRunBase, total=False):
    exitCode: Optional[int]
    ms: int
    output: str  # last ~40 lines of stdout + stderr, <= 4000 chars
    outputs: List[ScriptOutput]
    generator: str  # a saved generator's slug (no Allow / Deny is asked for those)
    blocked: str  # what the sandbox refused


class SavedGenerator(TypedDict):
    slug: str
    name: str
    description: str
    script: str
    files: List[str]  # the entry script first
    createdAt: str


PERMISSION_DECISIONS = ("allow", "deny", "allow-always")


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
    runs: List[ScriptRun]  # assistant (UI10): the scripts run during this turn, in order
    outcome: Optional[PlanOutcome]


class ChatSummaryRow(TypedDict):
    id: str
    title: str
    updatedAt: str
    messages: int
    appliedPlans: int


class _StoredChatBase(TypedDict):
    id: str
    projectId: str
    title: str
    messages: List[StoredChatMessage]
    createdAt: str
    updatedAt: str


class StoredChat(_StoredChatBase, total=False):
    options: MapChatOptions  # UI10 (absent = DEFAULT_CHAT_OPTIONS)


# ------------------------------------------------------------------ editor -> backend

SCOPES = ("map", "visible", "selection")

CLIENT_TYPES = (
    "hello", "status", "send", "stop", "query_result", "new_chat", "open_chat", "list_chats", "delete_chat", "record",
    "set_options",  # UI10 {chatId, options: Partial<MapChatOptions>}
)

# ------------------------------------------------------------------ backend -> editor

SERVER_TYPES = (
    "status", "chat", "chats", "user_message", "thinking", "assistant_text", "plan", "query", "validate",
    "assistant_message", "turn_error", "turn_done",
    # UI10: permission {requestId, chatId, run, code, codeTruncated} (answered by query_result
    # {result: {decision}}, 300 s = denied), script_run {chatId, run}, options {chatId, options}.
    "permission", "script_run", "options",
)


def ws_path(project_id: str) -> str:
    """Same as the client's ``mapChatWsPath``, with the ``/ws`` prefix."""
    return f"/ws/map-chat/{project_id}"
