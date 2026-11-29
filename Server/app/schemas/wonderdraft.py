"""Wonderdraft import shapes (map editor Phase 8, Q6)."""
from typing import Any, Literal, Optional

from pydantic import BaseModel


class WonderdraftMapFile(BaseModel):
    """One `.wonderdraft_map` in Wonderdraft's own maps folder (or its backup folder)."""
    path: str
    name: str
    folder: Literal["maps", "backup"]
    size_bytes: int
    modified: str
    width: Optional[int] = None
    height: Optional[int] = None


class WonderdraftImportCreated(BaseModel):
    job_id: str


class WonderdraftImportJob(BaseModel):
    id: str
    state: Literal["running", "done", "error"]
    phase: str
    progress: float
    message: str
    project_id: Optional[str] = None
    #: `document.raw.wonderdraft` of the new project (when done).
    report: Optional[dict[str, Any]] = None
    error: Optional[str] = None
