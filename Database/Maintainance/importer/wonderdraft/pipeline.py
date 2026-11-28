"""Phase 0A pipeline, steps 1-8 of Plan/05 §4.1 (packing and seeding are deliberately absent).

    index -> verify -> resolve -> decode -> validate -> classify -> tag -> review

Every one of the pack's entries ends up as exactly one manifest row with a status:

    decoded       image entry, PNG written to png/ and validated
    quarantined   image entry that failed to decode or validate (reason given), or md5 mismatch
    non_image     script / scene / shader / font / metadata ... skipped by design (type given)

Re-runnable: raw/ is only rewritten when a file is missing or wrong; png/, quarantine/ and
contact_sheets/ are derived and rebuilt from scratch each run so nothing stale survives.
"""
from __future__ import annotations

import json
import logging
import os
import shutil
import time
from collections import Counter, defaultdict
from typing import Dict, List, Optional

from . import classify as cls
from . import contact_sheets
from . import report as report_mod
from .pck import extract_all
from .resolve import resolve
from .stex import DecodeError, decode_png_file, decode_stex, decode_wonderdraft_image
from .validate import validate_png

log = logging.getLogger("wonderdraft")

DEFAULT_PCK = r"C:\Program Files\Wonderdraft\Wonderdraft.pck"
HERE = os.path.dirname(os.path.abspath(__file__))
MAINT = os.path.normpath(os.path.join(HERE, "..", ".."))
DEFAULT_OUT = os.path.join(MAINT, "assets", "editor", "wonderdraft")

EMBEDDED_SIGS = {b"\x89PNG\r\n\x1a\n": "png", b"RIFF": "riff/webp?", b"GDST": "stex"}


def _rel(path: str) -> str:
    return path[len("res://"):] if path.startswith("res://") else path


def _disk(base: str, rel: str) -> str:
    return os.path.join(base, *rel.split("/"))


def _reset_dir(path: str) -> None:
    if os.path.isdir(path):
        shutil.rmtree(path)
    os.makedirs(path, exist_ok=True)


def _scan_embedded(data: bytes) -> Dict[str, int]:
    found = {}
    for sig, name in EMBEDDED_SIGS.items():
        n = data.count(sig)
        if name == "riff/webp?":
            n = sum(1 for i in _find_all(data, b"RIFF") if data[i + 8:i + 12] == b"WEBP")
            name = "webp"
        if n:
            found[name] = n
    return found


def _find_all(data: bytes, sig: bytes):
    i = data.find(sig)
    while i >= 0:
        yield i
        i = data.find(sig, i + 1)


