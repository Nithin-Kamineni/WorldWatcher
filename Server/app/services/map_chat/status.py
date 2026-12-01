"""Is Claude Code usable on this PC right now? (Plan/11 UI9, W23's lower box.)

Finds the CLI, reads its version and ``claude auth status --json``, and turns what a turn's
stream reports into a ``MapChatStatus``. The check result is cached for ``CACHE_S`` (it runs two
processes); ``refresh=True`` re-checks. ``WW_MAP_CHAT_ENABLED=0`` turns the chat off ('disabled').

Finding the CLI on Windows: ``claude`` on PATH is an npm shim (``claude.cmd``); running a .cmd
through Popen goes via cmd.exe and mangles quoting, so the real ``claude.exe`` the shim calls is
resolved instead (``<shim dir>/node_modules/@anthropic-ai/claude-code/bin/claude.exe``), falling
back to ``node <...>/cli.js`` for older packages. ``WW_MAP_CHAT_CLAUDE`` overrides (an exe, or a
.js run with node).
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import List, Optional

from app.services.map_chat.protocol import MapChatStatus

CACHE_S = 30.0

MESSAGES = {
    "ready": "Claude Code is ready.",
    "checking": "Checking Claude Code…",
    "not_installed": "Map chat uses Claude Code on this PC. Install it, run `claude` once and sign in, then press Retry.",
    "not_signed_in": "Claude Code isn't signed in. Run `claude` and log in with your Claude account.",
    "usage_limit": "Your Claude usage limit is reached.",
    "offline": "Claude Code can't reach Claude. Your map is fine; try again when you're online.",
    "stopped": "Claude Code stopped unexpectedly. Your map is fine.",
    "disabled": "Map chat is turned off on this server (WW_MAP_CHAT_ENABLED=0).",
}

_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0


def make_status(state: str, message: Optional[str] = None, **extra) -> MapChatStatus:
    out: MapChatStatus = {"state": state, "message": message or MESSAGES.get(state, state)}
    for k, v in extra.items():
        if v is not None:
            out[k] = v  # type: ignore[literal-required]
    return out


def usage_limit_status(resets_at: Optional[float]) -> MapChatStatus:
    msg = MESSAGES["usage_limit"]
    if resets_at:
        try:
            msg += f" It resets at {datetime.fromtimestamp(float(resets_at)).strftime('%H:%M')}."
        except (OverflowError, OSError, ValueError):
            pass
    return make_status("usage_limit", msg, resetsAt=resets_at)


def enabled() -> bool:
    return os.environ.get("WW_MAP_CHAT_ENABLED", "1").strip().lower() not in ("0", "false", "no", "off")


# ------------------------------------------------------------------ finding the CLI


def _node() -> Optional[str]:
    return shutil.which("node")


def _from_override(value: str) -> Optional[List[str]]:
    p = Path(value)
    if p.suffix.lower() in (".js", ".cjs", ".mjs"):
        node = _node()
        return [node, str(p)] if node and p.exists() else None
    return [str(p)] if p.exists() else None


def find_claude() -> Optional[List[str]]:
    """The argv prefix that runs Claude Code, or None when it isn't installed."""
    override = os.environ.get("WW_MAP_CHAT_CLAUDE", "").strip()
    if override:
        return _from_override(override)
    exe = shutil.which("claude.exe") if sys.platform == "win32" else None
    if exe:
        return [exe]
    shim = shutil.which("claude")
    if shim:
        if sys.platform != "win32" or shim.lower().endswith(".exe"):
            return [shim]
        pkg = Path(shim).parent / "node_modules" / "@anthropic-ai" / "claude-code"
        real = pkg / "bin" / "claude.exe"
        if real.exists():
            return [str(real)]
        cli = pkg / "cli.js"
        node = _node()
        if cli.exists() and node:
            return [node, str(cli)]
    # The native installer's location.
    native = Path.home() / ".local" / "bin" / ("claude.exe" if sys.platform == "win32" else "claude")
    if native.exists():
        return [str(native)]
    return None


def clean_env() -> dict:
    """The environment a Claude Code child gets: never an API key (the chat runs on the DM's Claude
    account, D16), and never the markers of a parent Claude Code session."""
    env = dict(os.environ)
    if os.environ.get("WW_MAP_CHAT_KEEP_API_KEY", "") != "1":
        env.pop("ANTHROPIC_API_KEY", None)
        env.pop("ANTHROPIC_AUTH_TOKEN", None)
    for k in ("CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT"):
        env.pop(k, None)
    return env


