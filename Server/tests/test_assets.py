"""Asset upload validation (R14): images only, checked by extension, declared type and bytes."""
import pytest

from app.core.config import settings


async def _upload(client, name, data, content_type, asset_type="map"):
    return await client.post(
        "/assets/upload", params={"asset_type": asset_type}, files={"file": (name, data, content_type)}
    )


async def test_png_upload_is_stored_served_and_deduplicated(client, ok, png_bytes):
    asset = await ok(await _upload(client, "floor.png", png_bytes, "image/png"), 201)
    assert asset["mime_type"] == "image/png" and asset["file_size"] == len(png_bytes)
    served = await client.get(f"/assets/{asset['id']}/file")
    assert served.status_code == 200 and served.content == png_bytes

    again = await ok(await _upload(client, "copy.png", png_bytes, "image/png"), 201)
    assert again["id"] == asset["id"]


async def test_a_generic_content_type_is_fine_when_the_bytes_are_an_image(client, ok, png_bytes):
    await ok(await _upload(client, "floor.png", png_bytes, "application/octet-stream"), 201)


@pytest.mark.parametrize(
    "name, data, content_type",
    [
        ("evil.svg", b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>", "image/svg+xml"),
        ("notes.html", b"<html><script>alert(1)</script></html>", "text/html"),
        ("fake.png", b"MZ\x90\x00 an executable named .png", "image/png"),
    ],
)
async def test_non_images_are_rejected(client, name, data, content_type):
    assert (await _upload(client, name, data, content_type)).status_code == 415


async def test_an_extension_or_type_that_contradicts_the_bytes_is_rejected(client, png_bytes):
    assert (await _upload(client, "floor.exe", png_bytes, "image/png")).status_code == 415
    assert (await _upload(client, "floor.png", png_bytes, "text/html")).status_code == 415


async def test_an_oversized_upload_is_rejected(client, png_bytes, monkeypatch):
    monkeypatch.setattr(settings, "ww_asset_upload_max_mb", 1)
    big = png_bytes + b"\0" * (1024 * 1024)
    assert (await _upload(client, "huge.png", big, "image/png")).status_code == 413


async def test_empty_files_and_unknown_asset_types_are_rejected(client, png_bytes):
    assert (await _upload(client, "empty.png", b"", "image/png")).status_code == 400
    assert (await _upload(client, "x.png", png_bytes, "image/png", asset_type="nope")).status_code == 400


async def test_delete_removes_the_file_pyramid_and_thumbs(client, ok, png_bytes):
    """A deleted export used to leave its PNG, pyramid and thumbs on disk (checklist ED1ba)."""
    import os

    asset = await ok(await _upload(client, "gone.png", png_bytes, "image/png"), 201)
    root = settings.assets_dir
    original = os.path.join(root, asset["storage_path"])
    pyramid = os.path.join(root, "_pyramids", asset["id"])
    thumb = os.path.join(root, "_thumbs", "240", f"{asset['id']}.jpg")
    for d in (os.path.join(pyramid, "0"), os.path.dirname(thumb)):
        os.makedirs(d, exist_ok=True)
    for f in (os.path.join(pyramid, "0", "0_0.webp"), thumb):
        with open(f, "wb") as fh:
            fh.write(b"x")
    assert os.path.isfile(original)

    await ok(await client.delete(f"/assets/{asset['id']}"), 204)
    assert not os.path.exists(original)
    assert not os.path.exists(pyramid)
    assert not os.path.exists(thumb)
    assert (await client.get(f"/assets/{asset['id']}")).status_code == 404
