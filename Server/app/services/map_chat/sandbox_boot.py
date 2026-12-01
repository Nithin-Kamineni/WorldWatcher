"""The map chat sandbox's boot script (Plan/11 UI10) - STDLIB-ONLY, run as its own process:

    python -I -B -u -X utf8 sandbox_boot.py <workdir> <roots json> <script> [args...]

It pre-imports the libraries a generator uses (numpy, cv2, Pillow when installed - their import
needs ctypes and os.add_dll_directory, which the hook refuses afterwards), installs an audit hook
(``sys.addaudithook``) and runs the script with ``runpy.run_path(script, run_name='__main__')``.

The hook refuses (``PermissionError('WW sandbox: ...')``):
  - writing / creating / deleting / renaming / chmod-ing anything outside <workdir>;
  - reading or listing anything outside <workdir>, the Python install (stdlib, venv,
    site-packages) and the extra files named in <roots json> (the chat's pictures);
  - sockets, processes (subprocess, os.system / exec / spawn / startfile / kill, _winapi),
    ctypes, winreg, urllib, webbrowser, links, gc introspection and new audit hooks.
OpenCV reads and writes files in C++ (no audit event), so its path functions are wrapped with
the same checks, and the ones that can reach a network or a device (VideoCapture, VideoWriter)
are refused. Every refusal is printed at once as ``WW-SANDBOX-BLOCKED: <what>`` on stderr (and
repeated once at exit), so a script that swallows the error is still reported.

This is an IN-PROCESS guard, not an OS jail - see sandbox.py for what that means.
"""
import atexit
import json
import os
import runpy
import sys

_WRITE_FLAGS = os.O_WRONLY | os.O_RDWR | os.O_APPEND | os.O_CREAT | os.O_TRUNC | getattr(os, "O_EXCL", 0)
_BLOCKED = []
_REPORTED = set()


def _norm(p):
    return os.path.normcase(os.path.realpath(p))


