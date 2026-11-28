"""Step 8 (part): report.json + report.md - the accounting for every pack entry."""
from __future__ import annotations

import json
import os
import re
from collections import Counter, defaultdict
from typing import List


def _norm_warning(w: str) -> str:
    """Collapse numbers/names so warnings group: 'mask size 12x3 != ...' -> 'mask size NxN != ...'."""
    w = re.sub(r"'[^']*'", "'…'", w)
    w = re.sub(r"res://\S+", "res://…", w)
    w = re.sub(r"\{[^}]*\}", "{…}", w)
    return re.sub(r"\d+(\.\d+)?", "N", w)


def build(manifest: List[dict], extra: dict) -> dict:
    n = len(manifest)
    status = Counter(m["status"] for m in manifest)
    extracted = sum(1 for m in manifest if m["md5_ok"])  # written and re-read with the table's md5
    images = [m for m in manifest if m["entry_type"].startswith("image:")]
    decoded = [m for m in manifest if m["status"] == "decoded"]

    def flag_key(m):
        f = m.get("decoder") or "?"
        if m.get("mip_levels") and m["mip_levels"] > 1:
            f += f" (mipmapped, {m['mip_levels']} levels, level 0 kept)"
        return f

    per_format = Counter(flag_key(m) for m in decoded)
    per_container = Counter(m["entry_type"] for m in images)
    non_image = Counter(m["entry_type"] for m in manifest if m["status"] == "non_image")
    non_image_desc = {}
    for m in manifest:
        if m["status"] == "non_image":
            non_image_desc[m["entry_type"]] = m["reason"]
    quarantined = [{"path": m["path"], "reason": m["reason"], "category": m["category"]}
                   for m in manifest if m["status"] == "quarantined"]

    cats = defaultdict(Counter)
    for m in manifest:
        c = cats[m["category"] or "?"]
        c["indexed"] += 1
        c["extracted"] += 1 if m["md5_ok"] else 0
        c[m["status"]] += 1
        c["image_entries"] += 1 if m["entry_type"].startswith("image:") else 0
    categories = {k: dict(v) for k, v in sorted(cats.items(), key=lambda kv: (-kv[1]["image_entries"], kv[0]))}

    trees = [m for m in manifest if m["kind"] == "stamp" and m["category"] == "trees"]
    masks = [m for m in manifest if m["kind"] == "colour_mask"]
    pairing = {
        "tree_sprites": len(trees), "colour_masks": len(masks),
        "paired": sum(1 for m in trees if m["mask_pair"]),
        "unpaired_sprites": [m["path"] for m in trees if not m["mask_pair"]],
        "unpaired_masks": [m["path"] for m in masks if not m["mask_pair"]],
        "size_mismatch": [m["path"] for m in trees if any(w.startswith("mask size") for w in m["warnings"])],
        "byte_identical": sum(1 for m in trees if m.get("mask_identical")),
    }

    flags = {
        "paintable": sum(1 for m in images if m["paintable"]),
        "custom_colours": sum(1 for m in images if m["custom_colours"]),
        "draw_mode": dict(Counter(m["draw_mode"] or "(none)" for m in images)),
        "kinds": dict(Counter(m["kind"] for m in images)),
    }
    by_md5 = defaultdict(list)
    for m in images:
        if m["kind"] != "colour_mask":  # tree masks are reported under pairing
            by_md5[m["md5"]].append(m["path"])
    duplicates = [paths for paths in by_md5.values() if len(paths) > 1]
    warnings = Counter(_norm_warning(w) for m in manifest for w in m["warnings"])
    sum_check = status["decoded"] + status["quarantined"] + status["non_image"]

    return {
        "totals": {
            "indexed": n, "extracted": extracted, "md5_ok": sum(1 for m in manifest if m["md5_ok"]),
            "md5_mismatch": sum(1 for m in manifest if not m["md5_ok"]),
            "image_entries": len(images), "decoded": status["decoded"],
            "quarantined": status["quarantined"], "non_image": status["non_image"],
            "sum_decoded_quarantined_non_image": sum_check, "sums_to_indexed": sum_check == n,
            "unexplained_image_entries": sum(1 for m in images if m["status"] not in ("decoded", "quarantined")
                                             or (m["status"] == "quarantined" and not m["reason"])),
        },
        "image_containers": dict(per_container),
        "decoded_per_format": dict(per_format),
        "non_image_by_type": {k: {"count": v, "type": non_image_desc[k]} for k, v in non_image.most_common()},
        "quarantined": quarantined,
        "categories": categories,
        "pairing": pairing,
        "flags": flags,
        "duplicate_image_bytes": duplicates,
        "warnings_by_type": dict(warnings.most_common()),
        **extra,
    }


def _table(headers, rows) -> str:
    out = ["| " + " | ".join(headers) + " |", "|" + "|".join("---" for _ in headers) + "|"]
    out += ["| " + " | ".join(str(c) for c in r) + " |" for r in rows]
    return "\n".join(out)


