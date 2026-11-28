# 05 · Data model, API, asset pipeline and integration

[← Plan index](README.md)

## 1. The project document

A **map project** is the editable source. Its rendered image is a separate artifact,
re-made on export. That's the same idea as Wonderdraft's `.wonderdraft_map` versus its PNG
export.

```
 map project
 ├── document.json        (vector + settings, versioned, ~50 KB – 5 MB)
 │     meta · canvas · theme · layers[] · objects · paths · regions · labels · pins · walls · lights
 └── raster tiles         (sparse 512² tiles, one blob per tile, fflate-compressed)
       land/ · freshwater/ · paint/<layerId>/ · splat/<layerId>/<set>/ · mask/<layerId>/
```

### 1.1 Document schema (TypeScript, abridged)

```ts
interface MapProjectDoc {
  schemaVersion: number;                 // migrate.ts upgrades older docs on load (tested)
  mode: 'atlas' | 'battlemap';
  canvas: { width: number; height: number;          // image px, ≤ 8192 (16384 experimental)
            units: { name: 'mi' | 'km' | 'ft' | 'm'; perPixel: number };
            grid: GridSpec };                       // battlemap: pxPerSquare, feetPerSquare
  themeId: string; themeOverrides: Partial<ThemeParams>;
  layers: LayerNode[];                    // groups (fixed order) → user layers
  objects: Record<LayerId, PlacedObject[]>;     // stamps (assetId, x, y, rot, sx, sy, flip, colours, shadow)
  paths: PathItem[];  regions: RegionItem[];  labels: LabelItem[];  shapes: ShapeItem[];
  pins: PinItem[];                        // atlas: links to WW entities (see §5)
  walls: WallSegment[];  doors: DoorSegment[];      // battlemap: SAME shape as types/fog.ts
  lights: LightItem[];
  raster: { tileSize: 512; tiles: TileRef[] };      // which tiles exist (+ content hash)
  parent?: { projectId: string; rect: Rect };       // atlas "detail map" link
}
type LayerNode =
  | { kind: 'group'; id; group: 'water'|'terrain'|'paths'|'objects'|'regions'|'effects'|'labels'|'overlay'; children: LayerNode[] }
  | { kind: 'texturePaint' | 'colourPaint' | 'stamps' | 'paths' | 'regions' | 'labels'
          | 'filter' | 'lights' | 'grid' | 'frame' | 'trace';
      id; name; visible; locked; opacity; blend; gmOnly; maskTileset?: string; params?: object };
```