def main():
    if len(sys.argv) < 4:
        sys.stderr.write("usage: sandbox_boot.py <workdir> <roots json> <script> [args...]\n")
        return 2
    workdir = _norm(sys.argv[1])
    try:
        roots = json.loads(sys.argv[2])
    except ValueError:
        roots = {}
    script = sys.argv[3]
    args = sys.argv[4:]
    os.chdir(workdir)

    # ---- pre-imports (before the hook: their DLL loading uses ctypes / add_dll_directory)
    for mod in ("numpy", "numpy.random", "numpy.linalg", "numpy.fft", "cv2", "PIL.Image", "PIL.PngImagePlugin"):
        try:
            __import__(mod)
        except Exception:  # noqa: BLE001 - optional (Pillow may be missing)
            pass

    # ---- what may be read
    read_roots = {workdir}
    import site  # noqa: PLC0415
    import sysconfig  # noqa: PLC0415

    cands = [sys.prefix, sys.base_prefix, sys.exec_prefix, os.path.dirname(sys.executable)]
    cands += list(sysconfig.get_paths().values())
    try:
        cands += site.getsitepackages()
    except Exception:  # noqa: BLE001
        pass
    cands += [p for p in sys.path if p]
    for c in cands:
        if c and os.path.isdir(c):
            read_roots.add(_norm(c))
    for r in roots.get("read") or []:
        if isinstance(r, str) and os.path.isdir(r):
            read_roots.add(_norm(r))
    read_files = {_norm(__file__)}
    for f in roots.get("files") or []:
        if isinstance(f, str):
            read_files.add(_norm(f))
    devnull = {_norm(os.devnull), os.path.normcase(os.devnull)}
    read_roots = tuple(sorted(read_roots))

    def inside(path, root):
        return path == root or path.startswith(root.rstrip("\\/") + os.sep)

    def as_path(p):
        if isinstance(p, int) or p is None:
            return None
        try:
            p = os.fsdecode(os.fspath(p))
        except TypeError:
            return None
        return _norm(p)

    def deny(what):
        msg = f"WW sandbox: {what}"
        if what not in _REPORTED:
            _REPORTED.add(what)
            _BLOCKED.append(what)
            try:
                sys.stderr.write(f"WW-SANDBOX-BLOCKED: {what}\n")
                sys.stderr.flush()
            except Exception:  # noqa: BLE001
                pass
        raise PermissionError(msg)

    def check_write(p, event):
        path = as_path(p)
        if path is None or path in devnull:
            return
        if path == workdir or not inside(path, workdir):
            deny(f"{event} outside the scratch folder: {os.fspath(p) if not isinstance(p, bytes) else os.fsdecode(p)}")

    def check_read(p, event):
        path = as_path(p)
        if path is None or path in devnull or path in read_files:
            return
        for r in read_roots:
            if inside(path, r):
                return
        deny(f"{event} outside the scratch folder: {os.fspath(p) if not isinstance(p, bytes) else os.fsdecode(p)}")

    always = (
        "socket.", "subprocess.", "os.system", "os.exec", "os.spawn", "os.posix_spawn", "os.startfile",
        "os.kill", "os.fork", "os.forkpty", "os.symlink", "os.link", "ctypes.", "winreg.", "urllib.",
        "webbrowser.", "sys.remote_exec", "_winapi.", "msvcrt.", "os.add_dll_directory",
        "gc.get_referrers", "gc.get_referents", "gc.get_objects", "sys.addaudithook", "ftplib.",
        "smtplib.", "poplib.", "imaplib.", "nntplib.", "telnetlib.", "http.client.", "_ssl.", "ssl.",
        "pdb.", "sys.setprofile", "sys.settrace", "os.chown", "os.setxattr", "os.removexattr",
        "multiprocessing.", "_posixsubprocess.",
    )

    def hook(event, a):
        if event == "open":
            path, mode, flags = (list(a) + [None, None, None])[:3]
            writing = False
            if isinstance(mode, str) and any(ch in mode for ch in "wax+"):
                writing = True
            if isinstance(flags, int) and flags & _WRITE_FLAGS:
                writing = True
            if writing:
                check_write(path, "write")
            else:
                check_read(path, "read")
            return
        if event in ("os.listdir", "os.scandir", "glob.glob"):
            p = a[0] if a else "."
            check_read("." if p is None else p, "listing")
            return
        if event in ("os.remove", "os.rmdir", "os.mkdir", "os.chmod", "os.truncate", "os.utime", "os.chflags",
                     "os.lchflags", "shutil.rmtree", "shutil.chown"):
            if a:
                check_write(a[0], event)
            return
        if event in ("os.rename", "shutil.move", "shutil.copytree", "shutil.copyfile", "shutil.copymode",
                     "shutil.copystat"):
            if len(a) >= 2:
                if event in ("os.rename", "shutil.move"):
                    check_write(a[0], event)
                else:
                    check_read(a[0], event)
                check_write(a[1], event)
            return
        if event == "shutil.make_archive":
            if a:
                check_write(a[0], event)
            return
        if event == "shutil.unpack_archive":
            if len(a) >= 2:
                check_read(a[0], event)
                check_write(a[1] if a[1] is not None else ".", event)
            return
        for prefix in always:
            if event == prefix or event.startswith(prefix):
                deny(event)

    # ---- OpenCV does its own file I/O in C++: wrap its path functions.
    cv2 = sys.modules.get("cv2")
    if cv2 is not None:
        def wrap(fn, kind, label):
            def guarded(*fa, **kw):
                target = fa[0] if fa else kw.get("filename")
                if kind == "write":
                    check_write(target, label)
                elif kind == "read":
                    check_read(target, label)
                else:
                    deny(label)
                return fn(*fa, **kw)

            guarded.__name__ = getattr(fn, "__name__", label)
            guarded.__doc__ = getattr(fn, "__doc__", None)
            return guarded

        table = {
            "imwrite": "write", "imwritemulti": "write", "imwriteanimation": "write", "imwritewithmetadata": "write",
            "imread": "read", "imreadmulti": "read", "imcount": "read", "imreadanimation": "read",
            "haveImageReader": "read", "haveImageWriter": "skip", "imreadwithmetadata": "read",
            "CascadeClassifier": "read", "VideoCapture": "deny", "VideoWriter": "deny",
        }
        for name, kind in table.items():
            fn = getattr(cv2, name, None)
            if fn is not None and kind != "skip":
                setattr(cv2, name, wrap(fn, kind, f"cv2.{name}"))
        fs = getattr(cv2, "FileStorage", None)
        if fs is not None:
            def file_storage(*fa, **kw):
                if fa:
                    flags = fa[1] if len(fa) > 1 else kw.get("flags", 0)
                    if isinstance(flags, int) and flags & 3:  # WRITE / APPEND
                        check_write(fa[0], "cv2.FileStorage")
                    elif not (isinstance(flags, int) and flags & 4):  # not MEMORY
                        check_read(fa[0], "cv2.FileStorage")
                return fs(*fa, **kw)

            cv2.FileStorage = file_storage
        dnn = getattr(cv2, "dnn", None)
        if dnn is not None:
            for name in dir(dnn):
                if name.startswith("readNet") or name.startswith("readTensor") or name.startswith("readTorch"):
                    setattr(dnn, name, wrap(getattr(dnn, name), "read", f"cv2.dnn.{name}"))

    def report():
        if _BLOCKED:
            try:
                sys.stderr.write(f"WW-SANDBOX-BLOCKED: {_BLOCKED[0]}\n")
                sys.stderr.flush()
            except Exception:  # noqa: BLE001
                pass

    atexit.register(report)
    script_path = os.path.join(workdir, script)
    sys.argv = [script_path, *args]
    sys.path.insert(0, workdir)
    sys.addaudithook(hook)
    try:
        runpy.run_path(script_path, run_name="__main__")
    except SystemExit as exc:
        code = exc.code
        if code is None:
            return 0
        if isinstance(code, int):
            return code
        sys.stderr.write(f"{code}\n")
        return 1
    except BaseException:  # noqa: BLE001 - the script crashed: its traceback, then a non-zero exit
        import traceback  # noqa: PLC0415

        traceback.print_exc()
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
