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