Walls and doors reuse `WallSegment` / `DoorSegment` from `types/fog.ts` as they are, in
**image pixels**. That makes "send to map" a copy, not a conversion ([§5.1](#51-battlemap--campaign-map-floor)).

### 1.2 Why JSON plus tiles (not one big blob)

| Concern | JSON + tiles |
|---|---|
| Autosave every 5 s while painting | Only the **changed** tiles upload (hash-diffed). A full 8K save could be 100+ MB; an incremental one is usually < 1 MB. |
| Undo memory | Raster commands keep compressed "before" tiles in RAM up to the profile's cap (256 MB–1 GB), then **spill to OPFS on disk** (up to 4 GB). Nothing is dropped silently ([04 §6 S6](04-engine-and-architecture.md#6-stability-and-smoothness-charter)). |
| Crash safety | Every committed command is appended to an OPFS journal; after a crash, reopening offers "Recover unsaved changes" |
| Snapshots | A snapshot is the doc JSON plus the tile *hashes*. Tiles are content-addressed and shared, so snapshots are cheap. |
| Schema changes | `schemaVersion` plus `migrate.ts`, unit-tested against stored fixtures (the same lesson as the Play stores' "tolerate older persisted records") |

---

## 2. Database

New alembic migration. `001_schema.sql` gets the same tables, since that file is the
idempotent full schema.

```sql
CREATE TABLE map_projects (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  world_id      uuid NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  campaign_id   uuid NULL REFERENCES campaigns(id) ON DELETE SET NULL,   -- battlemaps usually have one
  parent_project_id uuid NULL REFERENCES map_projects(id) ON DELETE SET NULL, -- atlas detail map
  mode          text NOT NULL CHECK (mode IN ('atlas','battlemap')),
  name          text NOT NULL,
  slug          text NULL,                                  -- services/slugs.py hook, scoped per world
  width int NOT NULL, height int NOT NULL,
  document      jsonb NOT NULL,                             -- MapProjectDoc minus raster bytes
  thumbnail_asset_id uuid NULL REFERENCES assets(id),
  rendered_asset_id  uuid NULL REFERENCES assets(id),       -- last export used by viewers
  linked_map_id      uuid NULL REFERENCES maps(id) ON DELETE SET NULL, -- battlemap → campaign map
  revision      int NOT NULL DEFAULT 1,                     -- optimistic concurrency (two tabs)
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
CREATE TABLE map_project_tiles (            -- content-addressed, shared by snapshots
  project_id uuid REFERENCES map_projects(id) ON DELETE CASCADE,
  hash text,
  path text NOT NULL,                       -- file under assets/_editor_tiles/<project>/<hash>
  PRIMARY KEY (project_id, hash)            -- (files on disk, not bytea: fast streaming,
);                                          --  no TOAST bloat, DB rows stay small)
CREATE TABLE asset_tile_pyramids (          -- 512² mip pyramid for big play-map backgrounds
  asset_id uuid PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  levels int NOT NULL, tile_size int NOT NULL DEFAULT 512,
  dir text NOT NULL                         -- assets/_pyramids/<asset_id>/<level>/<x>_<y>.webp
);
CREATE TABLE map_project_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid REFERENCES map_projects(id) ON DELETE CASCADE,
  name text NOT NULL, document jsonb NOT NULL, created_at timestamptz DEFAULT now()
);
CREATE TABLE editor_assets (                -- the stamp / texture catalogue
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,          -- 'wonderdraft' | 'custom' | 'wd-pack:<name>' | 'generated'
  kind   text NOT NULL,          -- 'stamp' | 'texture' | 'brush' | 'path_style' | 'frame' | 'box' | 'pattern'
  pack text, set_name text, category text,   -- e.g. Default / inked_oak / trees
  name text NOT NULL, tags text[] NOT NULL DEFAULT '{}',
  asset_id uuid NOT NULL REFERENCES assets(id),          -- the image file
  colour_mask_asset_id uuid NULL REFERENCES assets(id),  -- WD "textures/trees" masks
  width int, height int, anchor_x real DEFAULT 0.5, anchor_y real DEFAULT 1.0,
  default_scale real DEFAULT 1, paintable bool DEFAULT false, custom_colours int DEFAULT 0,
  campaign_id uuid NULL, is_favorite bool DEFAULT false,
  raw_data jsonb
);
-- Atlas pins are NOT a table: they live in document.pins (see §5.2).
```

Map projects are **not** added to `entity_revisions`. They have their own snapshots, and a
canvas autosave every few seconds would flood the 500-row retention. That's the same reason
canvas-only article saves are folded together.

---

## 3. API

| Method | Path | Purpose |
|---|---|---|
| GET | `/map-projects?world_id=&campaign_id=&mode=` | List (name, mode, thumbnail, updated) |
| POST | `/map-projects` | Create from the new-map dialog (optionally from a template or parent rect) |
| GET | `/map-projects/{id}` | Doc JSON + tile manifest |
| PATCH | `/map-projects/{id}` | Save doc (`If-Match: revision`, 409 on conflict) |
| PUT | `/map-projects/{id}/tiles/{hash}` | Upload one tile (idempotent, content-addressed) |
| GET | `/map-projects/{id}/tiles?hashes=` | Batch-download tiles (multipart or a zip stream) |
| POST/GET/DELETE | `/map-projects/{id}/snapshots[/{sid}]` | Snapshots; restore = POST `.../restore` |
| POST | `/map-projects/{id}/export` | Store an uploaded render as an `assets` row, set `rendered_asset_id` |
| POST | `/map-projects/{id}/send-to-map` | Battlemap → create or update `maps` + `map_floors` (§5.1) |
| GET | `/editor-assets?kind=&pack=&set=&q=&tag=` | Catalogue browse and search (paged) |
| POST | `/editor-assets` | Custom upload (PNG/WebP), or import a Wonderdraft custom pack zip |
| GET | `/editor-assets/atlases/{pack}/{set}` | Pre-packed sprite atlas (PNG + JSON frames) for fast loading |
| GET | `/assets/{id}/pyramid/{level}/{x}_{y}` | One 512² background tile (play map streaming), long-cache headers |
| POST | `/jobs/export` · GET `/jobs/{id}` | Local-backend job: stitch and encode an 8K/16K export from streamed chunks, build its pyramid; progress + cancel |
| POST | `/jobs/wonderdraft-import` | Run the extractor (Phase 0A) or a community-pack import as a background job with a progress report |

Client: `api/resources/mapProjects.ts` and `api/resources/editorAssets.ts`, with DTOs in
`api/types.ts` and adapters in `api/adapters.ts`. That follows the repo convention: no ad-hoc
`fetch`. Every in-app link goes through `routes/paths.ts` (a new `editorPath(projectId)`),
and the route reads ids with `useRouteIds()`.

---

## 4. Wonderdraft asset pipeline

This is its own phase (Phase 0A) and gets as much time as it needs (R6). The rule is
*nothing downstream starts until every asset is accounted for and you've reviewed the
result.*

### 4.1 Steps

```
 C:\Program Files\Wonderdraft\Wonderdraft.pck   (Godot 3 resource pack, 2,404 entries)
        │
        ▼  Database/Maintainance/importer/wonderdraft/   (Python, runs on the local backend's venv)
 1 index     read the pck table (path, offset, size, md5)          ← already proven during research
 2 verify    md5 of every extracted entry == table md5; count per folder == index count
 3 resolve   *.remap / .import/*.stex pairs → which import file belongs to which source image
 4 decode    Godot 3 StreamTexture (.stex), one decoder per format flag:
               lossless (PNG payload) · lossy (WebP payload) · VRAM-compressed (DXT1/DXT5/BPTC
               via texture2ddecoder) · uncompressed RGBA8 · mipmapped (keep level 0)
             .wonderdraft_image → sniff magic bytes → PNG/WebP/raw container → PNG
             unknown format → quarantine/ + log, never silently skipped
 5 validate  every PNG opens, has alpha where the source flag says so, isn't blank
             (alpha-coverage > 0), and its size matches the import metadata
 6 classify  folder → kind/category (table in §4.2); trees paired with their textures (0A found them byte-identical: no masks)
 7 tag       set-name tokens (inked, penciled, hatch, playful, colored, clouds…) + category
 8 review    contact sheets per category (HTML page, 200 thumbnails per sheet) for you to
             eyeball; a report: N extracted / N decoded / N quarantined per category
 9 pack      per set → sprite atlas (4096² max, 2 px padding, mipmapped) + frames JSON
        │
        ▼  scripts/seed_editor_assets.py   (idempotent, keys on source + original pck path)
 10 assets + editor_assets rows; thumbnails via the existing GET /assets/{id}/thumb
```

| Fallback if a format resists | |
|---|---|
| 1st | Write the missing decoder (Godot 3's StreamTexture layout is documented in its source) |
| 2nd | Run GDRE Tools (the open-source Godot RE toolkit) on just the stragglers and import its PNG output |
| 3rd | Export the asset through Wonderdraft itself (place it, export a transparent PNG) |

**Exit:** 100% of the 2,404 index entries are classified as *image extracted*, *non-image
(script/scene, skipped by design)*, or *quarantined with a reason*. Zero image entries are
left unexplained, and you've signed off on the contact sheets.

### 4.2 Classification

| Pack path | Becomes |
|---|---|
| `sprites/mountains/*` | stamp / mountains (scatter-ready) |
| `sprites/trees/*` (`textures/trees/*` are identical copies, dropped at packing) | stamp / trees, `paintable = true` (tinted in the shader, Wonderdraft's `colorize.shader`) |
| `sprites/symbols/*` | stamp / symbols; `custom_colours` from the set name (`*_paintable`, `custom_colors`) |
| `packs/<name>/sprites/*` | stamp / `<name>` (Tang Dynasty, Arabia, Gothic Horror) |
| `textures/ground`, `textures/water` | texture (material) |
| `textures/paths` / `borders` | path style / region border |
| `textures/frames` / `boxes` | 9-patch frame / box |
| `textures/patterns` | coastline pattern |

### 4.3 Where art comes from, in your priority order (R2)

When the editor needs art that the built-in Wonderdraft set doesn't cover (battlemap floors,
walls, furniture, props), it looks through these sources **in this order**. It only falls
through to the next if the earlier one has nothing for that category.

```
 need: e.g. "floor / stone", "prop / barrel", "wall / wooden"
        │
        ▼
 1 Community Wonderdraft-format packs   %APPDATA%\Wonderdraft\assets\*, imported pack folders/zips
        │ nothing in that category?
        ▼
 2 Your own PNG packs                   drag-and-drop folders/files in the asset browser
        │ nothing?
        ▼
 3 Generated floor textures             procedural materials (stone, wood planks, dirt, grass,
                                        sand, water, lava…) rendered by the splat shader
```

- The **asset browser** sorts results by the same priority: community packs first, then
  yours, then generated. Within a source it sorts by usefulness.
- Each catalogue row records its `source`, so the order is a simple, testable sort
  (`editorAssetPriority.test.ts`).
- The built-in Wonderdraft art sits alongside as the atlas set and is always available.
- Getting community packs onto the PC is up to you: you download them, or drop them into
  the Wonderdraft assets folder. The importer scans that folder; the desktop shell reads it
  directly. I won't download anything without asking you first.

Extracted Wonderdraft art lives in `Database/Maintainance/assets/editor/wonderdraft/` and is
git-ignored because of its size, like the map library's source images. Every row keeps
`source = 'wonderdraft'`, so the art is easy to find or remove later.

---

## 5. Integration with the rest of WorldWatcher

### 5.1 Battlemap → campaign map floor

```
 Editor (image px space)                         Map page (stage px space, see CLAUDE.md)
 ┌───────────────────────────┐   send-to-map    ┌─────────────────────────────────────────┐
 │ export image W×H (e.g.    │ ───────────────► │ assets row  → map_floors.background_... │
 │ 4200×2800, 140 px/square) │                  │ map_floors.width/height = W, H          │
 │ walls[] doors[] (image px)│ ── copied as-is ►│ map_floors.walls / doors (image px) ✔   │
 │ lights[]                  │ ───────────────► │ map_floors.lighting (JSONB, unused today)│
 │ grid: 140 px per 5 ft     │ ── converted ──► │ maps.grid_size (stage px, 5..50 int)     │
 └───────────────────────────┘                  │ raw_data.authoredStage = {W·k, H·k,      │
                                                │   fitScale: k}  with k = gridSize / 140 │
                                                └─────────────────────────────────────────┘
```

- **Grid alignment is exact by construction.** We choose the stage grid size `g` (default
  `DEFAULT_GRID_SIZE` = 18) and pin `authoredStage` to exactly the image × `k`, where
  `k = g / pxPerSquare`. Then the contain-fit has no letterbox and the image's square
  boundaries land on stage multiples of `g`. A unit test pins this math.
- Walls and doors need **no conversion**, because both sides use image pixels
  (`imagePointToStage` already handles the rest).
- **Re-sending** updates the same `maps` row and floor (`linked_map_id`). It keeps tokens,
  initiative and the explored-fog mask. The fog mask is in image space, so it stays valid
  if the image size is unchanged. If the size changed, `decodeFogGrid`'s "sized for a
  different image → all hidden" rule handles it.
- **Multi-floor** projects map one to one onto `map_floors` (`sort_order`).
- **8K by default.** "Send to map" exports at the project's full size (8K by default) and
  also writes a **512² tile pyramid** (built by the local backend). The play map, now on Pixi
  ([04 §5](04-engine-and-architecture.md#5-the-play-map-moves-to-pixi-r5)), streams only the
  visible tiles at the current zoom. An 8K battlemap therefore costs the play map about as
  much GPU memory as a 2K one, and deep zoom shows full detail. Floors still carry the single
  full image for anything that wants one (thumbnails, downloads, VTT export).

### 5.2 Atlas → world Atlas page

- `AtlasPage.tsx` (currently `ComingSoon`) becomes **map list + viewer**. The world's hero
  atlas is shown big, with other atlas projects as cards. "Edit" opens the editor.
- **Pins** live in the document (`pins[]`), each with `{ entityType: 'article' | 'npc' |
  'faction' | 'quest' | 'map' | 'note' | 'project', entityId, icon, group, gmOnly }`.
  **Pins are visible to players by default** (Q4). `gmOnly` on a pin or on its group hides
  it from the player view and player exports. A player who clicks a pin sees only what the
  linked entity's own player-facing view allows (an article's player text, never GM
  secrets). That
  follows the core rule: **reference, never duplicate**. The label shown is the entity's
  live name, not stored text. Deleting an entity leaves a "missing link" pin that the
  editor flags, the same looseness as `entity_revisions.entity_id`.
- **Territories** can link to a faction (`regions[].factionId`), with colour from the faction.
- **Nested maps**: a pin of type `project`, or a region's "detail map", opens the child
  project. The breadcrumb comes from `parent_project_id`.
- **Name generator** in the label tool calls the existing random-table roll endpoint for a
  table tagged `names:*`.
- The viewer is a light **read-only Pixi view** of the rendered image with pins drawn as a
  DOM/overlay layer. It doesn't load the whole editor, so the Atlas page stays fast.

### 5.2b Importing `.wonderdraft_map` files (Q6)

Your existing Wonderdraft maps import as atlas projects (Phase 8). The format is researched
in Phase 0A, using your own backup map as the test fixture.

| Wonderdraft part | Becomes |
|---|---|
| Landmass + freshwater rasters | land / freshwater mask tiles |
| Ground and water colour paint | colour-paint layers |
| Symbols (with sub-layer −5…+5, scale, rotation, mirror, custom colours) | stamp layers, matched to the extracted WD assets by original pack path |
| Paths, regions, labels, boxes | path / region / label items with their styles |
| Theme settings, grid, frame, scale bar, rhumb lines | theme overrides + overlay layers |
| Anything not understood | listed in an import report and kept in `raw` on the project, never silently dropped |

### 5.2c Projects outside a campaign (Q5)

`map_projects.campaign_id` is nullable. Atlas maps belong to a **world**. Battlemaps can be
made at world level, or straight into the **map library**, and only attached to a campaign
when they're used.

### 5.3 Map library

A finished battlemap can be **saved to the library**: a `maps` row with `campaign_id` NULL
plus `map_tag` tags (env, site, encounter, light…). It then shows up in "Map library > Add
to campaign" with no other changes.

### 5.4 Things the editor reuses

| Existing piece | Used for |
|---|---|
| `utils/mapFit.ts`, `types/fog.ts` | Wall/door shapes; send-to-map math |
| `utils/tableSearch.ts` ranking + `useItemUsageStore` pattern | Asset browser ranked by usefulness, not alphabet |
| `CommandPalette`, `SectionLayout`, `ConfirmDeleteDialog`, `su()` / `theme/layout.ts` | Editor chrome (scaled through the design system, no CSS zoom) |
| `utils/mapTags.ts` | Library tags on export |
| `GET /assets/{id}/thumb` | Asset-browser thumbnails |
| `services/slugs.py` | Slugs for projects → `/w/<world>/atlas/<project-slug>` |