def run(pck_path: str = DEFAULT_PCK, out_dir: str = DEFAULT_OUT, thumbs: bool = True) -> dict:
    t0 = time.time()
    raw_dir = os.path.join(out_dir, "raw")
    png_dir = os.path.join(out_dir, "png")
    q_dir = os.path.join(out_dir, "quarantine")
    os.makedirs(out_dir, exist_ok=True)
    _setup_log(os.path.join(out_dir, "extract.log"))
    log.info("pack %s -> %s", pck_path, out_dir)

    # ---- 1 index + 2 extract/verify -------------------------------------------------
    header, rows = extract_all(pck_path, raw_dir)
    log.info("index: GDPC format %s, Godot %s, %d entries", header.pack_format, header.version, header.file_count)
    by_path = {r["path"]: r for r in rows}
    md5_bad = [r["path"] for r in rows if not r["md5_ok"]]
    for p in md5_bad:
        log.error("md5 mismatch: %s", p)

    # Per-folder counts: index vs files present on disk under raw/ (catches strays too).
    idx_folders = Counter(_rel(r["path"]).rsplit("/", 1)[0] if "/" in _rel(r["path"]) else "." for r in rows)
    disk_folders: Counter = Counter()
    index_set = {_rel(r["path"]) for r in rows}
    strays = []
    for d, _dirs, files in os.walk(raw_dir):
        for f in files:
            rel = os.path.relpath(os.path.join(d, f), raw_dir).replace(os.sep, "/")
            if rel in index_set:
                disk_folders[rel.rsplit("/", 1)[0] if "/" in rel else "."] += 1
            else:
                strays.append(rel)
    folder_mismatch = {k: (idx_folders[k], disk_folders.get(k, 0))
                       for k in idx_folders if idx_folders[k] != disk_folders.get(k, 0)}
    for s in strays:
        log.warning("stray file in raw/ not in the index: %s", s)

    def read(path: str) -> bytes:
        with open(by_path[path]["raw_path"], "rb") as f:
            return f.read()

    # ---- 3 resolve -------------------------------------------------------------------
    texts = {p: (read(p) if p.endswith((".import", ".remap")) else b"") for p in by_path}
    res = resolve(texts)
    for m in res.missing_targets:
        log.warning("resolve: %s -> %s (%s)", m["from"], m["missing"], m["why"])
    for o in res.orphan_imported:
        log.warning("resolve: %s is claimed by no .import file", o)

    # Symbol-set and 9-patch metadata, by folder.
    set_meta: Dict[str, tuple] = {}
    ninepatch: Dict[str, dict] = {}
    for p in by_path:
        rel = _rel(p)
        if rel.endswith("/.wonderdraft_symbols"):
            try:
                set_meta[rel.rsplit("/", 1)[0]] = cls.set_metadata(read(p).decode("utf-8"))
            except Exception as exc:  # noqa: BLE001
                log.error("symbol metadata %s unreadable: %s", p, exc)
        elif rel.endswith("/.wonderdraft_9patch"):
            try:
                ninepatch[rel.rsplit("/", 1)[0]] = cls.load_lenient_json(read(p).decode("utf-8"))
            except Exception as exc:  # noqa: BLE001
                log.error("9-patch metadata %s unreadable: %s", p, exc)

    # ---- 4 decode + 5 validate + 6/7 classify/tag -------------------------------------
    _reset_dir(png_dir)
    _reset_dir(q_dir)
    manifest: List[dict] = []
    used_targets: Dict[str, str] = {}
    pack_rels = {_rel(p) for p in by_path}

    for r in rows:
        path, rel = r["path"], _rel(r["path"])
        group, desc = cls.entry_type(rel)
        row = {
            "path": path, "size": r["size"], "md5": r["md5"], "md5_ok": r["md5_ok"],
            "entry_type": group, "status": None, "kind": None, "category": None, "set": None,
            "tags": [], "paintable": None, "custom_colours": None, "draw_mode": None,
            "mask_pair": None, "width": None, "height": None, "has_alpha": None,
            "alpha_coverage": None, "decoder": None, "format_flags": None, "mip_levels": None,
            "png": None, "source_path": None, "import_path": None, "reason": None,
            "warnings": [], "symbol_meta": None, "ninepatch_margin": None,
        }
        if not group.startswith("image:"):
            row.update(status="non_image", kind="non_image", category=cls.non_image_category(rel, group),
                       reason=desc)
            if group == "remap":
                rm = res.remaps.get(path)
                row["source_path"], row["remap_target"] = (rm.source, rm.target) if rm else (None, None)
            if group == "import":
                imp = res.imports.get(path)
                if imp:
                    row["source_path"] = imp.source
                    row["import_dest"] = imp.dest
                    row["importer"] = imp.importer
            emb = _scan_embedded(read(path)) if group in ("res", "binary") else {}
            if emb:
                row["embedded_images"] = emb
                row["warnings"].append(f"contains embedded image signatures {emb}")
                log.warning("%s: embedded image signatures %s", path, emb)
            if group == "unknown":
                log.error("unknown entry type: %s", path)
            manifest.append(row)
            continue

        container = group.split(":", 1)[1]
        source_rel = None
        if container == "stex":
            imp = res.by_dest.get(path)
            if imp:
                source_rel = _rel(imp.source)
                row["source_path"], row["import_path"] = imp.source, imp.import_path
                row["import_params"] = imp.params
            else:
                row["warnings"].append("no .import file claims this stex")

        c = cls.classify_image(rel, source_rel)
        folder = (source_rel or rel).rsplit("/", 1)[0]
        stem = os.path.splitext((source_rel or rel).rsplit("/", 1)[-1])[0]
        whole, per_file = set_meta.get(folder, (None, {}))
        meta = per_file.get(stem) or whole
        if meta:
            row["symbol_meta"] = meta
            cls.apply_draw_mode(c, meta.get("draw_mode"))
        elif folder in set_meta:
            row["warnings"].append(f"set metadata has no entry for '{stem}'")
        if folder in ninepatch:
            np_meta = ninepatch[folder].get(stem)
            if np_meta:
                row["ninepatch_margin"] = np_meta.get("margin")
                if np_meta.get("name"):
                    row["display_name"] = np_meta["name"]
            else:
                row["warnings"].append(f"9-patch metadata has no entry for '{stem}'")
        if meta and meta.get("name"):
            row.setdefault("display_name", meta["name"])
        row.update({k: c[k] for k in ("kind", "category", "set", "tags", "paintable", "custom_colours", "draw_mode")})
        partner = cls.mask_partner(rel)
        if partner:
            row["mask_pair"] = "res://" + partner if partner in pack_rels else None
            if not row["mask_pair"]:
                row["warnings"].append(f"no colour-mask partner ({partner} not in pack)")

        # Output path (mirrors the pack; a stex mirrors its *source* path).
        target_rel = os.path.splitext(source_rel or rel)[0] + ".png"
        if container == "png":
            target_rel = rel
        if container == "stex" and source_rel in pack_rels:
            target_rel = os.path.splitext(source_rel)[0] + ".from_stex.png"
        if target_rel in used_targets:
            row["warnings"].append(f"output name collides with {used_targets[target_rel]}")
            target_rel = os.path.splitext(target_rel)[0] + "." + r["md5"][:8] + ".png"
        used_targets[target_rel] = path

        if not r["md5_ok"]:
            _quarantine_raw(q_dir, rel, read(path), "md5 mismatch against the pack table")
            row.update(status="quarantined", reason="md5 mismatch against the pack table")
            manifest.append(row)
            continue

        data = read(path)
        try:
            if container == "stex":
                d = decode_stex(data)
            elif container == "wonderdraft_image":
                d = decode_wonderdraft_image(data)
            else:
                d = decode_png_file(data)
        except DecodeError as exc:
            reason = f"decode failed: {exc}"
            _quarantine_raw(q_dir, rel, data, reason)
            row.update(status="quarantined", reason=reason, decoder=f"{container}:?")
            log.error("QUARANTINE %s: %s", path, reason)
            manifest.append(row)
            continue
        except Exception as exc:  # noqa: BLE001 - decoder bug, still never silent
            reason = f"decoder crashed: {type(exc).__name__}: {exc}"
            _quarantine_raw(q_dir, rel, data, reason)
            row.update(status="quarantined", reason=reason, decoder=f"{container}:?")
            log.exception("QUARANTINE %s", path)
            manifest.append(row)
            continue

        row["decoder"] = d.decoder
        row["mip_levels"] = d.mip_levels
        if d.header is not None:
            row["format_flags"] = d.header.bits()
            row["stex_header"] = {"width": d.header.width, "height": d.header.height,
                                  "texture_flags": d.header.flags,
                                  "data_format": f"0x{d.header.data_format:08x}",
                                  "image_format": d.header.image_format}
        row["warnings"].extend(d.notes)

        out_png = _disk(png_dir, target_rel)
        os.makedirs(os.path.dirname(out_png), exist_ok=True)
        d.image.save(out_png, "PNG", optimize=False)
        v = validate_png(out_png, d.expected_size, d.alpha_expected)
        row.update(width=v["width"], height=v["height"], has_alpha=v["has_alpha"],
                   alpha_coverage=v["alpha_coverage"])
        row["warnings"].extend(v["warnings"])
        if v["ok"]:
            row.update(status="decoded", png=os.path.relpath(out_png, out_dir).replace(os.sep, "/"))
        else:
            reason = "; ".join(v["reasons"])
            qpng = _disk(q_dir, target_rel)
            os.makedirs(os.path.dirname(qpng), exist_ok=True)
            shutil.move(out_png, qpng)
            with open(qpng + ".reason.txt", "w", encoding="utf-8") as f:
                f.write(f"{path}\n{reason}\n")
            row.update(status="quarantined", reason=reason,
                       png=os.path.relpath(qpng, out_dir).replace(os.sep, "/"))
            log.error("QUARANTINE %s: %s", path, reason)
        for w in row["warnings"]:
            log.info("note %s: %s", path, w)
        manifest.append(row)

    # ---- pairing check (sizes of tree <-> mask) --------------------------------------
    by_p = {m["path"]: m for m in manifest}
    for m in manifest:
        if m["kind"] == "stamp" and m["category"] == "trees" and m["mask_pair"]:
            other = by_p[m["mask_pair"]]
            # Finding (2026-11-28): in Wonderdraft 1.1.8.2 every textures/trees file is a
            # byte-identical copy of its sprites/trees partner - not a separate colour mask.
            # Tinting is colorize.shader (desaturate, then multiply/linear-burn with the sample
            # colour) applied to the sprite itself.
            same = m["md5"] == other["md5"]
            m["mask_identical"] = other["mask_identical"] = same
            if same:
                for row in (m, other):
                    if "mask_identical_to_sprite" not in row["tags"]:
                        row["tags"].append("mask_identical_to_sprite")
            if (m["width"], m["height"]) != (other["width"], other["height"]):
                msg = f"mask size {other['width']}x{other['height']} != sprite {m['width']}x{m['height']}"
                m["warnings"].append(msg)
                log.warning("%s: %s", m["path"], msg)

    # ---- stex duplicates of a loose PNG in the pack ----------------------------------
    for m in manifest:
        if m["entry_type"] == "image:stex" and m.get("source_path") in by_p and m["png"]:
            src = by_p[m["source_path"]]
            if src.get("png"):
                same = _same_pixels(os.path.join(out_dir, m["png"]), os.path.join(out_dir, src["png"]))
                m["warnings"].append(f"duplicate of loose pack entry {src['path']}: pixels {'identical' if same else 'differ'}")

    # ---- write manifest, report, contact sheets --------------------------------------
    with open(os.path.join(out_dir, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=1, ensure_ascii=False)
    extra = {
        "pck": pck_path, "pck_size": os.path.getsize(pck_path), "header": header.__dict__,
        "folder_mismatch": folder_mismatch, "strays": strays,
        "folders_checked": len(idx_folders),
        "resolve": {
            "imports": len(res.imports), "remaps": len(res.remaps),
            "stex_resolved": sum(1 for d in res.by_dest if d.endswith(".stex") and d in by_path),
            "missing_targets": res.missing_targets, "orphan_imported": res.orphan_imported,
        },
        "seconds": round(time.time() - t0, 1),
    }
    rep = report_mod.build(manifest, extra)
    report_mod.write(rep, manifest, out_dir)
    if thumbs:
        contact_sheets.build(manifest, out_dir)
    log.info("done in %.1fs", time.time() - t0)
    return rep


def _same_pixels(a: str, b: str) -> bool:
    from PIL import Image, ImageChops
    with Image.open(a) as ia, Image.open(b) as ib:
        if ia.size != ib.size:
            return False
        ia, ib = ia.convert("RGBA"), ib.convert("RGBA")
        return ImageChops.difference(ia, ib).getbbox() is None


def _quarantine_raw(q_dir: str, rel: str, data: bytes, reason: str) -> None:
    out = _disk(q_dir, rel)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "wb") as f:
        f.write(data)
    with open(out + ".reason.txt", "w", encoding="utf-8") as f:
        f.write(reason + "\n")


def _setup_log(path: str) -> None:
    log.setLevel(logging.INFO)
    for h in list(log.handlers):
        log.removeHandler(h)
    fh = logging.FileHandler(path, mode="w", encoding="utf-8")
    fh.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    log.addHandler(fh)
    sh = logging.StreamHandler()
    sh.setLevel(logging.WARNING)
    sh.setFormatter(logging.Formatter("%(levelname)s %(message)s"))
    log.addHandler(sh)
