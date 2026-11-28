"""Read-only proxy for the two public APIs the Home dashboard's widgets show (checklist
HM7 / F3.6).

Why a proxy at all: hub.docker.com sends no CORS header, so the Docker Hub widget could never
load from a browser; and GitHub answers /releases/latest with a 404 until a release exists.
Fetching server-side fixes the first, and lets the GitHub endpoint fall back to the latest tag
in one round trip for the second.

Deliberately NOT a general-purpose proxy: two fixed upstream hosts, and the owner/repo path
segments are validated against a strict pattern, so this cannot be pointed at an arbitrary URL.
Uses the standard library (urllib in a worker thread) rather than adding an HTTP client
dependency for two GETs. Responses are cached in memory per process - successes for
CACHE_TTL_S, failures for ERROR_TTL_S - which keeps a dashboard reload from spending GitHub's
60-requests-an-hour anonymous rate limit.
"""
from __future__ import annotations

import asyncio
import json
import re
import time
import urllib.error
import urllib.request
from typing import Any

from fastapi import APIRouter, HTTPException

router = APIRouter(prefix="/external", tags=["external"])

TIMEOUT_S = 6.0
CACHE_TTL_S = 600.0
ERROR_TTL_S = 60.0
# Generic client name - GitHub rejects requests without a User-Agent, and nothing about the
# person running this app belongs in one.
USER_AGENT = "WorldWatcher-dashboard"

_SEGMENT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$")

_cache: dict[str, tuple[float, Any]] = {}


class _UpstreamError(Exception):
    def __init__(self, status: int | None, message: str) -> None:
        super().__init__(message)
        self.status = status


def _check_segment(value: str, what: str) -> str:
    if not _SEGMENT.match(value) or ".." in value:
        raise HTTPException(status_code=400, detail=f"Invalid {what}")
    return value


def _get_json_sync(url: str) -> Any:
    request = urllib.request.Request(
        url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"}
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:  # noqa: S310 - fixed hosts
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise _UpstreamError(exc.code, f"upstream responded {exc.code}") from exc
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        raise _UpstreamError(None, f"upstream unreachable: {exc}") from exc


async def _get_json(url: str) -> Any:
    return await asyncio.to_thread(_get_json_sync, url)


async def _cached(key: str, producer) -> Any:
    now = time.monotonic()
    hit = _cache.get(key)
    if hit and hit[0] > now:
        value = hit[1]
        if isinstance(value, HTTPException):
            raise value
        return value
    try:
        value = await producer()
    except HTTPException as exc:
        _cache[key] = (now + ERROR_TTL_S, exc)
        raise
    _cache[key] = (now + CACHE_TTL_S, value)
    return value


@router.get("/dockerhub/{namespace}/{repository}")
async def dockerhub_repository(namespace: str, repository: str) -> dict[str, Any]:
    """Pull/star counts and last-updated time for a public Docker Hub repository."""
    namespace = _check_segment(namespace, "namespace")
    repository = _check_segment(repository, "repository")

    async def produce() -> dict[str, Any]:
        try:
            data = await _get_json(
                f"https://hub.docker.com/v2/repositories/{namespace}/{repository}/"
            )
        except _UpstreamError as exc:
            status = 404 if exc.status == 404 else 502
            raise HTTPException(status_code=status, detail=f"Docker Hub: {exc}") from exc
        return {
            "namespace": namespace,
            "repository": repository,
            "pull_count": int(data.get("pull_count") or 0),
            "star_count": int(data.get("star_count") or 0),
            "last_updated": data.get("last_updated"),
        }

    return await _cached(f"dockerhub:{namespace}/{repository}".lower(), produce)


@router.get("/github/{owner}/{repo}")
async def github_repository(owner: str, repo: str) -> dict[str, Any]:
    """Repo stats plus the latest release - or, when the repo has published no release, its
    latest tag (`latest_tag`), so the widget has something better than a 404 to show."""
    owner = _check_segment(owner, "owner")
    repo = _check_segment(repo, "repository")
    base = f"https://api.github.com/repos/{owner}/{repo}"

    async def produce() -> dict[str, Any]:
        try:
            repo_data = await _get_json(base)
        except _UpstreamError as exc:
            status = 404 if exc.status == 404 else 502
            raise HTTPException(status_code=status, detail=f"GitHub: {exc}") from exc

        release: dict[str, Any] | None = None
        latest_tag: str | None = None
        release_error = False
        try:
            rel = await _get_json(f"{base}/releases/latest")
            release = {
                "tag_name": rel.get("tag_name"),
                "name": rel.get("name"),
                "published_at": rel.get("published_at"),
                "download_count": sum(
                    int(a.get("download_count") or 0) for a in rel.get("assets") or []
                ),
            }
        except _UpstreamError as exc:
            if exc.status == 404:
                # No release yet - expected. Fall back to the newest tag, if any.
                try:
                    tags = await _get_json(f"{base}/tags?per_page=1")
                    if isinstance(tags, list) and tags:
                        latest_tag = tags[0].get("name")
                except _UpstreamError:
                    release_error = True
            else:
                release_error = True

        return {
            "full_name": repo_data.get("full_name") or f"{owner}/{repo}",
            "html_url": repo_data.get("html_url"),
            "stargazers_count": int(repo_data.get("stargazers_count") or 0),
            "forks_count": int(repo_data.get("forks_count") or 0),
            "open_issues_count": int(repo_data.get("open_issues_count") or 0),
            "pushed_at": repo_data.get("pushed_at"),
            "default_branch": repo_data.get("default_branch"),
            "release": release,
            "latest_tag": latest_tag,
            "release_error": release_error,
        }

    return await _cached(f"github:{owner}/{repo}".lower(), produce)
