"""E2E-PARALLEL: building the same content-addressed pyramid twice at once, reusing a complete
one, and swapping a rebuild in while a reader holds a tile open (Windows)."""
import os
import threading

import numpy as np

from app.services import pyramid


def _img(w=700, h=500, seed=0):
    rng = np.random.default_rng(seed)
    return rng.integers(0, 255, size=(h, w, 3), dtype=np.uint8)


def test_manifest_and_reuse(tmp_path):
    out = str(tmp_path / "p")
    img = _img()
    levels = pyramid.build_pyramid_files(img, out, workers=2)
    assert pyramid.complete_levels(out, 700, 500, pyramid.DEFAULT_TILE_SIZE, pyramid.WEBP_QUALITY) == levels
    # Built differently (size / quality) -> not reusable.
    assert pyramid.complete_levels(out, 701, 500, pyramid.DEFAULT_TILE_SIZE, pyramid.WEBP_QUALITY) is None
    assert pyramid.complete_levels(out, 700, 500, pyramid.DEFAULT_TILE_SIZE, 50) is None
    tile = os.path.join(out, "0", "0_0.webp")
    before = os.stat(tile).st_mtime_ns
    seen = []
    assert pyramid.build_pyramid_files(img, out, reuse=True, progress=lambda d, t: seen.append((d, t))) == levels
    assert os.stat(tile).st_mtime_ns == before  # nothing rewritten
    assert seen and seen[-1][0] == seen[-1][1]
    # A folder from before manifests is rebuilt, and gets one.
    os.remove(os.path.join(out, pyramid.MANIFEST_NAME))
    assert pyramid.complete_levels(out, 700, 500, pyramid.DEFAULT_TILE_SIZE, pyramid.WEBP_QUALITY) is None
    pyramid.build_pyramid_files(img, out, reuse=True, workers=2)
    assert pyramid.complete_levels(out, 700, 500, pyramid.DEFAULT_TILE_SIZE, pyramid.WEBP_QUALITY) == levels


def test_concurrent_builds_of_one_folder(tmp_path):
    """Two export jobs of the same picture (same asset id) used to race on one folder: one
    rmtree'd or renamed it while the other swapped in - WinError 5. Now they serialise."""
    out = str(tmp_path / "same")
    img = _img(seed=3)
    errors = []

    def run(reuse):
        try:
            pyramid.build_pyramid_files(img, out, workers=2, reuse=reuse)
        except BaseException as exc:  # noqa: BLE001 - the test reports it
            errors.append(exc)

    threads = [threading.Thread(target=run, args=(i % 2 == 0,)) for i in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    assert pyramid.complete_levels(out, 700, 500, pyramid.DEFAULT_TILE_SIZE, pyramid.WEBP_QUALITY) is not None
    leftovers = [n for n in os.listdir(tmp_path) if n != "same"]
    assert leftovers == []  # no .tmp-* / .old-* folders left behind


def test_rebuild_while_a_reader_holds_a_tile(tmp_path):
    """A rebuild swaps in while a tile is open for a few hundred ms (a FileResponse in flight):
    the rename aside is retried until the reader lets go, and the new pyramid lands whole."""
    out = str(tmp_path / "busy")
    pyramid.build_pyramid_files(_img(seed=1), out, workers=2)
    fh = open(os.path.join(out, "0", "0_0.webp"), "rb")
    release = threading.Timer(0.3, fh.close)
    release.start()
    try:
        pyramid.build_pyramid_files(_img(seed=2), out, workers=2)
    finally:
        release.join()
        if not fh.closed:
            fh.close()
    assert pyramid.complete_levels(out, 700, 500, pyramid.DEFAULT_TILE_SIZE, pyramid.WEBP_QUALITY) is not None
    assert sorted(os.listdir(tmp_path)) == ["busy"]