def write(rep: dict, manifest: List[dict], out_dir: str) -> None:
    with open(os.path.join(out_dir, "report.json"), "w", encoding="utf-8") as f:
        json.dump(rep, f, indent=1, ensure_ascii=False)
    t = rep["totals"]
    L = ["# Wonderdraft asset extraction report (Phase 0A, steps 1-8)", ""]
    L.append(f"Pack: `{rep['pck']}` ({rep['pck_size']:,} bytes), GDPC format {rep['header']['pack_format']}, "
             f"Godot {rep['header']['version']}. Run took {rep['seconds']} s.")
    L += ["", "## Totals", ""]
    L.append(_table(["", "count"], [
        ["Indexed (pack table)", t["indexed"]],
        ["Extracted (written to raw/, re-read)", t["extracted"]],
        ["md5 == table md5", t["md5_ok"]],
        ["md5 mismatch", t["md5_mismatch"]],
        ["Image entries", t["image_entries"]],
        ["- decoded + validated", t["decoded"]],
        ["- quarantined (with reason)", t["quarantined"]],
        ["Non-image by design", t["non_image"]],
        ["**decoded + quarantined + non-image**", f"**{t['sum_decoded_quarantined_non_image']}**"
         + (" = indexed ✔" if t["sums_to_indexed"] else " ≠ indexed ✘")],
        ["Unexplained image entries", t["unexplained_image_entries"]],
    ]))
    L += ["", f"Per-folder counts checked for {rep['folders_checked']} folders; mismatches: "
          f"{len(rep['folder_mismatch'])}; stray files in raw/: {len(rep['strays'])}."]
    for k, (a, b) in rep["folder_mismatch"].items():
        L.append(f"- `{k}`: index {a}, on disk {b}")

    L += ["", "## Image containers and decoders", "",
          _table(["container", "entries"], sorted(rep["image_containers"].items())), "",
          _table(["decoder / format flag", "decoded"], sorted(rep["decoded_per_format"].items())), ""]
    L += ["Format flags seen and supported: the pack only uses `.wonderdraft_image` = plain PNG and "
          "`.stex` with FORMAT_BIT_LOSSLESS (PNG payload, some mipmapped). Lossy (WebP), every "
          "VRAM-compressed Image::Format and every raw format have decoders too, covered by unit "
          "tests on synthetic fixtures, but no entry in this pack uses them.", ""]

    L += ["## Non-image entries (skipped by design)", "",
          _table(["type", "count", "what"], [[k, v["count"], v["type"]] for k, v in rep["non_image_by_type"].items()]), ""]
    emb = [m for m in manifest if m.get("embedded_images")]
    if emb:
        L.append("Non-image entries containing embedded image signatures (reviewed, not extracted):")
        L += [f"- `{m['path']}`: {m['embedded_images']}" for m in emb]
        L.append("")

    L += ["## Quarantined", ""]
    if rep["quarantined"]:
        L.append(_table(["path", "category", "reason"], [[f"`{q['path']}`", q["category"], q["reason"]] for q in rep["quarantined"]]))
    else:
        L.append("None.")
    L += ["", "## Per category", ""]
    rows = []
    for k, c in rep["categories"].items():
        rows.append([k, c.get("indexed", 0), c.get("extracted", 0), c.get("image_entries", 0),
                     c.get("decoded", 0), c.get("quarantined", 0), c.get("non_image", 0)])
    L.append(_table(["category", "indexed", "extracted", "image entries", "decoded", "quarantined", "non-image"], rows))

    p = rep["pairing"]
    L += ["", "## Trees ↔ colour masks", "",
          f"{p['tree_sprites']} tree sprites, {p['colour_masks']} colour masks, **{p['paired']} paired**. "
          f"Unpaired sprites: {len(p['unpaired_sprites'])}; unpaired masks: {len(p['unpaired_masks'])}; "
          f"size mismatches: {len(p['size_mismatch'])}.", "",
          f"**{p['byte_identical']} of {p['paired']} pairs are byte-identical** (same md5 in the pack table): "
          "`textures/trees/*` is a copy of `sprites/trees/*`, not a separate colour mask. Wonderdraft tints "
          "trees and `sample_color` stamps with `shaders/colorize.shader` / `mountain.shader` (desaturate the "
          "sprite, then mix multiply and linear-burn with the sampled ground colour), so the editor needs the "
          "sprite only. The masks are kept in the manifest (`kind = colour_mask`, tag "
          "`mask_identical_to_sprite`) for the sign-off; atlas packing can drop them."]
    for x in p["unpaired_sprites"] + p["unpaired_masks"] + p["size_mismatch"]:
        L.append(f"- `{x}`")

    d = rep["duplicate_image_bytes"]
    L += ["", "## Byte-identical images (other than tree masks)", "",
          f"{len(d)} groups." if d else "None."]
    for g in d:
        L.append("- " + " = ".join(f"`{x}`" for x in g))

    f_ = rep["flags"]
    L += ["", "## Flags", "", f"paintable: {f_['paintable']} · custom_colours: {f_['custom_colours']}", "",
          _table(["draw_mode (from .wonderdraft_symbols)", "images"], sorted(f_["draw_mode"].items())), "",
          _table(["kind", "images"], sorted(f_["kinds"].items())), ""]

    r = rep["resolve"]
    L += ["## Resolve (.import / .remap)", "",
          f"{r['imports']} `.import` files, {r['remaps']} `.remap` files; {r['stex_resolved']} stex resolved to a source image.", ""]
    if r["missing_targets"]:
        L.append("References to entries that are not in the pack (expected for some; listed for completeness):")
        L += [f"- `{m['from']}` → `{m['missing']}` ({m['why']})" for m in r["missing_targets"]]
    if r["orphan_imported"]:
        L.append("`.import/` entries no import file claims:")
        L += [f"- `{o}`" for o in r["orphan_imported"]]
    L += ["", "## Warnings (grouped; each instance is in manifest.json and extract.log)", ""]
    L.append(_table(["warning", "count"], list(rep["warnings_by_type"].items())) if rep["warnings_by_type"] else "None.")
    L += ["", "Files: `manifest.json` (one row per pack entry), `report.json`, `extract.log`, "
          "`contact_sheets/index.html`, `png/`, `quarantine/`, `raw/`.", ""]
    with open(os.path.join(out_dir, "report.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(L))