def _run(argv: List[str], timeout: float) -> subprocess.CompletedProcess:
    return subprocess.run(
        argv, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
        env=clean_env(), stdin=subprocess.DEVNULL, creationflags=_NO_WINDOW,
    )


# ------------------------------------------------------------------ classification


_OFFLINE = re.compile(r"ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network|connection|offline|fetch failed|getaddrinfo|unable to connect", re.I)
_SIGNED_OUT = re.compile(r"not logged in|please run /login|/login|invalid api key|oauth token|authenticat", re.I)
_LIMIT = re.compile(r"usage limit|limit reached|rate limit|rate_limit|hit your limit|limit will reset|resets? at", re.I)


def classify_error(text: str = "", error_code: Optional[str] = None, rate_limit: Optional[dict] = None) -> Optional[MapChatStatus]:
    """A turn's failure as a status, or None when it isn't a setup problem (a plain error).

    ``error_code`` is an assistant message's ``error`` field ("authentication_failed",
    "rate_limit", ...); ``rate_limit`` the last ``rate_limit_event.rate_limit_info``."""
    code = (error_code or "").lower()
    resets = None
    if rate_limit:
        resets = rate_limit.get("resetsAt") or rate_limit.get("resets_at")
    if rate_limit and str(rate_limit.get("status", "allowed")) not in ("allowed", "allowed_warning"):
        return usage_limit_status(resets)
    if "auth" in code or "billing" in code or (text and _SIGNED_OUT.search(text)):
        return make_status("not_signed_in")
    if "rate_limit" in code or (text and _LIMIT.search(text)):
        return usage_limit_status(resets)
    if text and _OFFLINE.search(text):
        return make_status("offline")
    return None


# ------------------------------------------------------------------ the check, cached

_lock = threading.Lock()
_cache: Optional[tuple] = None  # (time, status)


def note_status(status: MapChatStatus) -> None:
    """A turn learned something (signed out, limit reached): the next status read says so."""
    global _cache
    with _lock:
        prev = _cache[1] if _cache else {}
        merged = dict(status)
        for k in ("version", "authMethod"):
            if k not in merged and prev.get(k):
                merged[k] = prev[k]
        _cache = (time.monotonic(), merged)


def _check() -> MapChatStatus:
    if not enabled():
        return make_status("disabled")
    argv = find_claude()
    if not argv:
        return make_status("not_installed")
    version = None
    try:
        out = _run([*argv, "--version"], 20)
        m = re.search(r"\d+\.\d+\.\d+", out.stdout or "")
        version = m.group(0) if m else (out.stdout or "").strip() or None
    except FileNotFoundError:
        return make_status("not_installed")
    except (subprocess.TimeoutExpired, OSError):
        return make_status("stopped", "Claude Code did not answer `claude --version`.")
    try:
        out = _run([*argv, "auth", "status", "--json"], 25)
    except (subprocess.TimeoutExpired, OSError):
        return make_status("stopped", "Claude Code did not answer `claude auth status`.", version=version)
    info = None
    try:
        info = json.loads(out.stdout or "")
    except ValueError:
        pass
    if not isinstance(info, dict):
        # Older CLIs without `auth status`: assume signed in; a turn will say otherwise.
        return make_status("ready", version=version)
    if not info.get("loggedIn"):
        return make_status("not_signed_in", version=version)
    return make_status("ready", version=version, authMethod=info.get("authMethod"))


def get_status(refresh: bool = False) -> MapChatStatus:
    """Blocking (runs up to two processes): call it from a thread."""
    global _cache
    if not enabled():
        return make_status("disabled")
    with _lock:
        if not refresh and _cache and time.monotonic() - _cache[0] < CACHE_S:
            return dict(_cache[1])  # type: ignore[return-value]
    status = _check()
    with _lock:
        prev = _cache[1] if _cache else None
        # A known usage limit outlives a re-check that cannot see it, until it resets.
        if (
            prev and prev.get("state") == "usage_limit" and status["state"] == "ready"
            and prev.get("resetsAt") and float(prev["resetsAt"]) > time.time()
        ):
            status = {**prev, "version": status.get("version"), "authMethod": status.get("authMethod")}  # type: ignore[assignment]
        _cache = (time.monotonic(), status)
    return dict(status)  # type: ignore[return-value]


def reset_cache() -> None:
    global _cache
    with _lock:
        _cache = None
