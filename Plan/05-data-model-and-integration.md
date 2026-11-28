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
| Undo memory | Raster commands keep compressed "before" tiles, capped at 512 MB of history (oldest dropped) |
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
  hash text, bytes bytea,                   -- or a file under assets/_editor_tiles/<hash>
  PRIMARY KEY (project_id, hash)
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

Client: `api/resources/mapProjects.ts` and `api/resources/editorAssets.ts`, with DTOs in
`api/types.ts` and adapters in `api/adapters.ts`. That follows the repo convention: no ad-hoc
`fetch`. Every in-app link goes through `routes/paths.ts` (a new `editorPath(projectId)`),
and the route reads ids with `useRouteIds()`.

---

## 4. Wonderdraft asset pipeline

```
 C:\Program Files\Wonderdraft\Wonderdraft.pck   (Godot 3 resource pack, 2,404 entries)
        │
        ▼  Database/Maintainance/importer/wonderdraft/extract.py
 1 read pck index (path, offset, size)                     ← done during research (works)
 2 extract entries under res://sprites, res://textures, res://packs, .import/*.stex
 3 decode Godot 3 StreamTexture (.stex): header → embedded PNG/WebP → PNG
   decode .wonderdraft_image (WD's image container) → PNG
        │
        ▼  Database/Maintainance/assets/editor/wonderdraft/<category>/<set>/<name>.png   (git-ignored)
 4 classify:  sprites/mountains → stamp/mountains     sprites/trees  → stamp/trees (+ colour mask
              from textures/trees, paintable=true)   sprites/symbols → stamp/symbols (custom_colours
              from the set name: *_paintable, custom_colors)   packs/* → stamp/<pack>
              textures/ground|water → texture   textures/paths → path_style   textures/borders →
              region border   textures/frames|boxes → 9-patch   textures/patterns → coast pattern
 5 tag:       set name tokens (inked, penciled, hatch, playful, colored, clouds…) + category
 6 pack:      per set → sprite atlas (4096² max, 2 px padding, mipmapped) + frames JSON
        │
        ▼  Database/Maintainance/scripts/seed_editor_assets.py   (idempotent, keys on source+path)
 7 assets rows + editor_assets rows; thumbnails via the existing GET /assets/{id}/thumb
```

| Also importable | How |
|---|---|
| **Custom Wonderdraft packs** (`%APPDATA%\Wonderdraft\assets\<pack>\sprites\...`, cartographyassets.com packs) | Same classifier: folders named `trees`, `mountains`, `symbols`, `textures` and the `.wonderdraft_symbols` metadata. One "Import Wonderdraft pack" button. |
| **Your own PNGs** | Drag into the asset browser → `custom` source, campaign-scoped or global |
| **Battlemap art** | This is the gap: Wonderdraft's art is atlas-scale. See [08 R2](08-risks-and-open-questions.md#r2-battlemap-art-source). |

The extracted images are handled like the map library's: kept out of git, out of the Docker
images and out of the DB backup ([08 R1](08-risks-and-open-questions.md#r1-wonderdraft-eula)).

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
- The map page shows a 4–8K background through Konva today. Above 4K that's heavy (one
  256 MB texture at 8K). "Send to map" therefore defaults to **≤ 4096 px on the long edge**,
  about 140 px per square at 30 squares, with 8K offered as an option. Tiling MapCanvas's
  background is a follow-up item, `R-PLAY8K`, under risk R5 in [08](08-risks-and-open-questions.md#risks).

### 5.2 Atlas → world Atlas page

- `AtlasPage.tsx` (currently `ComingSoon`) becomes **map list + viewer**. The world's hero
  atlas is shown big, with other atlas projects as cards. "Edit" opens the editor.
- **Pins** live in the document (`pins[]`), each with `{ entityType: 'article' | 'npc' |
  'faction' | 'quest' | 'map' | 'note' | 'project', entityId, icon, group, gmOnly }`. That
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
