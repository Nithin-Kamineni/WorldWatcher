# Phase 1 API contract (map editor persistence + export)

Working contract between the client (Client/src/editor, api/resources/mapProjects.ts) and the
server (Server/app). Derived from Plan/05 §1–3; where this file is more specific, it wins.
All paths are under `/api`. JSON uses snake_case on the wire (repo convention; adapters.ts maps).

## Tables (alembic migration + Database/Maintainance/sql/001_schema.sql, both)

- `map_projects` — exactly Plan/05 §2, plus: `slug` scoped per world (unique index
  `(world_id, slug)`), added to `services/slugs.py` `SLUG_TABLES` (scope `world_id`, fallback `map`).
  `document` jsonb NOT NULL, `revision` int NOT NULL DEFAULT 1, width/height int.
- `map_project_tiles (project_id, hash, path, size_bytes int, created_at timestamptz default now())`,
  PK (project_id, hash). Files at `<assets_dir>/_editor_tiles/<project_id>/<hash>`.
- `map_project_snapshots` — Plan/05 §2.
- `editor_assets` — Plan/05 §2 verbatim (table + ORM model only in Phase 1; endpoints come in Phase 4).
- `asset_tile_pyramids (asset_id PK FK assets ON DELETE CASCADE, levels int, tile_size int default 512,
  width int, height int, dir text)`.
- `assets.asset_type` CHECK gains `'map_export'` and `'editor_asset'` (same pattern as f3b8c2e6a1d4;
  also the `AssetType` Literal in schemas).

## Map projects

`MapProjectSummary`: `{id, world_id, campaign_id, parent_project_id, mode, name, slug, width, height,
thumbnail_asset_id, rendered_asset_id, linked_map_id, revision, created_at, updated_at}`
`MapProjectRead` = Summary + `document` (object) + `tile_hashes` (string[], every tile stored for it).

| Method | Path | Notes |
|---|---|---|
| GET | `/map-projects?world_id=&campaign_id=&mode=&limit=&offset=` | `Page[MapProjectSummary]`, newest `updated_at` first. No document. |
| POST | `/map-projects` | body `{world_id, campaign_id?, parent_project_id?, mode, name, width, height, document}` → 201 `MapProjectRead`, revision 1. mode ∈ atlas/battlemap; width/height 256..16384. |
| GET | `/map-projects/{id}` | `MapProjectRead` |
| PATCH | `/map-projects/{id}` | **Header `If-Match: <revision>` required** (428 without). Body any of `{name, document, campaign_id, thumbnail_asset_id, width, height}`. Mismatch → **409** `{"detail": "...", "current_revision": n}`. Every `document.raster.tiles[*].hash` must be a stored tile of this project → **422** `{"detail": "...", "missing": [hash...]}`. Success → revision+1, `updated_at` now, returns `MapProjectRead`. |
| DELETE | `/map-projects/{id}` | 204; removes its tile directory. |

## Tiles (content-addressed; bytes are opaque to the server — the client deflates them)

| Method | Path | Notes |
|---|---|---|
| PUT | `/map-projects/{id}/tiles/{hash}` | raw body (`application/octet-stream`, ≤ 8 MB). `hash` = lowercase hex sha256 of the body, else 400. Idempotent: 201 new, 200 already stored. |
| POST | `/map-projects/{id}/tiles/missing` | `{hashes: [...]}` → `{missing: [...]}` (which the client still has to upload) |
| POST | `/map-projects/{id}/tiles/batch` | `{hashes: [...]}` (≤ 2048) → `application/octet-stream`: ASCII `WWT1`, u32-LE count, then per tile: u16-LE hash length, hash ASCII, u32-LE byte length, bytes. Unknown hash → 404 `{missing: [...]}`. |

**Tile GC**: after a successful PATCH and after a snapshot delete, delete tile rows+files that are
referenced by neither the current document nor any snapshot document AND were created more than
10 minutes ago (grace for uploads in flight). In its own transaction after the main commit; a GC
failure never fails the request.

## Snapshots

`GET /map-projects/{id}/snapshots` → `[{id, name, created_at}]` · `POST` `{name}` → copies the current
document · `DELETE /snapshots/{sid}` · `POST /snapshots/{sid}/restore` → project document := snapshot's,
revision+1, returns `MapProjectRead`.

## Export job (Plan/04 §4.4: the browser never holds the full bitmap)

In-memory job registry (single-process backend; documented). Work files under `<assets_dir>/_jobs/<job_id>/`.

| Method | Path | Notes |
|---|---|---|
| POST | `/jobs/export` | `{project_id, width, height, chunk_size}` (chunk_size 256..4096) → 201 `{job_id}` |
| PUT | `/jobs/{job_id}/chunks/{cx}/{cy}` | RGBA8, length must be `cw*ch*4` where `cw = min(chunk_size, width - cx*chunk_size)` (same for `ch`) → 204. Written into a numpy memmap. The editor sends raw RGBA as a **Blob** body: Chromium uploads a typed-array/ArrayBuffer fetch body at ~20 MB/s (the browser's upload path - measured against uvicorn and a bare Node server alike) but a Blob at ~400 MB/s, so the old zlib compression (which cost ~14 s of an 8K export) is gone. `Content-Encoding: deflate` (zlib data, inflated with a size cap) is still accepted. |
| POST | `/jobs/{job_id}/finish` | 202; checks every chunk arrived (400 listing missing), then encodes in a background thread. |
| GET | `/jobs/{job_id}` | `{id, kind, status, progress, message, result}` — status ∈ `receiving, encoding, pyramid, done, failed, cancelled`; progress 0..1; result on done = `{asset_id, width, height, pyramid_levels, timings_ms}` (`timings_ms`: backend stages - receive, write, convert, png, pyramid, total - for perf reporting) |
| DELETE | `/jobs/{job_id}` | cancel; removes work files. |

On done: PNG encoded on every core (`services/png_encode.py`: strips deflated in parallel and joined
into one zlib stream, Sub filter + Z_RLE level 1 like OpenCV's; 0.5 s at 8K vs 6 s for `cv2.imencode`), stored like an upload (`uploads/map_export/<sha256>.png`, asset_type
`map_export`, width/height set), `map_projects.rendered_asset_id` set (revision NOT bumped — the
render is not the document), and a pyramid built.

## Pyramids (Phase P streams these)

Level 0 = full resolution, level L = downscaled by 2^L, last level = first one that fits in one tile.
Tiles are 512² WebP (edge tiles smaller), at `<assets_dir>/_pyramids/<asset_id>/<level>/<x>_<y>.webp`.

- `GET /assets/{id}/pyramid` → `{levels, tile_size, width, height}` or 404
- `GET /assets/{id}/pyramid/{level}/{x}_{y}` → `image/webp`, `Cache-Control: public, max-age=31536000, immutable`
- A helper `build_pyramid(asset_id)` usable for existing floor images later (Phase P job).

## Slugs

`GET /slugs/resolve?...&project=<slug|uuid>` → `project: {id, slug}`, looked up within the resolved world.
