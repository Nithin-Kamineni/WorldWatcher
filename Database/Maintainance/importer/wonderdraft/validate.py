"""Step 5: validate a written PNG against what its container said it would be.

A PNG passes when it
* re-opens from disk (what we wrote is a real PNG),
* has an alpha channel exactly when the source declared one,
* is not blank: alpha coverage (share of pixels with alpha > 0) is above zero,
* has the width x height the container metadata gave (stex header / PNG IHDR).

Fails are returned as reasons; the pipeline moves the file to quarantine/.
"""
from __future__ import annotations

from typing import List, Optional, Tuple

from PIL import Image


def alpha_coverage(img: Image.Image) -> float:
    """Fraction of pixels with alpha > 0 (1.0 for an image with no alpha channel)."""
    if img.mode not in ("RGBA", "LA"):
        return 1.0
    a = img.getchannel("A")
    hist = a.histogram()
    total = img.width * img.height
    return (total - hist[0]) / total if total else 0.0


def is_uniform(img: Image.Image) -> bool:
    """Every visible pixel has the same colour (a warning, not a failure: e.g. a solid brush)."""
    ex = img.getextrema()
    if img.mode in ("L",):
        return ex[0] == ex[1]
    bands = ex if isinstance(ex[0], tuple) else (ex,)
    colour_bands = bands[:-1] if img.mode in ("RGBA", "LA") else bands
    return all(lo == hi for lo, hi in colour_bands)


def validate_png(path: str, expected_size: Optional[Tuple[int, int]], alpha_expected: bool) -> dict:
    reasons: List[str] = []
    warnings: List[str] = []
    out = {"ok": False, "width": None, "height": None, "has_alpha": None,
           "alpha_coverage": None, "reasons": reasons, "warnings": warnings, "mode": None}
    try:
        with Image.open(path) as im:
            im.load()
            if im.format != "PNG":
                reasons.append(f"written file is {im.format}, not PNG")
            img = im.copy()
    except Exception as exc:  # noqa: BLE001
        reasons.append(f"PNG does not open: {exc}")
        return out
    out.update(width=img.width, height=img.height, mode=img.mode)
    has_alpha = img.mode in ("RGBA", "LA")
    out["has_alpha"] = has_alpha
    if alpha_expected and not has_alpha:
        reasons.append(f"source declares alpha but PNG is {img.mode}")
    if has_alpha and not alpha_expected:
        warnings.append("PNG has alpha the source did not declare")
    cov = alpha_coverage(img)
    out["alpha_coverage"] = round(cov, 6)
    if cov <= 0.0:
        reasons.append("blank: every pixel is fully transparent (alpha coverage 0)")
    elif cov < 0.001:
        warnings.append(f"nearly blank: alpha coverage {cov:.5f}")
    if is_uniform(img):
        warnings.append("single flat colour (only alpha varies, or fully uniform)")
    if expected_size is None:
        warnings.append("no size metadata to check against")
    elif tuple(expected_size) != (img.width, img.height):
        reasons.append(f"size {img.width}x{img.height} != metadata {expected_size[0]}x{expected_size[1]}")
    out["ok"] = not reasons
    return out
