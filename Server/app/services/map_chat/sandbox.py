"""Running a script Claude wrote (Plan/11 UI10, §5.10b option 4) - the parent side.

``run_python`` starts ``python -I -B -u -X utf8 sandbox_boot.py <workdir> <roots> <script> ...``
with the backend's own interpreter (so numpy and opencv-python are there), cwd = the scratch
folder, a scrubbed environment (SYSTEMROOT / WINDIR, TEMP and TMP inside the folder, PATH = the
interpreter's own folders + System32; no secrets, no ANTHROPIC_*, no database URL), stdin closed,
no console window, and a hard timeout that kills the whole process tree (``cli._kill_tree``).
Output (stdout + stderr merged) is drained in a thread; only the last ~1 MB is kept.

**What kind of sandbox this is - honestly.** It is an IN-PROCESS guard: ``sandbox_boot.py``
installs a ``sys.addaudithook`` hook before the script runs (see that file for the exact rules:
writes only inside the folder, reads only the folder + the Python install + the chat's pictures,
no network, no processes, no ctypes / winreg / _winapi). PEP 578 hooks were made for auditing,
not for containment, and the process runs as the same Windows user as the backend. So:

- It stops what a script does through Python's own I/O (open, os.*, shutil.*, socket, subprocess,
  ctypes, ...) - which is everything an honest generator, or a careless one, would do.
- Native code that does its own file I/O raises no audit event. OpenCV is the one such library in
  this venv; its path functions are wrapped, but a deliberately hostile script can reach the
  unwrapped originals (e.g. through the wrappers' closures) or find another native path out.
- It is not a resource jail: memory and CPU are not capped (only the wall-clock timeout).

That is why every run is ALSO asked first (unless the DM chose "Allow python in this chat"), the
script is shown to the DM before it runs, and Claude can only reach this through the chat. A real
OS jail (AppContainer / a low-integrity token / a container) would be the next step if scripts
from untrusted sources were ever run.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Deque, Iterable, List, Optional

BOOT_SCRIPT = Path(__file__).with_name("sandbox_boot.py")
BLOCK_MARK = "WW-SANDBOX-BLOCKED: "
OUTPUT_KEEP_BYTES = 1024 * 1024
OUTPUT_TAIL_LINES = 40
OUTPUT_TAIL_CHARS = 4000


@dataclass
class SandboxResult:
    exit_code: Optional[int]
    ms: int
    output: str  # the kept tail (up to ~1 MB)
    timed_out: bool = False
    blocked: List[str] = field(default_factory=list)

    def tail(self, lines: int = OUTPUT_TAIL_LINES, chars: int = OUTPUT_TAIL_CHARS) -> str:
        """The last ``lines`` lines, at most ``chars`` characters - what the chat shows."""
        text = "\n".join(self.output.rstrip().splitlines()[-lines:])
        return text[-chars:]


def scrubbed_env(workdir: Path) -> dict:
    tmp = workdir / "_tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    py_dirs = []
    for d in (os.path.dirname(sys.executable), sys.base_prefix, os.path.join(sys.base_prefix, "DLLs"), sys.prefix):
        if d and d not in py_dirs:
            py_dirs.append(d)
    env = {
        "TEMP": str(tmp),
        "TMP": str(tmp),
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONNOUSERSITE": "1",
        "PYTHONIOENCODING": "utf-8",
    }
    if sys.platform == "win32":
        root = os.environ.get("SYSTEMROOT") or os.environ.get("WINDIR") or r"C:\Windows"
        env["SYSTEMROOT"] = root
        env["WINDIR"] = os.environ.get("WINDIR") or root
        py_dirs.append(os.path.join(root, "System32"))
        if os.environ.get("NUMBER_OF_PROCESSORS"):
            env["NUMBER_OF_PROCESSORS"] = os.environ["NUMBER_OF_PROCESSORS"]
    else:
        py_dirs += ["/usr/bin", "/bin"]
    env["PATH"] = os.pathsep.join(py_dirs)
    return env


def run_python(
    workdir: Path,
    script: str,
    args: Iterable[str] = (),
    timeout_s: float = 60,
    read_files: Iterable[Path] = (),
    on_start=None,
) -> SandboxResult:
    """Runs ``python <script> [args]`` inside ``workdir`` under the sandbox. Blocking - call it
    through ``asyncio.to_thread``. ``on_start(proc)`` is called once the process exists (tests
    use it to see whether anything was started at all)."""
    workdir = Path(workdir).resolve()
    roots = json.dumps({"files": [str(Path(f)) for f in read_files]})
    argv = [sys.executable, "-I", "-B", "-u", "-X", "utf8", str(BOOT_SCRIPT), str(workdir), roots, script, *[str(a) for a in args]]
    started = time.monotonic()
    proc = subprocess.Popen(
        argv, cwd=str(workdir), env=scrubbed_env(workdir),
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0,
    )
    if on_start is not None:
        on_start(proc)
    kept: Deque[bytes] = deque()
    size = {"n": 0}
    blocked: List[str] = []

    def drain():
        for raw in proc.stdout:
            line = raw.decode("utf-8", "replace")
            if line.startswith(BLOCK_MARK):
                what = line[len(BLOCK_MARK):].strip()
                if what and what not in blocked:
                    blocked.append(what)
            kept.append(raw)
            size["n"] += len(raw)
            while size["n"] > OUTPUT_KEEP_BYTES and len(kept) > 1:
                size["n"] -= len(kept.popleft())

    reader = threading.Thread(target=drain, daemon=True)
    reader.start()
    timed_out = False
    try:
        code = proc.wait(timeout=timeout_s)
    except subprocess.TimeoutExpired:
        timed_out = True
        from app.services.map_chat.cli import _kill_tree  # noqa: PLC0415 - cli imports tools imports this

        _kill_tree(proc)
        try:
            code = proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            code = None
    reader.join(timeout=5)
    ms = int((time.monotonic() - started) * 1000)
    output = b"".join(kept).decode("utf-8", "replace").replace("\r\n", "\n")
    return SandboxResult(exit_code=None if timed_out else code, ms=ms, output=output, timed_out=timed_out, blocked=blocked)
