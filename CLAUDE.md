# WorldWatcher

A Dungeon-Master web app: worlds, campaigns, compendium (creatures/spells/magic
items), maps with fog of war, random tables + encounters, notes, and a
session-running "Play" panel.

Single developer, Windows, PowerShell. There is no CI and no
staging environment — verification is unit tests over the pure logic,
type-check, lint, and running the app.

## Showing progress

**Every task prompt starts with a progress list, and that list is kept live.**
This session has no `TodoWrite` tool, so the list is plain markdown in the
reply: post it as soon as the plan is clear (before the first edit), then
re-post the whole list whenever an item finishes, so the checkboxes advance
while the prompt is still running rather than only at the end.

- One line per step, `- [ ]` / `- [x]`, phrased as the work, not as the file.
- Include the verification step (`tsc -b`, `oxlint`, `npm run build`, running
  the app) as its own item - it is part of the task, not an afterthought.
- If a step turns out to be blocked or deliberately skipped, mark it and say
  why in the same line rather than dropping it off the list.

## Stack

- **Client** — React 19 + TypeScript + Vite 8, MUI v9 (`@mui/material`),
  Zustand v5 for state, React Router v7, TipTap v3 for rich text, PixiJS v8
  for the map canvas and the map editor (Konva was retired 2026-11-28). Lint is
  **oxlint**, not ESLint.
- **Server** — FastAPI, async SQLAlchemy 2.0 (`asyncpg`), Pydantic v2,
  Alembic for migrations, WebSockets for live map/combat updates.
- **Database** — PostgreSQL 16, database name `WorldWatcher_DB`.
- **Importer** — a separate Python project under `Database/Maintainance/` that
  scrapes/normalises 5e source data and seeds the DB. Its own `.venv`.

## Layout

```
Client/src/
  api/            client.ts (fetch wrapper), types.ts (server DTOs),
                  adapters.ts (DTO <-> domain mapping), resources/ (one
                  module per endpoint group, 25 of them)
  components/     dm/ home/ layout/ map/ notes/ play/ settings/ shell/ world/
  pages/          campaign/ world/ + top-level pages
  store/          one Zustand store per domain (use*Store.ts) + sync/
  types/          domain types (distinct from api/types.ts DTOs)
  hooks/ utils/ theme/ routes/
Server/app/
  api/router.py       aggregates every router under /api
  api/routers/        one module per resource (~32)
  models/             SQLAlchemy ORM
  schemas/            Pydantic request/response
  services/ ws/ core/config.py
Database/Maintainance/
  importer/           scrapers + projectors
  scripts/            seed_*.py and migrate_*.py
  sql/001_schema.sql  full schema (idempotent, safe to re-run)
```

`checklist.txt` in the repo root is the backlog. Keep it updated when you
finish or discover work — do not create new `issues*.txt` / `progress*.txt`
files, they were consolidated into it.

It holds open work - things not done that could still be done - grouped by
area (map, notes/articles, Play, UI scale, testing, content) and marked
⚠️ partial / ❌ not done. It was last stripped to that on 2026-11-28, so the
Parts (A-I, I-FOG, I-HIST, ...) are gone. **When an item is finished, mark it
✅ with a one-line DONE note** (the user's call, 2026-11-27); ✅ items are
cleared out at the next strip. Drop an item that is no longer relevant.

Source comments and this file cite item IDs (`I-FOG`, `I-HIST`, `I-S`, `B0`,
`E9`, `M3`, `MP7`, `issues.txt 10.c.3a`, `Task 4.3.7`, ...). Open ones are
still in `checklist.txt` under the same ID; for a finished one, read
`checklist.txt`'s **git history** (the versions before the 2026-11-27 and 2026-11-28 strips
have every item finished up to then, with its write-up).

### Map coordinates — read this before touching MapCanvas

Tokens, AoE shapes and the grid are stored in **raw stage pixels**. That only
means anything relative to a fixed canvas size, so each floor pins the size its
contents were authored against in `MapFloor.authoredStage` (persisted in
`raw_data`). The background's contain-fit is computed from **that**, never from
the live canvas, which makes it a pure function of stored data — a token's
coordinates mean the same thing forever.

Adapting to whatever window is actually open is a single **stage view** transform
(pan/zoom, on the Pixi stage), so background, tokens, grid, fog and walls all move together.

- This is why a token used to reappear somewhere else after reopening a map at
  a different window size (`FOG13`). Don't reintroduce a fit derived from the
  live canvas; there is no longer any frozen-fit or frozen-pivot ref, because
  those existed only to paper over this.
- A floor with no `authoredStage` adopts the canvas it is first opened at.
- **Rotation never changes the fit** (F1.8). Tokens rotate with the background in
  the same Group, so the image is always contain-fitted *unrotated*; framing a
  90/270 floor in the window is the Stage transform's job. It used to re-fit with
  the sides swapped, which slid every token off its spot on rotate. Floors saved
  at 90/270 under that old rule pin their scale in `authoredStage.fitScale`
  (alembic `d2a7f4c9e1b3`), which `computeBackgroundFit` honours.
- Floor and token `raw_data` are rewritten **whole** by the client, so each
  model carries the keys it doesn't understand in `rawDataExtra` and writes them
  back. A new raw_data key the client should read needs its own field.
- Walls and the fog mask are stored in **image pixels** instead, and convert
  through the fit — see below.

**Run a real session off the production build.** `npm run dev` is ~10× slower
per token move than `npm run build` + `npm run preview` (224 ms vs a 21.8 ms
median), because React's dev build is slow and `main.tsx` wraps the app in
`<StrictMode>`, which double-renders everything. Profile perf complaints
against the production build before believing them. The canvas is rarely the
culprit — it is React reconciliation (see "Play map on Pixi" for what a token drop
costs and why MapPage's children are memoised).

### Fog of war (map page)

Built 2026-09-22, closing `G6`. Three layers, each usable without the next:
manual reveal brushes, then walls + line of sight, then OpenCV wall detection.
See `I-FOG` in `checklist.txt`.

- **The live-session engine is `hooks/useMapSession.ts`**, not MapPage (PM1):
  the floor WS room, per-token vision memo, debounced explored-mask
  accumulator, undo/redo and every token / initiative / AoE / fog-brush
  action. MapPage and Play's Map pane both call it; MapPage adds only what
  the pane never shows (walls, grid, drops, sidebar, fullscreen) on top of its
  `mutateActiveFloorWithHistory` / `pushHistory`. Change map behaviour there.
- **Two coordinate spaces, and the split is the whole design.** Tokens, AoE
  shapes and the grid live in raw **stage** pixels. Walls (`types/fog.ts`) and
  the fog mask live in **image** pixels. Image space is what makes them survive
  a re-fit — a wall traced onto a boulder has to stay on that boulder. Convert
  with `utils/mapFit.ts` (`imagePointToStage` / `stagePointToImage`).
- **`MapCanvas` (`PixiMapCanvas`) owns the background fit** and hands it to the
  background, fog and walls in `map/render/`, so all of them read *the same* one. It derives from `authoredStage` (see the section above), not
  from the live canvas, which is what stops any of it drifting.
- `utils/fogMask.ts` — the explored mask is a **bit-packed boolean grid** over
  the image (~120 cells on the long edge), base64'd into `map_floors.raw_data`
  beside initiative. Not a polygon union: a union grows without bound as the
  party walks. `decodeFogGrid` returns `null` when there is no usable record at
  all (none, or no size), and an all-hidden grid when the stored mask is empty,
  malformed, or sized for a different image — a floor saved before fog existed
  must degrade to "nothing explored", not to garbage (pinned by `fogMask.test.ts`).
- `utils/visibility.ts` — angular-sweep visibility polygon. Recomputed only
  when a token moves or a wall changes, never per frame. ~3ms against 1300
  segments.
- Fog (`map/render/fog.ts`) is composited into its own render texture so `erase`
  (destination-out) erases *fog* and nothing else. Explored areas are punched
  partially (dim), live line-of-sight fully (clear); order matters.
- Fog defaults OFF. On the DM page every token is a sight source at the map
  default range (an explicit `visionRadius` wins, including an explicit 0 =
  Blind). Vision polygons are memoised PER TOKEN so moving one does not
  re-sweep the rest.
- **Two kinds of sight.** The DM's live view shows everyone's sight; the
  **explored mask and the player view use the party's only** —
  `isPartySightSource` in `hooks/useVisionPolygons.ts`: a token linked to a
  `relation === 'player'` creature, or one granted an explicit radius. A
  monster's line of sight must never become what the players can see.
- **Player view** (`pages/PlayerViewPage.tsx`, `/w/:w/c/:c/maps/:mapId/player`):
  a shell-less, read-only `MapCanvas` (`readOnly`) with opaque fog for a second
  screen, live over the same floor WS room. The DM page still renders fog
  translucent for itself, with its "preview as players see it" toggle.
- Walls persist to `map_floors.walls`, doors to `map_floors.doors` (JSONB,
  image pixels; closed doors block sight via `sightBlockingSegments`).
  `terrain` is still unused. Since Phase 7 a door may be `secret` (players get a wall while it is
  closed, `playerFloor`), and `map_floors.lighting` holds `{ambient, lights}` (`types/lighting.ts`),
  drawn by `map/render/lights.ts` between the background and the tokens - on demand, a frame loop
  only while a flickering light is on screen; DM "Lighting" toggle (`useMapLightingToggle`). Lights
  are visual only; fog stays the only sight rule. A map sent from the editor is updated on re-send
  by the rule in `services/battlemap_send.py` (see "Map editor" Phase 7).
- `Server/app/services/wall_detect.py` — OpenCV, server-side because the asset
  file is already on the server's disk. It **appends** candidates for the DM to
  correct, never overwrites. Control output volume by dropping short contours,
  **not** by raising the `approxPolyDP` epsilon: a heavily simplified contour
  straightens into chords that cut across open floor, inventing sight blockers.

**Performance rules this feature is built around** (it was unusable before —
see `FOG9`, and keep these when touching it):

- **Every store write re-renders the whole map page**, so anything that fires
  per token move must not write. Line-of-sight reveals accumulate into a ref
  and the store write is debounced (`FOG_PERSIST_DEBOUNCE_MS`). Nothing visible
  waits on it — the currently-visible tier draws from `visionPolygons` directly.
- **REST writes echo back to the sender over WS** (`manager.broadcast` has no
  sender to exclude on the REST path), so `applyApiFloorMetaPatch` keeps the
  previous `walls` / `fog` references when the content is unchanged. Rebuilding
  them from JSON gives a new identity, which invalidates the LOS memo and
  re-runs the whole sweep for a payload that did not change.
- **`syncFloorContentChange` sends only changed fields.** `walls` on an
  auto-detected map is ~25 kB; it must not ride along on fog-only PATCHes.
- **Prefer one scene node over many.** The explored mask is painted into a
  90×120 canvas and drawn as a single sprite, not one rect per cell run.
- **The Pixi layers diff their inputs by identity** (`map/render/*`), so a fresh
  array or object literal per render redraws the layer. Keep props stable.

### Battle-map library (Maps page > "Map library")

Built 2026-11-28 (`ML` in `checklist.txt`).

- **A library map is a `maps` row with `campaign_id` NULL** (alembic
  `a1c4e7b9d2f5`). That's the same rule as campaign-less creatures being the
  shared compendium. `GET /maps` without a `campaign_id` now *excludes* them.
  Browse them through `/map-library` (`api/routers/map_library.py`).
- **"Add to campaign" copies the map row and its floors, not the images.** The
  copy's floors point at the same `assets` rows. It starts with no tokens, walls
  or fog, and carries the library map's tags.
  `raw_data.librarySourceMapId` records where it came from. Since Phase 7 the copy also carries
  walls, doors and lighting; a library map saved from the editor is linked by
  `map_projects.library_map_id` (re-saving updates it), and `seed_map_library.py --prune` only
  touches maps with a manifest key.
- **Tags** use the shared `tag` vocabulary through `map_tag`, the same shape as
  `random_table_tag`. The namespaces are `env`, `site`, `encounter` ("good
  for"), `theme`, `light`, `season`, `feature`, `size` and `floors`. The order
  and colours are in `utils/mapTags.ts`. The filter rule is: values in the same
  namespace OR together, and different namespaces AND (`services/map_tags.py`).
  Those tags are meant to feed a future "suggest a map" feature.
- **Content pipeline.** Source images (git-ignored) are in
  `Database/Maintainance/assets/maps/library/<sha256>.<ext>`. Their metadata
  (name, floors, tags, description, creator, source URL) is in
  `Database/Maintainance/map_library/manifest.json`, which *is* committed. Run
  `scripts/seed_map_library.py` to re-seed; it's idempotent and keys on
  `raw_data.library.key`.
- **Licences:** most maps are Czepeku's free releases and Pinterest re-pins, so
  they're for personal use. Keep the images out of the Docker images and the DB
  backup, and keep each map's `source_url`.
- `GET /assets/{id}/thumb?size=240|480|960` is a disk-cached JPEG (OpenCV,
  stored in `assets/_thumbs/`). Use it for any browse grid. The originals are
  2-15 MB each.

### Edit history (World Manager > "Recently edited")

Built 2026-09-22; see `I-HIST` in `checklist.txt`. That view lists **changes**,
not entities - `entity_revisions` holds one row per create/update/delete/restore
of an article, NPC, homebrew creature or faction.

- **One generic table, and `entity_id` is not an FK.** It points at one of three
  tables depending on `entity_type`, and the row must *outlive* its entity: a
  delete whose history row cascaded away with it is the one change that could
  never be undone. Same looseness as `item_usage.item_id`, different reason.
- **`Server/app/services/revisions.py` is the whole engine** - snapshot, diff,
  summary, retention - and it is called explicitly from the three routers that
  own world content, never from an ORM event hook. A hook would also fire for
  the importer seeding ten thousand compendium creatures.
- **Diff by value, not by which keys were sent.** All three client stores PATCH
  a *full* payload on every save, so `exclude_unset` says "all of them" every
  time. Diffing values is also what makes a no-op save record nothing.
- `before_state` is a full column snapshot and is the only thing Restore reads;
  `changes` is display data (long text truncated, HTML stripped) and is the only
  thing the timeline reads. Restore rewinds the **whole** entry to that moment,
  so later edits to it are undone too - and it can recreate a deleted entity at
  its original id, which is why references to it survive.
- **Retention is 6 hours OR 500 rows per world, whichever is larger** - a row
  must fall outside *both* to be dropped. Pruning runs in its own transaction
  *after* the edit commits, so a failure there can never roll back the save.
  `GET /entity-revisions/policy` serves the numbers so the UI cannot state a
  stale rule.
- Campaign-less creatures are the shared compendium library, not one world's
  content, and are not recorded. Notes, maps, encounters and random tables are
  not tracked yet - adding one is a two-line router change plus an entry in
  `_TRACKED` and the router's `MODELS` map.
- **Whiteboard / tree articles** keep their doc type and canvas in reserved
  `field_values` keys `__docType` / `__canvas` (no column; `adapters.ts` lifts
  them into `Article.docType` / `Article.canvas`). A canvas autosaves every
  ~600 ms, so `revisions.py` folds canvas-only saves within 10 minutes into the
  previous canvas-only revision instead of flooding the 500-row retention.
- Deleting a creature/spell/item/faction/quest/bastion unlinks the articles
  that document it (`services/article_links.py`). Bulk deletes (a whole
  campaign) do not go through that path.

### URLs and slugs

Built 2026-11-28 (`R8`). URLs read `/w/eboron-the-last-war/c/the-last-war/maps/astral-observatory-gate`
instead of three UUIDs. **Code keeps using ids everywhere; slugs exist only in the address bar.**

- **Build every in-app URL with `routes/paths.ts`** (`worldPath`, `campaignPath`, `mapPath`,
  `playerViewPath`, `notePath`, `chatPath`, `articlePath` - ids in, `rest` like `'/play'` or
  `'?tab=plots'` appended). They take the slug from whichever store has the row loaded and
  fall back to the id, so they never wait. Never hand-write `` `/w/${...}` `` again.
- **Read route ids with `useRouteIds()`, never `useParams()`.** `routes/RouteIdsGate.tsx` is
  a layout route around every `/w/...` page: it resolves each segment (slug or legacy UUID)
  to its id - stores first, then `GET /api/slugs/resolve` - and rewrites a UUID URL (or a
  renamed entity's old slug) to the slug form with `replace`, so old bookmarks keep working.
  An unknown slug falls through to the page as-is, i.e. its usual "not found".
- Code that recognises a page by its path must use `pathHasSection` / `maskEntitySegments`
  (`routes/slugs.ts`): a slug can contain "play" or "home"; a UUID never could.
- **Server owns slugs.** `Server/app/services/slugs.py` - one `before_flush` hook (installed
  from `app/models/__init__.py`) slugs every ORM create and rename, so no router calls it.
  Lowercase ASCII, hyphens, <= 48 chars, collision -> `-2`, `-3`; `new` is reserved (it is a
  route). Uniqueness scopes (alembic `e1b5c8d2a7f3`, unique indexes): worlds global,
  campaigns and articles per world, maps / notes / session chats per campaign, library maps
  (campaign_id NULL) among themselves. `slug` is NULLable so raw-SQL seeds still insert; a
  NULL slug just means that URL shows the id (`seed_map_library.py` fills its own).
- Optimistic stores (notes, chats, articles, maps) copy the server's slug back from the
  create/update response (`adopt*Slug`), local state only.
- A rename changes the slug, and the old slug is not kept: a bookmark to it falls through
  to "not found". Slug history is not built.

### Map editor (ED, Plan/)

Phases 0, 0A, 1 and 2 built 2026-11-28; the plan is `Plan/` (README first), the server/client
contract `Plan/phase1-api-contract.md`. **Smooth beats features** - Plan/04 s6's charter is the
definition of done, measured by `cd e2e; npm run perf` (discrete GPU) / `npm run perf:igpu`.

- **Three layers, one direction.** `engine/` (PixiJS v8 host with context-loss *rebuild*,
  Camera, sparse mask tiles, distance field worker, Memory Governor, shaders) never imports
  React; `editor/core/` (document, commands, History, journal, tools, `Editor.ts`) imports
  neither React nor Pixi and is unit-tested in node; React (`components/editor/`,
  `pages/EditorPage.tsx`) only renders chrome and re-renders at most once per frame.
- **Every state change goes through `Editor.writeDoc` / `writeRaster`**, which apply, journal
  (OPFS, crash recovery) and mark dirty. Commands never mutate state another way - that funnel
  is what makes journal replay exact. Brush strokes write tiles live and record one
  `RasterCommand` at pointer-up.
- **The CPU copy is the truth.** Mask tiles are rasterised on the CPU and uploaded dirty-only;
  after a lost WebGL context / WebGPU device, `PixiHost` makes a fresh Application and the scene
  rebuilds from the editor. Never keep anything only on the GPU.
- **GLSL must start with `#version 300 es`** or Pixi compiles it as ES 1.0, `fwidth` fails and
  the shader silently draws nothing (WebGL only - WebGPU looked fine). The perf suite's
  "terrain actually draws" test exists because every frame budget passed while it was broken.
- **Coast edges are distances in world px** (`engine/shaders/terrain.ts`; `coast.ts` is the
  spike's): mask offset / mask gradient + noise. Scaling noise in mask units speckled soft
  brushes into islands.
- Projects are `map_projects` (world-scoped, slug per world) + content-addressed tiles on disk
  (`assets/_editor_tiles/<project>/<sha256>`). PATCH needs `If-Match: <revision>` (409 = the
  conflict dialog). Not in `entity_revisions`; they get snapshots instead.
- Export renders 2048² chunks to a backend job (`/jobs/export`) that stitches, writes the PNG
  and a 512² WebP pyramid (`/assets/{id}/pyramid/...`, Phase P streams it). The browser never
  holds the whole 8K bitmap.
- `/editor-spike` is the Phase 0 spike, routed only in dev or `VITE_EDITOR_SPIKE=1` builds
  (the e2e build sets it). Wonderdraft art: `Database/Maintainance/importer/wonderdraft/`,
  atlases in `assets/editor/atlases/`, rows via `scripts/seed_editor_assets.py`.
- Headless Playwright renders on SwiftShader (CPU). The perf projects and the editor flows use
  Chromium's new headless mode with the real GPU; on this laptop `--force_high_performance_gpu`
  is what reaches the RTX - by default Chrome uses the Intel iGPU.

**Phase 2 (terrain and coastline, ED2)**, built 2026-11-28:

- **Raster edits that aren't brush dabs** (lasso, paste, mirror, the wizard) go through
  `Editor.editRaster(layer, label, fn)` / `editRasterAsync(layer, label, prepare)`: one
  `RasterCommand` through the same funnel as a stroke. Inside `fn`, write only with the store's
  captured primitives (`writeRegion`, `replaceTile`, `stampDab`); `putTile`/`setTile` are for load
  and undo and skip the "before" capture, so an edit made with them can't be undone. While an
  async edit runs, the layer is busy (strokes refused; undo/save wait).
- **Distance field = GPU jump flooding** (`engine/GpuDistanceField.ts`, `jfa.ts`,
  `shaders/jfa.ts`): r16float signed world px (+ = sea, ±256) at 1:4, sub-texel seeds from a 2×2
  coverage grid (that is what removed the ring stair-steps), incremental per dirty rect. A
  one-time self-test per renderer compares it with the TS reference; failure, or
  `localStorage['worldwatcher-field'] = 'cpu'`, falls back to the CPU EDT worker
  (`distanceField.ts`, also the test reference). Shaders read it only via `fieldDistance()` and
  the `uFieldDecode` uniform, so both encodings work.
- **Look = theme + overrides** (`editor/core/theme/`): the 9 Wonderdraft themes as values only;
  `doc.themeId` + `doc.themeOverrides` (flat partial look) resolve to one shared uniform block.
  WD `coastline_style` ints map 0/1 solid, 2 glow, 3 ring, 4 ripple, 5 hatch, 6 dashes. Water and
  ground textures are served by `GET /api/editor-textures/{water|ground|patterns}/{name}` straight
  from the extracted art (never bundled; flat mean colour until loaded). Vignette/grade/paper is a
  filter in **canvas** space, so a chunked export matches the screen.
- **Landmass wizard** (`editor/core/procgen/landmass.ts`, `workers/procgen*.ts`): integer-hash
  noise only (no `Math.random`/`sin`/`pow`), every pixel computed from its whole-map position, so
  tile/worker splits are byte-identical and golden hashes pin each pattern. Changing the
  generator changes every saved seed's map - do it on purpose and update the goldens.
- **Big lasso jobs** (over ~128K mask px) run in `workers/raster.worker.ts`; tools: B/E land
  brush/eraser on atlas land (generic brush on paint layers), R / Shift+R raise/lower coast,
  L lasso, Ctrl+G wizard.

**Phase 3 (painting and freshwater, ED3)**, built 2026-11-28:

- **One layer can own several raster stores.** A texture layer keeps one R8 weight store per
  material: slot 0 is the layer id itself (so Phase 1 paint carries over), slot i is
  `${layerId}~m${i}` (`document/rasterIds.ts`: `rasterOwner`, `ownsRaster`). Edits that touch
  several stores use `Editor.beginMultiStroke` / `strokeStores` / `endStroke` or
  `editRasterMulti`: one `RasterCommand` per store, journaled per store, ONE undo step
  (`commands/multiRaster.ts`). Save, migrate, copy and layer delete keep the sub-stores, so
  anything that lists a layer's rasters must go through `ownsRaster`, not `=== layer.id`.
- **Splat** (`engine/shaders/splat.ts`, reference `paint/splat.ts`, `render/TexturePaintRenderer.ts`,
  order 4): up to 16 materials per layer (`params.materials`), four slot stores packed into one
  RGBA8 texture at upload; an unused set binds a shared zero texture, so it costs nothing.
  Noise-broken edges; anti-repetition = hashed rotation/scale/offset per tiling cell, blended only
  near cell seams. Materials: 12 generated ones (`paint/materialGen.ts`, integer-hash noise, 1024²
  seamless, made in `workers/materials.worker.ts`, golden hashes) + the 6 WD parchment grounds
  (`wd:<name>`, served by `/editor-textures/ground`). Flat mean colour until a texture lands, so
  **pixel tests must also await `scene.texturePaint.settled()`**. Like colour layers, a texture
  layer clips at draw time by `params.target` (atlas default land; battlemap always all) via the
  shared `engine/shaders/coastEdge.ts`, and `params.materialScale` multiplies each material's
  repeat (atlas default 0.25, battlemap 1).
- **Colour paint** is RGBA8 **premultiplied at 1:4** when the layer has `params.format = 'rgba'`
  (new layers and the default "Ground colour" layer); a layer without it is the old R8 mask x
  flat colour and still draws that way - no schema bump. `SparseMaskTiles` takes
  `channels: 1 | 4` and a per-store scale via `rasterStoreFormat()` (`paint/colourLayer.ts`);
  `inflateTile` detects R8 vs RGBA from the size. `stampDab` is R8-only - colour strokes write
  with `writeRegion`. `params.target` = land / water / all clips at draw time, never in the bytes.
  Blend modes (normal, multiply, screen, overlay, softLight) are per layer on its container;
  overlay/soft light need `useBackBuffer` on WebGL. Palettes are the theme's WD
  `groundColours` / `waterColours` plus recent colours.
- **Freshwater is ONE map-wide R8 mask**, layer kind `freshwater`, fixed id `FRESHWATER_LAYER_ID`
  in the water group, not deletable (`document/freshwater.ts`). Old documents get it from
  `ensureFreshwaterLayer(editor)` on first use (a journaled `writeDoc`, not an undo step).
  Shader order 7 (`engine/shaders/freshwater.ts`) multiplies by the terrain shader's own land
  edge, so freshwater over the sea draws nothing. Colours: theme keys `freshwaterColour`,
  `freshwaterOutlineColour`, `freshwaterOutlineWidth`, `freshwaterGlow` (`theme/freshwater.ts`).
- **Lakes and rivers** (`procgen/lake.ts`, `procgen/river.ts`) follow the landmass rules:
  integer-hash noise, every pixel from its whole-map position, golden hashes. Big ones run in
  their own workers (`workers/lake.worker.ts` over 32K mask px, `workers/river.worker.ts` over
  128K) and land with `replaceTile` inside `editRasterAsync`. A river's parameters are not kept
  (raster only, like WD): to change one, undo or erase it.
- Tools: B/E pick the texture or colour brush by the active layer kind, Shift+B / Shift+E the
  colour brush from anywhere, G bucket fill (land / water / region / lasso selection), I
  eyedropper (Alt while painting), W / Shift+W freshwater brush/eraser, K lake, Shift+K river
  (V stays Select, Plan/06). Automation: `material.*` + `splat.*`, `colour.*` + `palette.get` +
  `layer.setBlend`, `freshwater.*` + `lake.add`, `river.add/preview`.

**Phase 4 (stamps and scatter, ED4)**, built 2026-11-28:

- **Objects are a delta-edited set.** `doc.objects[layerId]` is `PlacedObject[]`
  (`document/objects.ts`): unordered, keyed by id; draw order is computed (`compareDrawOrder`: z, then
  y when the layer Y-sorts - default ON - then id). Optional fields are omitted when default. The ONE
  write path is `Editor.writeObjects(layer, {put, remove})`, journaled as `{t:'objects'}` - never
  `writeDoc` on `objects`, which would journal and undo the whole 50k array. One-shot edits:
  `editObjects(layer, label, delta)`; drags: `beginObjectStroke` / `objectStrokeAdd` (live) /
  `endObjectStroke` (one undo step). `onObjects(listener)` feeds the incremental consumers
  (`Editor.objectIndex` = rbush, `ObjectRenderer`). Deleting a stamps layer takes its objects in the
  same undo step. No schema bump: migrate just normalises objects.
- **One placement model**, `core/objects/geometry.ts`: anchor at (x, y), scale x `defaultScale`, flip
  about the anchor, rotate clockwise about the anchor. Hit tests, the renderer, transforms and scatter
  all use it.
- **Catalogue** `/api/editor-assets` (`routers/editor_assets.py`): search, `/batch` (for
  `AssetCatalog.ensure`), `/atlas/{pack}/{set}/{page}` serves the WD atlas pages from disk (never
  bundled), `/{id}/thumb` alpha PNGs, `/upload` into ONE global custom library (campaign_id NULL),
  `/rescan-packs` runs `scripts/import_wd_packs.py`. The client loads the stamp catalogue once
  (`assets/catalog.ts`, ~1.1 MB) and ranks locally (`assets/priority.ts`): **per-category fallback**
  (the user's call) - the best hit's category leads, inside a category community `wd-pack:*` <
  custom < wonderdraft < generated, each by `rankByUsefulness` (tableSearch.ts) with favourites as
  pins. The server list's own order (source only) is not what the browser shows.
- **WD custom-colour stamps carry their R/G/B keys in the sprite itself** (`mask == image`,
  `mask_source 'self'`): 0A's 298 "colour masks" were byte-identical tree copies. Only community
  trees with a distinct mask get `colour_mask_asset_id` (the shader doesn't read those yet).
- **Community packs**: folders or zips in `%APPDATA%\Wonderdraft\assets` (`WW_WONDERDRAFT_ASSETS`),
  `importer/wonderdraft/community.py`, source `wd-pack:<name>`, keyed on `raw_data.pack_key`, files
  in `assets/editor/wd-packs/`; `--prune` never runs on a missing root. Tested on a generated
  fixture (the folder is empty on this PC).
- **ObjectRenderer** (`render/ObjectRenderer.ts`, order 10): per layer, render-group **bands** keyed
  by (z, 512 px row of y) - with Y-sort = (z, y, id) that reproduces `compareDrawOrder`; plain stamps
  are batched sprites, only recoloured / HSV / tint / outline objects become a recolour-shader mesh
  (`engine/shaders/objectRecolour.ts`). Shadows: silhouettes per distinct shadow under the layer,
  ColorMatrix + Blur, Governor steps 2-3 drop the blur. Art pages are kept as CPU bitmaps (context
  loss rebuilds without refetching). `scene.objects.settled()` for pixel tests; `setHidden(ids)`
  for previews. **Any filtered container holding stamps needs a fixed `filterArea`**: the grade
  filter without one walked 50k bounds per frame (27 ms, 28 fps) - `syncLook` sets it to the
  canvas, which clips anything overhanging the canvas edge while grading is on.
- **Scatter** (`core/scatter/`) follows the procgen rules: one candidate per whole-map grid cell
  (C = D/2, D = spacing in 1/16 px), integer hashes only, greedy selection by hashed priority;
  density thins ACCEPTED points; ids `sc<seed>.<D>.<gx>.<gy>` so re-filling adds nothing. GPU
  (WebGL2 in the worker) runs only the Luby selection rounds, the CPU always does eligibility and
  finishes; byte-identical, goldens in `placement.test.ts` - changing hash/salts/cell size changes
  every saved forest. Self-test per worker; `localStorage['worldwatcher-scatter']='cpu'` forces CPU.
  Brush dabs run on the main thread with spacing clamped to radius/32; fills > 5,000 apply in
  5,000-object chunks per frame (still one step), > 250,000 are refused. WD defaults: scale/rate/
  density 1, **spray off**, Y-sort on.
- **Selection** is UI state (`objects/objectSelection.ts`, one per editor via WeakMap); every
  action is in `objects/objectActions.ts` (keys, panel, context menu and automation share it);
  set maths in `objects/transform.ts` (a mirror = negate rot + toggle flip). Ctrl+G groups only
  while the select tool has a selection, otherwise it is the landmass wizard.
- Tools: S stamp (ghost = the exact next seeded stamp, `core/objects/ghost.ts`), T scatter, Shift+T
  area fill (lasso / land / water / patch), E on a stamps layer = object eraser, V select, A asset
  browser. Drop shadows default OFF on atlas stamps layers and ON on battlemaps. Automation:
  `asset.*`, `stamp.place`, `objects.*`, `scatter.*`, `select.*`, `transform.apply`.

**Phase 5 (paths, shapes and regions, ED5)**, built 2026-11-29:

- **Vector items are delta-edited sets like objects.** `doc.paths` / `doc.regions` / `doc.shapes`
  (`document/vector.ts`) are unordered, keyed by id, and each item names its layer: paths and shapes
  live on `paths` layers (order 8, shapes under paths), territories on `regions` layers (order 9).
  Points are FLAT image-px arrays `[x0, y0, x1, y1, ...]` (territory automation takes `{x, y}`).
  The ONE write path is `Editor.writeVector(coll, delta)`, journaled `{t:'vector'}`; one-shot edits
  `editVector`, drags `beginVectorStroke` / `vectorStrokeAdd` / `endVectorStroke` (one step) /
  `cancelVectorStroke` (Esc restores, records nothing). `onVector` feeds `Editor.vectorIndex`
  (rbush) and the three renderers. Deleting a layer takes its items in the same step. No schema bump.
  **Writes inside a vector stroke don't `emit()`** (React hears once, at the stroke's end): a
  re-render of the editor page costs ~4 ms per move and ~30 ms for the first ("unsaved" badge),
  which was the whole of the drag's dropped frames. Overlays and renderers key on their own
  versions / deltas, never on `editor.version` - keep it that way.
- **Geometry is cached per item identity** (`core/vector/geometry.ts`, WeakMap): the spline
  (centripetal Catmull-Rom, `spline.ts`), the drawn line (resampled + wobbled, `wobble.ts`: integer
  hash, golden hash in `vector.test.ts`), smoothed territory outlines (Chaikin), shape outlines.
  Renderers, hit tests and tools share it; nothing is resampled per frame. Strokes of every kind
  (paths, territory borders, shape borders) are `strokeMesh.ts` strips, u = arc px / period.
- **Styles.** The 10 WD path strips and 4 border strips are served by
  `GET /editor-textures/{paths|borders}/{name}` (never bundled), loaded through
  `render/vectorTextures.ts`; the 5 textured styles (road, cobble, stream, cliff, wall) are generated
  (`core/vector/pathStripGen.ts`, integer hash, golden hashes) and offered in BOTH modes (the user's
  call). Defaults: atlas WD dashed 3 px ink brown, battlemap dirt road one square wide. Cobble /
  stream / cliff / wall carry their own colour - picking one sets the tint to white.
  `PathRenderer` merges consecutive same-style paths into one mesh per chunk (content-defined
  boundaries, so an edit rebuilds one chunk); `overObjects` paths draw above the stamps.
- **Territories overlap; the higher sort hides the lower inside itself at DRAW time** (the user's
  call): `RegionRenderer` gives each territory an inverse stencil mask of the higher territories on
  its layer that overlap it (`regionClip.ts`). Stored polygons are never cut. Only the same regions
  layer hides.
- **Coast snap (Shift) = the distance field's zero contour** (the user's call), traced with marching
  squares (`coastSnap.ts`) from `fieldReadback()`, installed by EditorScene as a provider
  (`coastProvider.ts`; node falls back to the TS JFA). Between two consecutive snapped points the
  edge follows the coast the shorter way round. Readback only when Shift is held / a snapped point is
  placed; the traced coast is cached per land version.
- **clipper2-js 1.2.4: `InflatePaths` (offset) and `Difference` / `executePolyTree` give wrong
  output** (checked 2026-11-29). Only `Union` (the lasso) is trusted. Don't build on the others.
- Drafts (ghosts) and hidden items are UI state in `core/vector/drafts.ts`; renderers draw a draft
  exactly like a real item. Selections: `pathSelection.ts`, the territory and shape tools' own.
- Tools: P path (click / drag freehand; Enter or double-click finishes, Esc cancels, Backspace
  removes the last point, click the first point to close; end points snap to path ends, Alt off),
  Shift+P edit points (drag, click the curve to insert, Del, X split, J join, arrows nudge), U shape
  (polygon / rect / ellipse, material fill + border, grid and corner snap), Y territory (Shift coast
  snap, area in units² and px²). Right-click menus for all three. Automation: `path.*` (+
  `path.styles`), `territory.*`, `shape.*`. Rivers are still raster (ED3a 5, the user's call).

**Phase 6 (labels and cartography overlays, ED6)**, built 2026-11-29:

- **Labels and overlays are two more vector collections** (`VectorCollection` gained `labels` and
  `overlays`): `document/labels.ts`, `document/overlays.ts`, the same `writeVector` deltas, journal
  record, strokes, Esc and layer delete as Phase 5, on `labels` / `overlays` layers. Listeners
  filter on `coll`. `VectorIndex` indexes both (label bounds from the layout, overlay bounds from
  `core/overlay/geometry.ts` with an `OverlayContext` = canvas size + units) and re-enters a family's
  labels when its real font metrics arrive (`onFontsChanged`). Typing in place writes NOTHING: the
  edited copy is `setLabelDraft` + `setHiddenVectors`, Enter / click-away commits one `editVector`.
- **A label keeps its own curve** (the user's call): WD `curve` (an arc) or `spline` points RELATIVE
  to x / y, so a move is just x / y. "Fit to path" copies a path's / territory's shape once.
- **Fonts = WD's 15, MSDF atlases built offline** (the user's call):
  `Database/Maintainance/.venv/Scripts/python.exe Database/Maintainance/scripts/build_label_fonts.py
  [--force]` (msdf-atlas-gen 1.4.0 fetched into `assets/editor/_tools/`, MTSDF 48 px/em range 16,
  Latin + Latin-1 + Latin Ext-A, GPOS kerning merged with fontTools) writes git-ignored
  `assets/editor/fonts/<fontId>.json|png`, served by `/api/editor-fonts`. `core/labels/fonts.ts` is
  the pure registry: until a family loads, `fontMetrics` returns an approximate stand-in so layout
  and hit tests work (the label doesn't draw yet); missing glyphs use the `default` font.
- **Layout** (`core/labels/layout.ts`, cached per item identity + metrics): glyph frames sit on the
  line MIDLINE at the advance centre; arcs and splines advance by arc length on each line's INNER
  edge, which is what stops letters overlapping on tight curves (tested with separating axes).
- **LabelRenderer** (`render/LabelRenderer.ts`, `overlaySlots.labels`, world space above the
  graded map, so labels are never vignetted): one MSDF shader (`engine/shaders/msdf.ts`, GLSL +
  WGSL) does fill, outline, glow and soft shadow - **no filters**. Meshes are content-defined chunks
  per layer that bind up to 8 atlases each (a mesh per font made ~one mesh per label and overflowed
  WebGPU's uniform buffer on export). Labels under a live stroke move to a small drag mesh until
  pointer-up (that made the iGPU drag smooth). `core/labels/extraLabels.ts` lets other renderers
  draw text through it (the scale bar's numbers). `scene.labels.settled()` for pixel tests.
- **Presets** (`theme/labelPresets.ts`): each WD theme's `label_presets` plus a derived core six
  (Country, Region, City, Town, Water, Terrain); battlemaps Room / Area / Note; a map's own presets in
  `doc.labelPresets` (writeDoc) override by id. Sizes are WD px at a 1920-wide map
  (`presetSizePx`).
- **Name generator** (`core/labels/names.ts`): random tables tagged `names:<kind>` by
  `scripts/seed_name_tags.py` (idempotent; it also creates three small original tables - Water,
  Terrain and Region names - the library had none). The roll is seeded integer-hash over the rows,
  client-side, golden-tested; accepting a name records a table use (campaign usage store on
  battlemaps, localStorage on atlas maps).
- **Render slots** (`EditorScene.overlaySlots`): traceUnder (just above the terrain - under the
  opaque background it could never show), gridUnder (look root, above territories) / gridOver
  (above the graded map), boxes (under the labels: a cartouche sits behind its text), labels,
  overlays (frame, compass, rhumb lines, scale bar), traceOver, measure. Phase 6 renderers push
  `regionRenderHooks`; `renderRegion` always hides trace + measure and hides the grid unless
  `scene.exportGrid ?? grid.exported`.
- **Overlays** (`render/OverlayRenderer.ts`, `core/overlay/nineSlice.ts`): WD 9-patch boxes and
  frames (`/api/editor-textures/{frames|boxes}` + `/_meta` margins; box margin x marginScale x long
  edge / 4096, frame ~3% of the long edge; WD frame centres are transparent, so none is drawn),
  catalogue compass roses through the object recolour shader (or a drawn rose), windrose rays as one
  faded mesh, the scale bar in `doc.canvas.units`. Canvas / unit changes refresh the overlay index
  via `vectorIndex.refreshOverlays()`.
- **Grid** (`core/overlay/grid.ts`, `render/GridRenderer.ts`): square / flat hex / pointed hex as ONE
  shader quad (fwidth AA, >= ~1 screen px, nothing regenerated on camera moves); `pxPerSquare` is a
  hex's flat-to-flat width. Ctrl+arrow nudges one cell on hex too. **Measure** (M) is view-only
  state per editor; **trace images** are uploaded `editor_asset`s on overlays layers, never exported.
- Tools: X label, Shift+X box, Shift+C cartography (compass / rhumb lines / scale bar / frame), M
  measure, # grid toggle, Map menu > Trace image. Automation: `label.*` (incl. `label.edit` for
  in-place typing), `name.*`, `font.*`, `box.*`, `frame.*`, `compass.add`, `windrose.add`,
  `scaleBar.add`, `overlay.*`, `grid.*`, `measure.*`, `trace.*`; `territory.add` `landOnly` keeps
  a rough outline on land.

**Phase 8 (atlas mode, ED8)**, built 2026-11-29:

- **Pins are the `pins` vector collection** (`document/pins.ts`): same `writeVector` deltas, journal,
  strokes, Esc and layer delete as Phase 5/6; ids start `n` (`VectorIndex` keys on the whole
  collection name - `paths` and `pins` share a letter). **Pin groups ARE `pins` layers** (group
  'overlay', top of the stack): `visible` = the toggle, `gmOnly` = a GM-only group, `params
  {colour, glyph}`; per map, a detail map copies its parent's groups. A pin stores `link {type, id}`
  only (article / npc / faction / quest / map / note / project) - **never a name**.
- **Links resolve live** (`editor/core/atlas/links.ts` `createLinkResolver` -> `POST
  /atlas/links/resolve`, `services/atlas_links.py`): one resolver per page batches per tick and
  caches; renderers key on `resolver.version`. It searches **every campaign of the world**
  (campaign chip); a deleted entity resolves `missing` ("missing link" badge). `player: true`
  redacts: article excerpt only when visibility is player/published, NPC name + portrait only,
  notes resolve missing. The editor re-resolves on focus and every 15 s (`editorLinks.ts`).
- **THE player filter is ONE pure function per side**: `editor/core/atlas/visibility.ts`
  `playerDocument` == `Server/app/services/atlas_visibility.py` `player_document`, both run
  `atlas/playerFilter.cases.json` (vitest + `tests/test_atlas.py`). GM-only layer -> gone with
  everything on it (tiles too); GM-only pin and note-linked pins -> gone; GM-only territory
  (secret faction) keeps its shape but loses `factionId` + `name` and draws in its OWN colour
  (RegionRenderer); trace images and `raw` -> gone. **Every player-facing read goes through it
  server-side** (`/atlas/projects/{id}/view?player=true`, `/player`) - never trust the UI.
- **Territory -> faction**: `RegionItem.factionId / gmOnly / detailProjectId`; colour from
  `factions.color`, else `factionFallbackColour(id)` (FNV-1a over a 12-colour palette, mirrored in
  Python, golden-tested on both sides).
- **Atlas page** (`pages/world/AtlasPage.tsx`, `/w/:w/atlas` and `/w/:w/atlas/:project` via
  `atlasPath`): hero = `worlds.hero_project_id`, else the newest top-level atlas map
  (`GET /atlas/worlds/{id}`); other top-level maps as cards; detail maps through outlines + the
  breadcrumb (`/atlas/projects/{id}/breadcrumb`). `?preview=players|gm` sets the preview toggle.
- **The light viewer** (`components/atlas/AtlasViewer.tsx` + `render/AtlasScene.ts`, lazy, ~49 kB)
  must never import the editor bundle - only the pure `editor/core/atlas/*`, `document/pins.ts`,
  `document/vector.ts` normalisers, `engine/PixiHost` and the play map's `map/render/background.ts`
  (pyramid streaming). Forced **WebGL2** (WebGPU init was ~600 ms of the first frame). Data from the
  light read `GET /atlas/projects/{id}/view` (pin/territory layer meta, pins, regions, canvas,
  renders) - never the whole document. Pins, labels, outlines live in a screen-space layer (a pan
  moves two containers); marker bitmaps per screen size x DPR (`pinTextures.ts`); glyph art is
  pure data in `editor/core/atlas/pinGlyphPaths.ts` (the editor's `PinRenderer` uses it too).
  Perf: `e2e/tests/perf/atlas.perf.spec.ts` (8K, 500 pins).
- **Publish** (`editor/io/publisher.ts`, `services/map_publish.py`): the GM render
  (`rendered_asset_id`) and, when any RENDERED layer is GM-only, a player render
  (`map_projects.player_asset_id`) drawn with `EditorScene.exportHiddenLayers` (each renderer's
  `containersFor(layerId)`); otherwise one `both` render. Pins are never rendered. A **render key**
  (`atlas/renderKey.ts`, incremental hash of only what changes the picture) decides render vs
  **stamp** (`POST /map-projects/{id}/publish/stamp`, refused unless the stored key matches);
  publish state lives on the asset's `raw_data.publish[projectId]`. WS room `map-project-<id>`:
  `project-saved` / `project-published` carry ids + revisions only (player-safe); the viewer
  refetches its own filtered view. Auto-publish runs on the editor's own back button only.
- **Detail maps** (`atlas/detailRect.ts`, `detailResample.ts` + worker, `io/detailMapIo.ts`): crop ->
  child project (`parent_project_id`, `document.parent`) at 8K long edge / 2x / 4x; land,
  freshwater and paint resampled bilinearly with integer weights (golden hash), paths + territories
  scaled, pin groups copied, stamps/labels replaced by a locked parent-render trace. One-shot;
  "Re-pull terrain from parent" is one undo step. Same layer ids as the parent, so re-pull maps
  stores 1:1.
- **.wonderdraft_map import** (`Server/app/services/wd_import/`, `POST /jobs/wonderdraft-import`,
  `GET /wonderdraft/maps` lists `%APPDATA%\Wonderdraft\maps` + backup): pure Python + NumPy,
  tiles written exactly as the client stores them. Missing assets: **auto-substitute** (the user's
  call; `policy.resolve_missing`: name tokens, WD category, WD before `bank:*`, size, hash tie-break;
  fonts by registry, else style class), report in `document.raw.wonderdraft`, never silently
  dropped. `doc.raw` is kept whole by migrate().
- **Asset bank** (the user's call): `Database/Maintainance/scripts/fetch_asset_bank.py` (idempotent,
  `--self-test` offline, licence checked per item; manifest + CREDITS.md committed, files
  git-ignored under `assets/editor/bank/`) -> 41 OFL Google Fonts (built by `build_label_fonts.py`,
  "More fonts" in `FontPicker`, `styleClass` per font), 4,180 game-icons (CC BY 3.0 - credit in
  `raw_data.credit`) seeded as `editor_assets` source `bank:game-icons` by `seed_asset_bank.py`
  (ranked after everything else), 22 CC0 textures as `bank:<name>` materials.
- `item_usage` is campaign- OR world-scoped (ED6a 13): atlas name rolls record per world.
- Tools: N pin (ghost, picker on place, drag, Del, right-click). Automation: `pin.*`, `pinGroup.*`,
  `territory.linkFaction`, `link.resolve`, `project.publish`, `atlas.setHero`, `detail.create`,
  `detail.repullTerrain`, `project.importWonderdraft`. The full **player view** (login etc.) is its
  own later phase - checklist "PLAYER VIEW (PV)".

**Phase 7 (battlemap mode, ED7)**, built 2026-11-29:

- **Walls, doors and lights are three more vector collections** (`document/battle.ts`): `walls` and
  `doors` on `walls` layers (group overlay, editor-only, never in the art), `lights` on `lights`
  layers; same `writeVector` deltas, journal, strokes, Esc, layer delete, VectorIndex (ids w / d / q).
  Walls/doors are the play map's `types/fog.ts` shape in **IMAGE px** plus `layer`, so send is a copy
  (`battle/toMapFloor.ts` `floorBattleData` strips `layer` / `candidate`). Edits touching both walls
  and doors (a door cutting a wall) go through `editWallsAndDoors` - one composite step. Lights: x/y
  image px, radii in **FEET** (5e bright / dim); the play map converts with `(grid_size / fit.scale) / 5`.
- **Floors** (the user's call): one project, `doc.floors[]`, every layer has `layer.floor` (omitted =
  the first floor). `Editor.activeFloorId` / `setActiveFloor` / `onFloor`; `addLayer` files new layers
  on the shown floor. `render/floorHider.ts` hides off-floor layers through
  `EditorScene.layerContainerSources` - **a renderer with per-layer containers must register there**,
  or floor hiding, `exportHiddenLayers` and `exportFloorId` miss it. Floor ops: `battle/floors.ts`
  (delete = one step via `Editor.deleteLayersWith`); switcher atop the layers panel, Alt+PgUp/PgDn.
- **Grid snapping for every battle tool** is `battle/snap.ts` (`vertex` / `edge` / `centre` / `any`,
  Alt off, Shift 45 deg); generic tools snap through `battle/battleSnap.ts` on battlemaps only.
  Squares only; hex battlemaps are ED7a.
- **Keys depend on the mode** (`Tool.hotkeyByMode`, `toolHotkey()`): battlemap W wall, Shift+W edit
  walls, D door, O light, Shift+O filter-mask brush; atlas W / Shift+W stay freshwater (rail-only on
  battlemaps).
- **Auto-walls APPEND candidates** (`WallItem.candidate` 'geometry' | 'opencv', dashed amber / violet
  until accepted, never doors): from the editor's geometry (`battle/autoWalls.ts`: paths / shapes
  with `blocksSight` - default on for the wall and cliff styles -, wall-category stamps, painted
  floor edges by marching squares) or from the render via `POST /api/wall-detect` (multipart, reuses
  `services/wall_detect.py`). Deduped against existing walls.
- **Lights** (`battle/lightMath.ts`, shared by editor and play map): `computeVisibilityPolygon`
  reused unchanged for occlusion (walls + closed doors, unless `ignoreWalls`), cached per light by
  position/reach + a hash of nearby walls; `starOrder` re-orders its ring (it mixes 0..2pi filler
  rays with atan2 rays, which a triangle fan lit twice). Flicker is integer-hash. Editor:
  `render/LightRenderer.ts` (light map render texture, `engine/lightMap.ts`, `shaders/light.ts`).
  **Lights are never baked into any render** - the play map draws them live. Visual only: they do
  not gate sight (PV10).
- **Filter layers** (kind `filter`, in `RASTER_KINDS` so the mask is saved/journaled but never drawn
  as paint): night / mist / underwater / vignette / grade as blend-state quads (`shaders/filterFx.ts`,
  no Pixi filters). The R8 mask = layer id marks where the filter is REMOVED (empty = whole map).
  Night composites with the live light map. On send `scene.exportSkipNight` drops night - the floor's
  night strength becomes `lighting.ambient` (`floorAmbient`) so play-map lights cut through it.
- **Send to campaign map** (`io/battlemapSend.ts`, `POST /map-projects/{id}/send`,
  `routers/battlemap_send.py`): each floor rendered full size through the export job's `floor`
  variant (pyramid, no project column); `sendGeometry` pins `authoredStage` = image x k (+ offset
  shift) with `fitScale` k = grid_size / pxPerSquare - the grid-alignment proof is in
  `battle/battle.test.ts`. Floors match `map_floors.raw_data.editorFloorId`. **The re-send rule is
  `services/battlemap_send.py`**: image / size / grid / authoredStage replaced; tokens, initiative,
  fog and other raw_data kept; walls / doors / lighting replaced silently when the map page has not
  changed them since the last send (hashes in `raw_data.editorSend`, door `open` excluded), else 409
  and the dialog asks Replace / Keep / Merge per floor; door open state kept by id. A floor deleted in
  the editor stays on the map. Broadcasts `floor:updated` + `map:updated`.
- **Library** (`POST /map-projects/{id}/library`): a `maps` row with campaign_id NULL linked by
  `map_projects.library_map_id` (alembic `d8e3f1a6b2c9`) - re-save UPDATES it (and drops library
  floors deleted in the editor). World-level battlemaps too. `GET /map-sources?map_ids=` tells the
  Maps page / encounter dialog which maps came from a project ("Edit in editor").
- **Player-safe floor data is ONE pure function per side**: `battle/floorVisibility.ts` `playerFloor`
  == `services/floor_visibility.py` `player_floor`, shared `floorFilter.cases.json`. A closed secret
  door becomes a wall with an opaque id (FNV-1a), GM-only lights go. `GET /maps/{m}/floors/{f}/player`
  and `PlayerViewPage` use it. `player_document` (atlas) empties walls / doors / lights.
- **Universal VTT** (`battle/dd2vtt.ts`, `io/vttIo.ts`, `routers/vtt.py`): `.dd2vtt` per floor at a
  chosen px per grid (default 100), picture via the export job's `file` variant, written server-side
  in streamed base64 under `assets/_vtt/` (swept after 1 h). Import makes a new battlemap with the
  picture as a locked stamps object (editor asset kind `map-image`, kept out of the stamp browser)
  plus walls / doors / lights. Format losses (secret doors, bright radius, flicker) are listed in
  dd2vtt.ts.
- **Art priority on battlemaps** (`assets/priority.ts` `BATTLEMAP_SOURCE_RANK`): community packs ->
  your PNG packs (folder drop / "Upload a folder", category guessed by `assets/packUpload.ts`) ->
  generated -> WD overland -> icon bank, per category. New generated materials flagstone, planks,
  water (appended - existing ids and goldens unchanged); a battlemap's floor layer starts with them.
- Automation: `wall.*`, `door.*`, `autoWalls.*`, `light.*`, `lights.preview`, `filter.*`, `floor.*`,
  `project.sendToMap` (returns `{status:'conflict'}` rather than failing), `project.saveToLibrary`,
  `vtt.preview` / `vtt.export` / `vtt.import`, `app.location` (path + whether a play map is up with
  its background drawn - check it after `app.navigate`, pages redirect). `renderRegion` takes an
  optional scale.
- **Stale stores bite after outside writes.** A send invalidates the campaign's maps
  (`invalidateCampaignMaps`, else "Open map" fell back to the list), and MapPage reloads the campaign
  list once (`refetchCampaigns`) before calling a resolved campaign "not found" - found in the shell,
  which keeps one window (and its stores) across tests.

**Phase 9 (polish, soak and performance, ED9)**, built 2026-11-29:

- **Snapshots / templates / themes are server rows** (alembic `b4f9e2a7c3d1`). Snapshots: manual ones
  kept until deleted, `auto` ones (before a restore - the server takes it -, a canvas resize, a
  re-pull) pruned to 10 per project; a restore is not an undo step, its automatic "Before restoring"
  snapshot is what reverses it. `POST /map-projects/{id}/duplicate` and `/template` copy the tiles the
  document references by **hard link** (`services/project_copy.py`); templates are GLOBAL
  (`map_project_templates`, tiles in `_editor_tiles/_templates/<id>/`, no index table - the document is
  the index) and flows that make one must `scratch.track('map-templates', id)`. The 4 built-ins
  (Continent, Archipelago, Dungeon floor, Tavern) are automation recipes
  (`editor/core/templates/builtins.ts`), not rows. Saved themes: `editor_themes`, global, `data` is a
  `.wwtheme.json` body owned by `editor/core/theme/themeFile.ts` (also imports WD theme files).
- **Deleting a world / campaign cascades** (16 FKs that were NO ACTION, ED7a 16) and a world delete +
  a periodic sweep (`ww_editor_tile_sweep_interval_s`, 6 h) + a sweep on project open remove orphan
  tile folders and stray files.
- **Canvas resize / crop** (`core/canvas/resize.ts` maths, `resizeCommand.ts`): ONE history group -
  clear stores, doc patch (`writeDoc` swaps every raster store for a fresh one when the canvas size
  changes), remapped tiles, object + vector commands; offsets snapped to 8 px so 1:4 stores move whole
  mask px. The scene is built for one canvas size: `EditorScene.stale` skips frames and EditorPage
  remounts the canvas (`key={canvasKey}`). `docOps.resizeCanvas` saves + snapshots first.
- **Minimap** (`EditorMinimap.tsx`, maths `core/view/minimap.ts`): a 256 px `renderRegion` on idle, at
  most every 2 s and only after an edit (`writeSeq`) - never per frame; the viewport rect is a style
  write on a camera-version compare.
- **Export options** (`ExportOptionsDialog.tsx`, `editor/io/outputService.ts`): format / quality,
  1K-8K, 16K experimental (2x of 8K; `GET /jobs/export/estimate`; refused under 3 GB free disk; WebP
  can't go past 16383 px), region, layer subsets, grid, floor, credit line. Only a whole-map native
  PNG of every layer replaces the project's render + pyramid; everything else is a `file` export.
  `renderRegion` suspends drafts and in-place label edits (`suspendVectorDrafts`). **Print tiles**:
  `services/print_tiles.py` writes the multi-page PDF page by page (`POST /jobs/print`), mirrored by
  `core/print/printTiles.ts`; pinned by the same cases on both sides.
- **Custom brushes**: tip masks (`engine/dabTip.ts`) branch to `stampTipDab`, so the round dab and its
  goldens are untouched; jitter is an integer hash of the dab's world position (replay exact). The
  texture brush's entry is `SplatStroke.dabs(list)` - pass 1 coverage per dab (tips go here), pass 2
  weights from the final coverage; `dab()` must stay `dabs([d])` (equivalence test).
- **Save as stamp**: `EditorScene.renderObjectsOnly` -> trimmed PNG, anchor bottom-centre, custom library.
- **Keys go through ONE resolver** (`editor/core/keymap/`, `components/editor/editorKeymap.ts`):
  keyboard handling, tooltips, status bar, `?` sheet (= the Preferences UI, `EditorShortcutsDialog`) and
  the palette. Bindings are per mode (atlas / battlemap / both), one per key per mode, clashes offer a
  swap, browser and shared keys are refused. `useEditorUiStore` is persist **version 2** - add fields to
  `partialize` + `merge`; version-1 records still load (`editorUiStoreLegacy.test.ts`).
- **Command palette** = the app's `CommandPalette` with the editor's "This page" commands
  (`EditorUxHost.tsx`): every tool, page action and automation command; `automation/paletteForms.ts`
  decides run-direct / schema form / hidden. **Tour**: `TutorialOverlay` takes a page's own steps
  (`editorTour.ts`), skipped under `navigator.webdriver`.
- **Engine fixes**: object strokes no longer emit to React per write (`beginObjectStroke({loud})` for
  panels that read objects live) and journal at most once a second; `Editor.cancelObjectStroke` (Esc);
  `Tool.onLeave` / `Editor.pointerLeave` for ghosts and previews; stamp art LRU (`render/artLru.ts`,
  GPU 1/4 of the budget, CPU 768 MB); WebGL back buffer only while an overlay / soft-light layer
  exists; light map counted in `gpuBytes()`; a mouse is full pressure (`tools/pressure.ts`).
- **The soak** (`e2e/tests/soak/`, the release gate): `npm run desktop:soak` (editor + play map, 60
  min each, RTX, inside the shell), `soak` / `soak:igpu` (browser; `SOAK_MINUTES`), `soak:unit` for the
  pure verdict (`evaluate.ts`). Samples every 30 s through `soak.sample` (heap after GC, gpuBytes vs
  budget, tile cache, undo RAM/disk, Governor, frame p50/p95, DOM) and forces a context loss every 10
  min with `debug.loseContext` + a pixel check. Reports in `e2e/soak-results/<run>/report.html`.
  **It found a pre-existing WebGPU bug** on its first runs: emptying a whole land tile reset `uLand` but
  left `uLandSampler` on the destroyed source's style, and the bind group failed every frame after -
  `editor-land-undo.spec.ts` pins it. When a tile's source is released, reset EVERY binding to it.
  **And a leak from Phase 6:** `Editor.dispose()` never detached its `VectorIndex` from the
  module-level font registry (`onFontsChanged`), so every editor opened in the tab stayed alive -
  doc, rasters, undo - ~100 MB per project switch. `dispose()` detaches both indexes now
  (`Editor.test.ts`). **Anything that subscribes to a module-level registry must unsubscribe on
  dispose**; to find a retainer, count instances with CDP `Runtime.queryObjects` (release the
  object group, or the probe itself retains them) and trace a heap snapshot.
  Soak content must stay bounded: raster paint goes to a fixed central region, or growing
  coverage reads as a GPU / tile-cache "climb". The release gate was run at `SOAK_MINUTES=15` per
  spec (the user's call, 2026-11-29; 15 is the shortest that keeps the heap checks binding - they
  need 10 measured minutes); `npm run desktop:soak` alone is the full 60.
- **Play-map context-loss rebuild was broken** (EDPa X3): tokens / the background drew textures the
  old app had destroyed. `tokens.ts` re-cuts destroyed cached textures, `background.ts` skips Pixi's
  texture cache; `playmap-rebuild.spec.ts`.
- Automation: `snapshot.*`, `project.rename` / `duplicate` / `saveAsTemplate`, `template.list` /
  `start`, `canvas.resize` / `crop`, `minimap.set`, `theme.save` / `apply` / `export` / `import` /
  `saved`, `project.export` {scale, size, region, layers, includeGrid, experimental16k, format, ...},
  `print.tiles`, `stamp.fromSelection`, `brush.*`, `hotkey.*`, `palette.open`, `tour.start`,
  `app.answerConsent`, `soak.sample`, `debug.loseContext`. The bridge re-sends a request lost to a page
  reload once the renderer reports `bridge.ready`.

### Globe and unexplored blackout (GLB, Plan/10)

Sessions 1-3 built 2026-11-30 (GLB1-GLB9, then the GLB-S3 leftovers).

- **Unexplored = one R8 mask layer** (`document/unexplored.ts`, kind `unexplored`, fixed id,
  atlas only, 255 = hidden, 1:4). Added by `ensureUnexploredLayer` (journaled, not an undo step);
  `installUnexploredGuard` re-adds it if undoing an older overlay-group patch drops it while the
  mask still has tiles. Drawn by `UnexploredRenderer` in `overlaySlots.unexplored` (above labels
  and overlays). **`renderRegion` leaves it out by default**; only the publish's player pass sets
  `exportUnexplored = 'player'`. Players always get it, whatever the GM's eye toggle says.
- **Player rule 8** (`playerDocument` == `player_document`, shared cases): an `isUnexplored(x, y)`
  sampler drops pins and labels under the mask and territories / detail links entirely under it.
  The server builds it from the tiles on disk (`services/unexplored_mask.py`, a missing tile =
  hidden). Any hidden pixel forces the GM / player publish split (a `both` stamp is a 409).
- **Globe maps** are `canvas.projection = 'equirect'` at 2:1. `landmass.ts` samples 3D noise
  (`procgen/noise3.ts`) on the sphere for them; the flat path and its goldens are untouched.
  Make globe-ready = the canvas resize command + `ResizeExtras` (one undo step).
- **Globe view** (`render/GlobeView.ts`, maths `core/globe/globeMath.ts`, shader
  `engine/shaders/globe.ts` - the last two import nothing editor-side so the Atlas viewer can use
  them): its own Pixi stage swapped in, a mipmapped render texture of the whole map (8192 on the
  High profile, else 4096; Governor steps it down) redrawn in 1024² dirty tiles nearest the view
  first, <= 4 ms a frame, via a `'globe'` dirty channel on `SparseMaskTiles` plus object / vector
  bounds. Tools opt in with `Tool.globe`; `CanvasInput` maps points through an `InputProjector`.
  **Perf runs need the profile set**: `globe.perf.spec.ts` forces High on `perf` (else e2e gets
  Balanced and measures the 4096 texture).
- **Anything that anchors UI to a map point goes through `imageToCanvas` / `canvasToImage`**
  (`globeState.ts`), never `editor.camera` alone: on the globe that camera is only the tangent at
  the centre. Pin hit tests run in screen px against each pin's projection (`hitPinOnGlobe`); the
  pin name tag is redrawn by GlobeView (`PinRenderer.tagTarget`, shared `createPinTag`). An in-place
  label edit / style preview keeps its draft in the globe texture (`beginRegionRender({keepDraft})`);
  the X tool's placement ghost does not.
- **Previews on the globe are NOT in the globe texture** (redrawing tiles per pointer move costs a
  whole-world draw per tile): `render/GlobeOverlays.ts`, owned by GlobeView, projects the stamp
  ghost (ObjectRenderer's ghost container rendered to a small texture, laid on a 12×12 sphere mesh),
  lake shoreline, river course and the label caret / selection (`LabelToolOverlay` / `RiverOverlay`
  take a flat or globe view; maths `core/globe/overlayView.ts`). Redrawn only on a camera or data
  change. Pins under the Unexplored mask draw at 0.4 for the GM (flat and globe, player rule's
  `maskSampler`, resampled on mask / pin version).
- **Brushes on the globe** (`core/globe/globeBrush.ts`): while the globe shows, a dab is the exact
  spherical cap (`engine/sphereCap.ts`, `Dab.sphere` -> `maskTiles.stampSphereDab`; columns limited
  to one half-open period so a dab and its seam copy never write the same pixel; over a pole it
  covers every longitude). The older ellipse (`Dab.stretchX` -> `stampEllipseDab`) and the round dab
  keep their goldens. Copied at x ± W when it crosses the seam (same RasterCommand; `seamNoise` keeps
  a rough edge continuous), and `SphereStrokeSampler` spaces dabs on the sphere the short way round.
  Colour / splat / coast / scatter / legacy R8 dabs take the cap; the coast filter stretches its disc
  per row and reads wrapped (`regionOps.ts` `coastDabSphere`). Lake (K) takes `LakeParams.stretchX`;
  bucket fill floods across the seam (`FillJobInput.wrapX`); area-fill lassos unwrap as drawn. Flat
  strokes on globe maps are unchanged. `globe.stroke` automation drives the real pointer path.
- **Seams (equirect only; flat byte-identical)**: the JFA field and CPU EDT take `wrapX`
  (`EditorScene.fieldWrapX` follows `canvas.projection`); coast / unexplored noise lattices and
  every texture repeat are snapped so W is whole periods (`coastNoiseW`, `coastWrapSize`, the width
  rides `uParams2.w`); objects and vectors overhanging an edge are drawn again shifted ±W
  (`core/globe/seamWrap.ts`, `EditorScene.drawWrapped`, used by globe tiles AND `renderRegion`);
  scatter cells, rivers and lakes wrap; so do lasso / polygon scatter regions and the GPU Luby
  selection (its self-test has two globe cases), territory coast snap (`coastSnap.ts` `wrapX`), the
  GPU field self-test (a wrapped pass) and the Unexplored noise (each octave periodic in W - no
  cross-fade). A projection flip takes effect live (`syncFieldAddressMode`). Wrapped copies keep
  layering: `drawWrapped` draws each slot in place then shifted before the next slot. **Exports of
  equirect maps leave out the vignette and use periodic paper grain** (grade stays) - the published
  render is what the Atlas globe wraps. `editor-globe-seam.spec.ts` checks first vs last column on
  WebGPU and WebGL2. The 1 px line you may see at lon 180 is the graticule's meridian; the
  horizontal dashes off every coast in the Adventure theme are its `water_hatch` coast style.
- **Atlas page globe** (`components/atlas/render/AtlasGlobe.ts`, `globeTexture.ts`): Flat | Globe
  on `projection: 'equirect'` views, `?view=globe` (via `atlasPath`). Texture from the published
  render's pyramid (player render for players), 8192 on a discrete GPU else 4096; pins / detail
  outlines projected and clickable; the 1:16 mask hides outlines and names. GLSL only - the viewer
  stays WebGL2 and editor-free (`viewerChunk.test.ts` walks its import graph). `/children?player=true`
  drops detail maps entirely under the blackout server-side (`rect_fully_unexplored`). The view
  carries `unexplored {fraction, style}` (cos-latitude area on globes); the GM-only
  `/atlas/projects/{id}/unexplored/summary` counts what the blackout hides by running the player
  filter with and without it - **gate it when players get logins (PV)**. The player-preview toggle
  refetches in place (the viewer is keyed by map only), so both cameras survive it.

### Atlas usability pass (AU, checklist "ATLAS EDITOR USABILITY")

Built 2026-11-30 after the DM called the editor unusable. Rules it set:

- **A tool that does nothing visible must say why** (`editor.notify`), and a tool that needs a layer
  makes it on first use (texture brush, scatter / area fill, like stamp / path / label). Freshwater,
  lakes, rivers and elevation draw on land only - by design - and say so over the sea.
- **The rail is categories** (`editor/core/tools/toolCategories.ts`): one button per category, the
  active category's tools in `EditorToolStrip` atop the options panel (`tool-<id>` test ids live
  there; rail buttons are `toolcat-<id>`). A new tool goes into a category - the unit test fails
  otherwise - and gets an icon in `components/editor/ToolIcon.tsx`.
- **Elevation** = one R8 `elevation` layer (fixed id, water group like freshwater, land scale so it
  shares the land's tile keys); raise / lower dabs ACCUMULATE (`maskTiles` modes `raise` / `lower`,
  `dabNext`); display (contours, spacing, hill shade, tint) is layer params; shading uses a Sobel
  slope over +-1.5 texels because a 1-texel difference of 8-bit heights draws stripes.
- `e2e/tests/flows/editor-atlas-explore.spec.ts` (skipped unless `EXPLORE_DIR` is set) drives every
  rail tool on a sea map and a land map and writes a report + screenshots - rerun it after adding
  tools.

### Editor chrome (UI, Plan/11)

The calm redesign of the atlas editor and the Atlas page, `UI` in `checklist.txt` (AU8), built in
sessions from 2026-11-30. It **replaces Plan/06 §1 "Screen layout"** for atlas maps; battlemaps
follow it where nothing is atlas-only (Plan/11 §3.12). All ten sessions (UI0-UI10 + leftovers) done.

- **One home per control** (§3.1): view state lives on the canvas, item properties in the
  inspector, map operations in the Map menu, output in the Publish button. Keys and Ctrl+K are the
  alternate routes, never a second button. Before adding a button, ask which of those it is.
- **Tokens, not literals** (`theme/editorTokens.ts`, on the MUI palette): `editor.chrome` /
  `chromeBorder` for the top bar, rail, inspector and status bar; `editor.glass` / `glassBorder` /
  `glassBlur` / `glassShadow` for anything floating over the map; `atlas.desk` / `deskGlow` /
  `parchment` / `displayFont` for the Atlas page AND the editor's canvas surround (one desk, so
  the two pages read as one app). No new hues - every value was already hard-coded somewhere.
  Sizes stay in `theme/layout.ts` (`EDITOR_INSPECTOR_WIDTH`, `EDITOR_CHAT_WIDTH`,
  `EDITOR_VIEW_CLUSTER_HEIGHT`, `EDITOR_MINIMAP_SIZE`, `EDITOR_CANVAS_CHROME_*`).
- **The inspector is three tabs** (`EditorInspector`, su(320); `EDITOR_PANEL_WIDTH` is gone):
  **Tool** (the category's strip · the tool's name + key · the layer chip · its selection card ·
  the essentials · More ▸), **Layers** (`EditorLayerPanel`, the battlemap floor switcher atop it),
  **Style** (`StylePanel` = the old Look and Grid panels: theme tiles, then Coast · Water & depth ·
  Land · Freshwater · Finish · Grid as accordions, **one open at a time**). Only one tab's controls
  are on screen at rest, which is what makes T2 reachable. The tab is remembered per map mode.
- **Essentials first** (§3.4 principle 4): `editor/core/tools/toolEssentials.ts` names the **≤ 6**
  controls a tool shows at rest - pure data, unit-tested (every tool in `TOOL_ORDER` has an entry).
  An options component wraps each control in `<ToolField id="…">` (`components/editor/ToolFields.tsx`
  - context, not child inspection, because a tool's controls are spread over several components and
  must share ONE disclosure); an id the table does not list renders only under "More ▸", remembered
  per tool. **A new tool needs a row in that table and a new control needs a `ToolField` id** -
  `editor-atlas-usability.spec.ts` walks every rail tool and fails if one shows more than six.
  Captions, warnings and progress are not controls and stay unwrapped (the AU "nothing silent" rule).
- **The layer chip replaces the "On layer: X" caption** (ED5a 8): `ToolHeader` names the layer the
  tool will write to, and picks another of the kinds in `tool.layerKinds` - or makes one. A
  selection opens in the shared `SelectionCard`, **above** the essentials.
- **The rail is 12 categories in journey order, in three bands** (land → relief → water │ paint →
  symbols → paths → regions │ labels → cartography → pins → unexplored), `band` on each
  `ToolCategory`. D9: there is no Pan & zoom category - pan is Space / the middle button, zoom the
  wheel and the view cluster, and both keep H / Z and the palette through `RAIL_HIDDEN_TOOLS`
  (a tool in neither a category nor that set still falls into "More tools"). Measure moved to
  Cartography. D7: the legacy R8 brush / eraser are off the **atlas** rail (B / E still reach them
  on an old R8 layer; battlemaps keep them). The landmass wizard is the Land strip's ✦ action, not
  a rail button - it is an action, not a mode. D19: an atlas map with no land yet opens on the land
  brush, whatever tool was used last.
- `useEditorUiStore` is persist **version 3** (`inspectorTabByMode`, `toolMoreOpen`, `styleSection`
  joined v2's keymap and friends) - add fields to `partialize` AND `merge`; v1 and v2 records still
  load (`editorUiStoreLegacy.test.ts`, which also pins that zustand resolves `localStorage` once per
  store, so a test must reuse one storage object).
- Testids UI2 moved: `look-toggle` / `grid-toggle-panel` / `look-panel` / `grid-panel` are gone, for
  `inspector-tab-{tool,layers,style}` and `style-section-{coast,water,land,freshwater,finish,grid}`.
  `tool-options`, `tool-strip`, `tool-<id>`, `layer-panel`, `theme-<id>`, `theme-manager-open` and
  every `look-*` / `grid-*` field id stayed. e2e opens a tab through
  `e2e/tests/flows/editorUi.ts` (`openInspectorTab`, `openStyleSection`), not by clicking raw ids.
- **The Layers tab is a `role=tree`** (UI3, ED9a 13): `EditorLayerPanel` renders rows from the pure
  `editor/core/document/layerTree.ts` (`buildLayerTree`, `moveFocus`, `layerItemCount`,
  `canMoveLayer` / `canDeleteLayer` — unit-tested), with a roving tabindex. Keys: arrows walk it
  (group headers included), ←/→ collapse a group or go to the parent, Enter activates, Space
  shows/hides, `L` locks, `G` GM-only, `F2` renames, Alt+↑/↓ move within the group, Del asks first,
  Shift+F10 opens `LayerContextMenu`, Alt+1…8 jump to a group. **Every key the tree handles must
  `preventDefault` + `stopPropagation`** — `editorKeyBlocked()` does not block a focused `div`, so
  an unhandled Space would reach the window listener and switch tools. A **group's collapsed state
  is component state, not `doc.groups[].collapsed`**: a view toggle must never be an undo step.
  Rows are calm (eye · name · count at rest; lock / GM / move / delete on hover or focus; permanent
  🔒 / GM badges), and the active layer's details are a card UNDER the list (`LayerDetailsCard`),
  never inside the row. New testids: `layer-group-<group>`, `layer-context-menu`, `layermenu-*`,
  `layer-delete-confirm`, `layer-details`; `layer-<id>` and every aria-label stayed.
- **A texture layer's slot index is three things at once** (ED3a 4): the index in
  `params.materials`, the `~m<i>` raster store, and the splat shader's slot. So removing or moving
  a material has to renumber the stores — `paint/texturePaintActions.ts` `removeMaterialSlot` /
  `moveMaterialSlot` do it through `editRasterMulti` plus the doc patch inside ONE history group,
  copying tiles with `replaceTile` (only that fires `beforeWrite`, which is what undo captures) and
  emptying the old tail store (save uploads every store a live layer owns, in range or not). A
  locked or hidden layer refuses rather than half-applying. Automation `splat.removeMaterial` /
  `splat.moveMaterial`; the Layers tab shows the row list (`MaterialList`), the Tool tab keeps the
  compact swatch grid.
- **Sea depth bands are a shader pass, not a raster** (AU5): the sea steps by distance from the
  coast using the SAME signed field the coast FX read, so a map that never turns them on costs
  nothing. `editor/core/theme/depthBands.ts` is the **reference** and the GLSL and WGSL in
  `engine/shaders/terrain.ts` mirror it — change one, change all three. Look keys `depthBands`
  (0..1 strength; **0 is off** and the Style switch flips it), `depthCount`, `depthSpacing`,
  `depthStyle`, `depthShallow`, `depthDeep`, with each theme's shallow/deep taken from its own
  water palette. The field saturates at 256 world px, so bands past that merge.
  **A new look uniform must be appended to FOUR struct copies**, because the look group is shared:
  `terrain.ts` (WGSL struct + the GLSL uniform list), `coastEdge.ts` `LOOK_UNIFORMS_WGSL` and
  `freshwater.ts`'s own copy — plus `LOOK_UNIFORM_NAMES` and `TerrainLook.writeUniforms`.
- **The top bar is eight controls** (`EditorTopBar`): Back · title block · Map ▾ · View ▾ · undo ·
  redo (+ History ▾) · output split button (+ its ▾), with ✦ Map chat joining in UI8. A split
  button's ▾ carries `data-split-of` so the audit counts it with its button, which is how the plan
  counts it. **The mode and the save state are the title's subtitle, not chips** -
  `data-testid="save-status"` with the same `data-status` moved there.
- **`EditorCanvasChrome` owns the bottom-right corner as ONE column**: progress cards
  (`EditorToasts`) · minimap · globe options · view cluster. Nothing there may position itself -
  the publish card used to pin itself bottom-right and sat on the minimap for a whole publish
  (target T7). New floating chrome goes in that column.
- **`EditorViewCluster`** is zoom · fit · grid · minimap · Flat|Globe · the players eye (and
  Lighting on battlemaps). Every button runs a **keymap binding** through the page's `run()`, so
  the key, the View menu item and the button are one code path.
- **No menu writes a key as a literal** (target T6): hints come from `useEditorKeymap().keyFor()`
  through `<MenuKey>` or `withKey()`, and `components/editor/menuKeys.test.ts` scans the chrome
  files and fails the build on a chord literal. A key that genuinely cannot be remapped is a
  named constant (`PALETTE_KEY`).
- `History.snapshot()` carries `times` beside `labels` and `sources`; the History popover rewinds
  by repeated undo/redo, so a step list is a shortcut for Ctrl+Z, never a second mechanism.
- **Measured, not asserted by eye**: `e2e/tests/flows/ui-audit.spec.ts` (needs `UI_AUDIT_DIR`)
  writes `controls.json` plus **`targets.json`**, the file the phases are judged by.
  `UI_AUDIT_ASSERT=1` asserts every measurable target; a list (`UI_AUDIT_ASSERT=T1,T7`) asserts
  only the ones whose phase has landed - which is what a single session uses.
- **The canvas says what it will do** (UI4 part 1, session 4). Five rules, all on the canvas:
  - **Click INSIDE a territory and you edit it** (W12, D10 = a) - it no longer starts a new one.
    Its vertices are square handles and its edge MIDPOINTS are "+" handles (drag one to insert a
    point there); Del or the right-click menu removes the point under the cursor; Ctrl+click, or
    the panel's "+ New territory", starts one inside another. Alt means only "no snapping" now
    (U11). The draft's area follows the cursor: `refresh()` counts the rubber-band point, and the
    panel's `TerritoryArea` subscribes through `onTerritoryOverlay` and coalesces to **one
    re-render a frame** - only that line re-renders during a drag, never the panel.
  - **A double-click on a label edits it from EVERY tool** (ED6a 5). The rule is one pure function,
    `editor/core/labels/labelDoubleClick.ts`, called by `render/CanvasInput.ts` **before the tool
    sees the press**, so the click that opens the label does not also paint or stamp. It stands
    down for the label tool (its own double-click selects a word) and for a tool **mid-draft**,
    where a double-click means "finish this" - which is what the new **`Tool.midDraft`** answers
    (path, wall, river, territory, shape, measure).
  - **A trace image has handles** (W13): the same 8 scale handles + rotate knob a box has
    (`overlayHandles` gained a `trace` case; `OverlayRenderer.drawChrome` draws it for the trace
    tool), plus `TraceMiniBar` under the picture for opacity / blend / lock / above / remove.
    A trace has ONE uniform `scale` - no rx / ry - so `resizeTrace` scales it evenly about the
    opposite corner and the picture can never be squashed. A locked trace draws no handles.
  - **Two cursors that are the truth, not a hint** (W14). A custom brush draws its TIP: the 50 %
    alpha contour, marching squares in UNIT coordinates (`core/paint/tipContour.ts`), cached per
    tip so one contour serves every size, turned by the rotation the next dab would use. The
    scatter brush draws the anchors **one dab would place** - `core/scatter/scatterCursor.ts`
    calls the very `scatterDab` the stroke calls, recomputed only when the pointer crosses a
    candidate cell or an option changes, capped at 200 dots. Both are drawn by
    `EditorScene.drawCursor`, which now takes the point in IMAGE px as well (both are hashed from
    where the dab would land). **A cursor never writes**: `editor-cursors.spec.ts` pins that.
  - **Substituted Wonderdraft stamps are findable** (W15). `document.raw.wonderdraft.substituted`
    already carried the object ids, so this is all client-side: "Highlight substitutes on the map"
    in the import report badges each one (`render/substituteOverlay.ts`, screen px on the stage -
    never exported), and the selection card offers Replace… / Keep. Either is ONE undo step and
    removes the entry, so the count is the work left. Automation `wonderdraft.substitutes` /
    `wonderdraft.resolveSubstitute`.
- **One selection, however many layers it is on** (UI4 part 2, D11 = a). `ObjectSelection` keeps ids
  **per layer** (`objectSelection.ts`: `layerIds`, `idsOn`, `entries`, `setLayers`; `layerId` is now
  only "the layer the last pick touched", and `ids` / `size` / `has` span the whole selection).
  Shift / Ctrl build a set across stamps layers, and a marquee or lasso takes every visible one when
  **"All layers"** is on - which is the **default on atlas maps** (battlemaps stay on one layer).
  - **Every action applies per layer inside ONE undo step**: `Editor.editObjectsAcross(label, parts)`
    (a `CompositeCommand`) and `Editor.beginObjectStrokeOn(layerIds, …)` / `objectStrokeAddOn`, which
    generalised the one-layer object stroke. A locked or hidden layer anywhere in the set **refuses
    the whole thing** rather than half-moving it.
  - A **group may span layers** (grouping a cross-layer selection gives every member one group id),
    so `withGroups` scans the other stamps layers - only when something picked is in a group.
  - Copy / paste and duplicate keep each object on its own layer; `renderObjectsOnly` (Save as stamp)
    takes ids **per layer**. The card reads "N objects on 3 layers"; `select.set` takes `allLayers`
    and `select.get` reports `layers` and the live `guides`.
- **Smart guides are a pure module** (`core/objects/guides.ts`, `guides.test.ts`): the dragged box's
  left / centre / right and top / middle / bottom against the same edges of the boxes around it and
  the canvas's own, nearest wins, ties prefer a centre over an edge and anything over the canvas.
  **Every line at the winning delta is returned**, so a box that lines up three ways shows three
  magenta lines (`objectSelectionOverlay.ts`, screen px). **Alt turns guides AND grid snapping off**
  (U11); the "Guides" switch turns them off for good; a guide wins its axis over the grid.
  **Candidates come from two strips across the map, not a box round the selection** - sharing an x
  means the other town is somewhere else entirely in y - capped at 600 per drag.
- **A placed river can be re-drawn** (ED3a 5). `doc.rivers` (`document/rivers.ts`) remembers each
  river's course and settings; the water is still the one raster freshwater mask and the goldens are
  untouched. **It is NOT a `VectorCollection`** - rivers live on a raster layer and are never drawn
  as vectors - so it is a plain optional array edited with `Editor.patch`, **omitted when empty**, and
  an older map simply has no key and stays raster-only.
  - `procgen/riverEdit.ts` is the engine: `addRecordedRiver` (lay + record), `redrawRiver`,
    `removeRiver`, `riverAt`. A re-draw subtracts the old river's own coverage from the mask, lays the
    new one, and **re-lays every other river through those tiles** so a crossing river is not nicked -
    all inside one `editRasterAsync` plus the doc patch, in one history group. Pinned by
    `riverEdit.test.ts`: re-drawing lands byte-for-byte where laying that river fresh would.
    **Hand-painted freshwater or a lake UNDER the old course does not come back** - the mask is one
    max-composited channel. The card says so.
  - An edit that spans several commands must go through **`Editor.track(promise)`**, or `idle()` and
    `undo()` can run while its history group is still open - and `History.undo` simply refuses then.
  - `core/tools/riverPick.ts` is the UI state and the pointer half, run by **both** the river tool
    (Shift+K, when it has no draft) and the select tool (V, when the press hit no stamp): click a
    river to pick it up, drag a square handle to move a point (nothing is written until pointer-up,
    Esc puts it back), Del erases it. `RiverSelectionCard` shows Width / Meander / Roughness /
    fade-in / taper + Re-draw / Erase, each one step; `riverOverlay.ts` draws the selected river.
  - Automation: `river.add` now returns an `id`, plus `river.list` / `river.update` / `river.remove` /
    `river.select`; `counts` gained `rivers`. UI2's `river-no-edit` line is gone - new testids
    `river-selection`, `river-sel-*`, `select-all-layers`, `select-guides`.
- **Asset browser** (UI5): facet filters sit in ONE Filters popover (`asset-filters`, a count
  badge); **Mine** (`asset-view-mine`) is the custom library only, and each upload's ⋯ menu
  (`asset-tile-menu`) does Rename / Anchor / Category / Delete through
  `editor/core/assets/libraryActions.ts` + `AssetLibraryDialogs.tsx` (Delete asks first; a stamp still
  placed on maps or snapshots is only hidden from the library, its image kept). **Upload ▾ > Pack (.zip)** posts to `POST /editor-assets/upload-pack`
  (`services/pack_upload.py`): a zip whose entries share one top folder is that folder dropped,
  else they go under the zip's name; the category guess is the folder drop's
  (`packUpload.cases.json` is shared by vitest and pytest); unsafe paths and likely zip bombs are
  refused. Uploads stay ONE global library (campaign_id NULL), so e2e deletes what it uploads.
- **Every document-changing command runs from Ctrl+K** (UI6). `paletteForms.ts` detects pickers by
  argument name + schema (`pickerFor`: layer of the right kinds / theme / floor / tool / item / asset
  / art styles); a picker can hold a **sentinel** (`$selection`, `$active`, `$floor`) that
  `palettePickers.ts` `createPickerResolver` resolves when the command RUNS. "Pick on the map…" arms
  `core/tools/mapPick.ts`, which `CanvasInput` consults before the tool sees the press (pan / zoom
  still work). A command may declare **`confirm(args, editor, env)`** in the registry - the palette
  asks inside its own dialog (`palette-confirm`) before running (`hotkey.reset` with no binding, `layer.delete`,
  `snapshot.restore`); the bridge never asks. **Ctrl+Enter on a palette row assigns it a key**:
  binding id `cmd.<registry name>` with FROZEN arguments (sentinels kept, so "the selection" means
  the selection when pressed) in `useEditorUiStore.commandKeys`; `paletteRun.ts` is the ONE run
  path for a row, its form, its confirm and a bound key (one undo step, same message).
- **The tour** (`editorTour.ts`) is the calm layout's 8 steps; every target is a constant in
  `tourTargets.ts`, and `editorTour.test.ts` scans the component named for each one, so renaming a
  testid fails a unit test instead of silently skipping a step. It auto-starts once per PC
  (`shouldAutoStartTour`: not seen, not under `navigator.webdriver`); `editor-tour.spec.ts`
  overrides webdriver to test that.
- **The Atlas page** (UI7, W25-W27) is a full-bleed hero (`SectionLayout disableContentPadding`;
  only the card sections pad) with the header OVERLAID on the viewer
  (`components/atlas/AtlasHeroChrome.tsx`: breadcrumb eyebrow + name, top-right Flat|Globe · the
  ONE GM / Players eye - `atlas-player-toggle`, which replaced the preview switch - · Present ·
  Edit map ▾). **Present** is browser fullscreen on the viewer with every chrome hidden but zoom
  and the legend; Esc leaves. Cards are `components/atlas/AtlasMapCards.tsx`: a ⋮ menu (open /
  edit / set as hero / Rename / Duplicate / Save as template / Delete, which names the detail
  maps that go too) through the same `editor/io/docOps` functions the editor's Map menu uses,
  the "New map" tile last, and the stale dot from `edited_since_publish` on `/atlas/worlds/{id}`
  (`read_state` of the GM render vs the project revision, one query for all cards).
- **The map chat dock** (UI8, "coming soon") is ONE component, `components/editor/chat/ChatDock.tsx`,
  mounted in one of three slots by `useEditorUiStore.chatLayout`: `panel` (a fourth inspector tab,
  the default), `column` (its own column, inspector stays) or `full` (rail + inspector step aside,
  the map keeps >= 40 %, Esc returns to the previous layout). Every way in - the top bar's ✦ (with
  its "soon" badge), Ctrl+J (`chat.toggle` binding), View ▾, the chat's ⋯, the first-run card's
  chat line - goes through `chat/chatDockState.ts`. Its draft, attachments and roles live in a
  per-editor `chatSession.ts` outside React, so switching layout (a remount) loses nothing.
  Closed it is not mounted (zero cost); open it has no frame loop. Send is disabled with a
  tooltip; the sample conversation (`sampleConversation.ts`) is static, every card tagged Example.
  Layout + width persist in store v3 (`sanitizeChatUi`; the never-built `floating` maps to panel).
- **The map chat is live** (UI9, Session 8). Above, read "Send is disabled / sample conversation" as
  history: the dock now talks to `/ws/map-chat/{project_id}` (`routers/map_chat.py`,
  `services/map_chat/`). **One turn = one `claude -p` process speaking stream-json directly** (`cli.py`)
  - the Python Agent SDK needs 3.10+ and the backend venv is 3.9, so we speak the protocol the SDK
  wraps. Built-in tools off (`--tools ""`), `--strict-mcp-config` + `--setting-sources ""`: Claude can
  only call WorldWatcher's tools (six in UI9; see "Claude's own generators" below), served by the stdlib-only stdio MCP server `mcp_server.py`,
  which relays to `POST /api/map-chat/tool` (loopback, per-turn token) -> `tools.py` (`propose_plan`,
  `editor_query`, `sketch_to_land` (OpenCV -> a mask served from `/api/map-chat/masks/...`, used by
  `land.fromImage`), `reference_to_regions`, `place_names`, `pick_assets`). `ANTHROPIC_API_KEY` is
  stripped from the child env (the DM's Claude account, not an API key; `WW_MAP_CHAT_KEEP_API_KEY=1`
  keeps it). Confirmed live 2026-12-01: images in the stream-json user message are read, init lists
  only `mcp__ww__*`, sign-in / usage limits come from `claude auth status` + `rate_limit_event`
  (`status.py` `classify_error`; `allowed_warning` is NOT a limit). Conversations: table
  `map_chat_sessions` (alembic `e4c9a1f7b2d8`, Claude's session id for `--resume`) + files in
  `Server/data/map_chat/<chat>/` (git-ignored, also Claude's cwd). **Tests spend no tokens**:
  `WW_MAP_CHAT_REPLAY=<file.jsonl>` swaps in `ReplayRunner`, which replays a recorded stdout and runs
  its tool_use blocks through the real tool layer (`tests/fixtures/map_chat/`); `editor-chat.spec.ts`
  fakes the WS with a recorded plan.
  - **The editor side**: `editor/core/chat/chatVocabulary.ts` (the commands a plan may use, sent as
    the system prompt's vocabulary - keep it byte-stable, it is what gets cached), plans checked with
    `registry.check()` before the card shows, `planPreview.ts` (pure) = Preview / untick / re-roll /
    change arguments / Keep up to here by **local rewind + replay** (each ticked step its own history
    entry, source `'chat'`; Keep folds them with `History.mergeLast` or leaves them separate; Discard
    undoes all; Stop aborts `runBatch` through its `signal`). No take-back ever calls the model.
    `chatPreviewBus.ts` + `ChatPreviewBar` put "previewing" on the canvas; `pressGuard.ts` stops a
    canvas press mid-replay. Settings > Map chat (`MapChatSettingsSection`, world + campaign
    settings) shows the W23 setup states. New commands `land.fromImage`, `view.screenshot` ("Let
    Claude look"), `doc.query` (`automation/chatCommands.ts`).
  - Tooltips on plan-step buttons are `disableInteractive`: the re-roll confirm opens right under
    its button and an interactive tooltip ate the click.
- **Claude's own generators** (UI10, Session 9, option 4 / D21). Off by default, per chat: the dock's
  ⋯ "Advanced: let Claude write generators" sets `map_chat_sessions.options` `{generators,
  allowPython}` (alembic `f2b7d4a9c1e6`; WS `set_options` / `options`; a fresh chat holds them on the
  connection until its first send). Since UI10 the always-on tools are SEVEN (`run_generator` joined);
  `write_file` / `run_script` are in `--allowedTools` and the MCP list (`WW_MAP_CHAT_GENERATORS=1`)
  only while the switch is on. `SYSTEM_PROMPT` stays byte-stable - the per-turn `[Generators]` /
  `[Saved generators]` lines go in `user_text()`.
  - **Every run is asked first** unless "Allow python in this chat": the server sends `script_run`
    (asking) + `permission`, the editor answers `query_result {decision: allow | deny |
    allow-always}`; deny, silence (5 min) or Stop = **the process never starts**. Only `python <file>.py`
    in the chat's `work/` folder can run - no shell.
  - **The sandbox is an in-process audit hook, not an OS jail** (`sandbox.py` + stdlib
    `sandbox_boot.py`, `python -I`, scrubbed env, timeout -> taskkill tree): writes only inside
    `work/`, reads only there + the Python install + the chat's pictures (so not `Server/.env` or the
    turn token), no sockets / processes / ctypes / winreg. numpy, cv2 and Pillow are imported BEFORE
    the hook (their imports need ctypes + `add_dll_directory`); cv2's C++ file I/O raises no audit
    event, so `imwrite` / `imread` & co are wrapped with the same path checks. A refusal prints
    `WW-SANDBOX-BLOCKED:` and the run is `blocked`. Its limits are in the docstring - don't widen it.
  - **Results are plan steps**: PNGs the script wrote are copied to `masks/gen-<n>-<stem>.png` and
    Claude proposes `land.fromImage` / `elevation.fromImage` (grey = height, linear at the defaults)
    / `colour.fromImage` (RGB onto a colour layer, `alpha`, `target`) with the url - so they untick
    and re-roll like any step. Claude never gets the image back (tokens).
  - **Save as a generator** (run card) -> `POST /api/map-chat/generators`: the script + the other
    text files of `work/` copied to `Server/data/map_generators/<slug>/` (git-ignored, global,
    `WW_MAP_GENERATORS_DIR`), listed / deleted in Settings › Map chat. `run_generator` runs one in a
    fresh `work/_gen-<slug>-<n>/` **without asking** (the DM kept it) but in the same sandbox.
  - Tests: `test_map_chat_generators.py` (writes outside / reads outside / network / denied never runs,
    replay `generator_turn.jsonl` - `ReplayRunner` substitutes `{{chatId}}`),
    `editor-chat-generators.spec.ts` (recorded WS; `UI_CHAT_SHOTS_DIR` writes gen-01..04 shots).
- **The chat's scope guard** (Plan 12 S1, NM2). Every command declares `writes` (scopes in
  `automation/writeScopes.ts`; a vocabulary command without one fails `chatVocabulary.test.ts`).
  `editor/core/chat/planScope.ts` turns a plan into effects ("Will change: territories (new
  layer)"), starts a step UNTICKED when it writes a scope the DM's words didn't ask for
  (`requestedScopes`), and locks land / elevation steps while **Protect land** is on
  (`useEditorUiStore.chatProtectLand`, per project, default on once the map has land; a locked
  layer protects its scope too) - and `guardedRunner` refuses such a batch as well. `world.describe`
  (read-only, `chat/worldDescribe.ts`) gives Claude landmasses `L1..`, territories, rivers, pins
  in < 4 kB. A selection becomes the composer's "Area" chip, sent as `area` -> an `[Area]` line.
- **The New map screen** (Plan 12 S1, NM1): `NewMapDialog` is a thin wrapper around
  `components/editor/newmap/NewMapScreen.tsx` - kind rail | settings | live preview. A kind is a
  bundle of defaults (`editor/core/newmap/mapKinds.ts`), not a mode; presets pick random seeds;
  `landSolve.ts` hits the asked land % by bisecting the water level; `newMapPlan.ts` builds the
  creation recipe (`requestCreationRecipe`, one undo step "New map: <Kind>"), checked against the
  registry for every kind x preset. Height / Biomes / Climate / Kingdoms previews are stand-ins
  (`preview.ts`) until the world engine (S2-S6) replaces them. Built-in templates are no longer
  listed as templates (automation `template.*` still has them).
- **The Activity log is real** (ED1ba 5): `editor/core/automation/activityLog.ts`, a ring buffer
  per editor (WeakMap, 100 batches, args capped) written by **`CommandRegistry.runBatch`**, so the
  bridge, the palette, template recipes and later the chat can't forget to log. A batch follows an
  editor opened mid-batch, so `project.create` lands in the new map's log. `log: false` keeps the
  palette's read-only picker queries out. Rows carry the history step they left; only the newest
  step offers Undo. Keymap actions run from the palette (e.g. `grid.toggle`, which the palette
  lists as its binding) are not batches and are not logged.
- **Publish when I leave is a switch** (Session 10): the last item of the output ▾ on atlas maps
  (`output-publish-on-leave`), `useEditorUiStore.publishOnLeave`, ON by default (the old,
  unconditional behaviour). Off, `useLeaveBlocker` stands down and `usePublisher.leave` calls `go`
  at once - except that a publish already rendering still finishes first.
- **The governor warning is clickable** (Session 10, §3.8): `status-governor` opens the reason, the
  step's `STEP_EFFECTS` text and Restore quality = `MemoryGovernor.restore(now)` - step 0 now,
  steps 1-2 held off for `RESTORE_HOLD_MS`, **step 3 never held** (heap / failed allocation is the
  crash guard). Automation `quality.restore`; `debug.allocationFailure` is how a test reaches
  step 3 without filling the GPU.

### World builder (Plan 12, NM) - read this first

Built 2026-12-02 in S1-S14 (`Plan/12-world-builder.md` is the plan of record and its sessions
table lists every leftover and choice). One New map screen, a staged procedural pipeline, and
generators that write ordinary editor content. The per-stage notes follow this overview.

- **The pipeline, in order**: plates -> relief -> climate -> water -> biomes
  (`editor/core/worldgen/pipeline.ts`, a WORLD only) -> people (`worldgen/people/`, ANY map with
  land) -> society (end of `buildPeople`) -> magic (`worldgen/magic/`, optional). Off the main
  line: cities (`worldgen/city/`), the five battle generators (`worldgen/battle/`) and the atlas
  kinds (`worldgen/kinds/`). Realism comes from these stages, never from a prompt.
- **Every generator obeys the same five rules**, and each was paid for at least once:
  1. **Pure + seeded**: integer hashes, polynomial trig, sqrt only - no `Math.random` / `sin` /
     `pow` - and every pixel computed from its whole-map position, so a tile or worker split is
     byte-identical.
  2. **ONE golden hash per stage**, not per parameter. Changing a generator changes every saved
     map made from that seed: do it on purpose and update the golden in the same commit.
  3. **ONE writer, ONE undo step** (`apply*.ts`), onto layers it finds by a `params.worldgen*`
     marker, with ids carrying its own prefix + a dot. A re-run replaces only its own ids;
     hand-made content stays. Server rows a step needs (factions, creature links) are made or
     resolved BEFORE the undo step.
  4. **The record, not the cells**: `doc.worldgen` / `doc.people` / `doc.magic` / `doc.city` hold
     settings + facts (a few kB); per-cell fields are rebuilt from the settings
     (`climateFieldsFor`, cached per record identity). Players never see any of them -
     `playerDocument` == `player_document` drop each one (shared cases).
  5. **Generated content is ordinary editor content**: land / elevation / freshwater rasters,
     `doc.rivers`, vectors, pins, labels, stamps - so every existing tool, undo, journal, publish,
     sync, legend and player filter already handles it. The only extra drawing is view-only
     (the climate / magic overlays of the map views), never exported and never the content.
- **Commands** are in the automation registry (one per action, with `writes` scopes); the map
  chat vocabulary carries only the world / people / magic ones because of its 14.5k size budget.
- **Screens**: New map (`components/editor/newmap/`), Map › World (people, city, forests,
  mountains), Map › Magic…, Map › Generate battle map…, the town card, the map views chrome, the
  Part of my world picker, the Atlas page (seamless zoom, search, travel planner) and the Play
  date bar. Each follows the Plan/11 calm rules (≤ 6 controls at rest, one open group).
- **Verification**: goldens + node benches (`WORLDGEN_BENCH=1`) while iterating; each stage has
  an e2e flow (`editor-people`, `editor-society`, `editor-magic`, `editor-city`,
  `editor-battlegen`, `editor-outputs`, `atlas-seamless`, `table-top`, `new-map`); the release gate
  is the full perf suite + the 15-minute soak (S14).

### World engine (Plan 12 S2+, NM3)

Plates and relief built 2026-12-02 (`editor/core/worldgen/`). Later stages (water S3, climate S4,
people S6...) add to the same pipeline.

- **Two kinds of field, on purpose** (`tectonics.ts`): plates (a noise-warped, weighted Voronoi
  of seeded centres, each with an Euler pole), continental crust (cratons = unions of seeded
  lobes, domain-warped, sized by the size spread and **calibrated on a fixed 6000-point set** so
  the crust share follows the land %), old sutures and hotspot seamounts are CONTINUOUS functions
  of the point - so the 24k-cell preview and the 200k-cell world have the same coasts. Only the
  boundary fields (each edge cell's convergence from the two plates' motion, smoothed along the
  boundary - per-cell values striped the ranges - then carried inland by a Dijkstra within the
  plate) need the mesh (`mesh.ts`: Fibonacci sphere or a jittered flat grid of area 4π, 6-nearest
  neighbours made symmetric, a bucket grid for nearest-cell lookups).
- **Pipeline** (`pipeline.ts`): plates -> relief (`heightGrid` at a quarter of the mask size,
  `solveSeaLevel` = exact land % by cos-latitude-weighted bisection, `landStats`, then
  `features.ts` volcanoes / rock / ores) -> raster (`renderWorldTile`: bilinear + fine noise near
  the coast from each pixel's own position, so any tile split is byte-identical; AA coast like
  landmass.ts). Heights are in 5 km units; elevation byte 255 = `doc.worldgen.elevationPeakM`.
  Same determinism rules as procgen (integer hashes, polynomial trig, sqrt); goldens in
  `worldgen.test.ts` - changing the engine changes every saved world, so update them on purpose.
- **`doc.worldgen` is the record, not the cells** (`record.ts`): settings, summary, plates,
  volcanoes, deposits, rock shares, stage times - a few kB. The cells are rebuilt from the
  settings (a second or two), which is what "regenerate a stage" does (`applyWorld.ts`
  `regenerateWorldStage`: world / relief over the land as it is now / features only / water).
- `applyWorld` = build on a worker, tiles across the pool (`workers/worldgenPool.ts`, imported by
  EditorPage; Stop terminates the pool), land + elevation + freshwater + rivers + record as ONE undo step "Generate
  world"; progress through `worldgenProgress.ts` to `WorldgenProgressCard` in the toasts column.
  Automation `world.generate` / `world.preview` / `world.regenerate` / `world.info`.
- Tier 0 benchmark: `$env:WORLDGEN_BENCH=1; npx vitest run src/editor/core/worldgen/worldgen.bench.test.ts`
  (budgets: build < 4 s, water stage < 1 s, 32 tiles < 3 s single-threaded, rivers laid < 6 s,
  preview < 400 ms; 2026-12-02 after S3: 2.3 s (water 0.38 s) / 0.35 s / 0.18 s for 175 rivers /
  0.3 s).

**Water (S3, NM4)**, built 2026-12-02 - `worldgen/water.ts`, a stage after relief on the SAME
height grid (no mesh):

- **Priority flood gives every land cell ONE receiver** (steepest strictly-lower neighbour on the
  filled surface, else the cell it was flooded from - acyclic because strictly lower = popped
  earlier). One receiver is what makes rivers a tree that never splits; the ONLY splits are
  delta distributaries (`distributaryOf` in the record). Reverse pop order = upstream first, which
  is how flow, Strahler order and lakes-as-nodes are accumulated in one pass.
- **Erosion** = implicit stream power along the receivers (flow normalised to a 1024 x 512 grid, so
  a coarse preview erodes like the 8K run) + hillslope relaxation, land only, never below a floor
  that keeps it land - the coast and the exact land % survive (pinned). The eroded grid is what
  the elevation layer is drawn from (`buildTileInputs`); `WorldBuild.grid` stays the relief grid,
  so S2's goldens did not move.
- **Lakes**: raised regions deep / big enough (`settings.lakes`), smaller than ~a Caspian (bigger
  basins are silted plains). Inflow vs evaporation: overflow = fresh lake with an outlet river;
  short = `salt` (shrunk to its deepest part) or `salt-flat` (dry, record only). Rain is a
  stand-in (`moistureProxy`: latitude belts x distance from the sea) **until S4's climate
  replaces it** - swap it there, not by tuning thresholds.
- **Rivers are `doc.rivers` items** laid by the river rasteriser into the freshwater mask, so every
  generated river is picked up and re-drawn like a hand-laid one (ids `wg<seed36>.<n>`). A world
  run REPLACES the map's freshwater and `doc.rivers` (they belonged to the old land); regenerate
  'water' rewrites only them. Lakes come out of the world tiles (`WorldTile.fresh`).
- `doc.worldgen.water` (`waterRecord.ts`) = per-river order / flow / length / course to the sea /
  mouth / navigable km, lakes, falls and rapids (with the spot below them for S6 portage towns),
  deltas, wetlands (marsh / fen / mangrove), karst (sinkholes, springs, caves - `underdark` ones
  are where the Underdark kind connects). km use the map's km per px, else a nominal Earth-size
  world (`nominalScale`). Wetlands, karst and falls are DATA for now - S4's data maps and S6's
  pins draw them.
- Golden `water.test.ts` (one for the stage). Settings `rivers` / `lakes` / `erosion`;
  `world.regenerate {stage:'water'}`; Map menu "Regenerate rivers and lakes"; the New map
  preview draws rivers and lakes (`stampPreviewWater`).
- **R3 click-a-source** (river tool, Downhill switch): `procgen/downhill.ts` floods from the
  clicked cell on a <= 1024-wide grid of the land / elevation / freshwater layers and lays the
  path as a recorded river; it stops at the sea, a lake or another river. Shift+click keeps the
  classic click-the-course draft.

**Climate and biomes (S4, NM5)**, built 2026-12-02 - two more stages on the SAME grid:
plates -> relief -> **climate** (`worldgen/climate.ts`, on the relief heights) -> water (its rain and
lake evaporation now come from the climate; `moistureProxy` is only the fallback) -> **biomes**
(`worldgen/biomes.ts`, after water because floodplains, deltas and wetlands feed it).

- **Two seasons, not twelve**: January and July. Sea-level temperature is a latitude polynomial
  whose gradient flattens with tilt; the swing grows with tilt, latitude and continentality, and
  continentality is carried DOWNWIND (a per-row sweep along the belt's wind), which is what makes
  west coasts in the westerlies mild. Monthly figures (growing months, day length) are derived.
  Settings `temperature` (°C mean), `rainfall`, `tilt`, `moons`, `iceCaps`, `latNorth`/`latSouth`
  (flat maps only - a globe spans 90..-90) and `paintBiomes` joined `WorldSettings`.
- **Rain = moisture swept along each row's wind** (evaporated over the sea by SST, rained out by
  the latitude belt and by climbing - rain shadow behind a range - partly recycled), then blurred
  across the wind (running-sum `blur`, cost independent of radius). Rows are independent, so the
  meridional part of the circulation is only the blur plus a coastal term and the monsoon term.
- **Currents are a per-row east/west distance rule**, not a flow simulation: subtropics warm on an
  ocean's west side / cold on its east side, flipped at 45-70 degrees. Cold coasts suppress
  evaporation, which is where the coastal deserts and `fogCoasts` come from.
- **Soft biome edges = four jittered samples**: the class and biome are evaluated at the px and at
  three noise-nudged (T, P) samples; paint weights are the sample shares, so belts are patchy.
  `raster.ts renderPaintTile` upsamples the weights and nudges only MIXED px by per-slot value
  noise from the whole-map position - tile splits stay byte-identical.
- **The Biomes layer** is a `texturePaint` layer marked `params.worldgenBiomes` with the 9
  `BIOME_MATERIALS` in a FIXED slot order (never reorder); `writeBiomePaint` replaces its stores
  inside the Generate step. `regenerateWorldStage(ed, 'climate')` rewrites only the paint and
  `doc.worldgen.climate` (land, heights, rivers untouched).
- `doc.worldgen.climate` (`climateRecord.ts`) is shares + point lists (monsoons, currents, fog
  coasts, glaciers, ice-age marks, tides, fertile spots). The per-px fields are NEVER stored:
  `climateFieldsFor(editor)` (`climateFieldsCache.ts`) rebuilds the world in a short-lived worker
  (`WorldgenRunner.fields`) and caches compact `ClimateFields` (<= 1024 wide) per record identity;
  data maps, seasons, the probe and forests all read that.
- Goldens: `climate.test.ts` (one for the stage) and `water.test.ts` moved with S4 - changing the
  climate changes every saved world's rivers too. Live previews set `WorldRunSpec.lite` (skips
  tides, ice-age marks, volcanic soils, fertile spots); the bench times previews in a fresh heap,
  because the New map previewer is its own worker and never builds an 8K world.
- **Map views** (`core/view/mapView.ts`, one state per editor, session-only): Physical / Political
  / Climate / Biomes / Winds & currents + Seasons, switched from the top-centre glass
  `MapViewChrome` (`map-view-switch`, Alt+V `view.nextMapView`). A view hides layer kinds at
  RENDER time through `render/viewHider.ts` on `EditorScene.layerContainerSources` (like
  floorHider) - never a document write or an undo step - and a `regionRenderHook` restores
  everything before any export / minimap / publish. Data maps and seasons are ONE sprite per
  (fields, mode) in `overlaySlots.climate` (`render/ClimateOverlayRenderer.ts`, ramps and legends in
  `core/view/climateOverlay.ts`); nothing is built while the view is Political/Physical with
  seasons off. Seasons show every place in its OWN hemisphere's season. The globe texture includes
  the slot. Hidden territories / pins can still be edited by their tools (leftover).
- **"What's here" (F3)**: while a data view or season is on, hover reads `probeClimate`; a click
  pins `climate-probe-card` (the tool never sees that click) with random tables matching the
  place's `env:` tags (`core/view/climateTags.ts`). Automation `climate.at`, `view.set` /
  `view.get`, `seasons.set` (`automation/climateCommands.ts`, all `writes: []`).
- **Forests and mountain art** (`worldgen/forests.ts`, `mountainArt.ts`, actions in
  `applyVegetation.ts`, commands `world.forests` / `world.mountains`, Map menu > World): pure
  jittered-grid placements from whole-map cell positions (integer hashes, golden-tested), on
  their own stamps layers ("Forests" `params.worldgenForests`, "Mountains"
  `params.worldgenMountains`); a re-run replaces only the generated `wf…` / `wm…` ids, hand-placed
  stamps stay; ONE undo step each. Art comes from `searchCatalog` in the map's style, sorted into
  conifer / broadleaf / jungle and mountain / hill by name. Mountain art is assumed lit from the
  left: a stamp flips when the ground rises to its right.
- **New map screen**: `ClimateSettings` IS the engine's fields now (temperature, rainfall, tilt,
  moons, iceCaps, latitudes, paintBiomes); S1 presets map as temperature = 14 + old tempShift,
  rainfall = old wetness / 2. Engine kinds' Biomes / Climate tabs draw the engine's own output
  (`WorldPreview.biome` / temperature / rain); other kinds keep the S1 stand-ins.

**Part of my world (S5, NM6)**, built 2026-12-02 - child maps that know where they sit, in km:

- **A child of a globe carries a frame** (`atlas/geoFrame.ts`, `doc.parent.frame`): a sinusoidal
  projection re-centred on the box's centre at a fixed km per child px. That is what fixed the old
  raw-pixel crop's 1 / cos(latitude) stretch. A child ROW is one latitude, so resampling is still a
  row sweep (`frameRows` -> `detailResample.resampleRows`, which wraps across the date line); both
  directions are closed form (`frameChildToParent` / `frameParentToChild`), used for vectors, the
  trace, push-up and the true outline on the parent (`/atlas/projects/{id}/children` returns
  `parent_frame`). `doc.parent.rect` is the frame's bounding box and may leave [0, W). A flat
  parent has no frame - the axis-aligned rect as before. **Always go through
  `detailMap.childResampleJob`**, never `resampleJobFor`, for anything a child pulls.
- **`doc.parent` is `ParentLink`** (`document/parentLink.ts`, migrate keeps it): frame, `mode`
  (resample <= 8x / refine <= 64x / context, `scaleLadder.modeForZoom` - only cities and towns are
  ever From context), `kind` (the ladder rung), `context` (siteContext record), `sync` (3-way base),
  `pushUp` (default on).
- **Modes**: resample + `childDetail.ts` (noise only inside the coast's anti-aliased band, so a
  shrunk child matches the parent - tested; seed from `detailSeedFor`); refine also re-lays the
  parent's recorded rivers at the child's scale with the SAME ids (their coverage is subtracted
  from the parent freshwater before resampling); context (`siteContext.ts`) reads coast facing,
  river + flow, height / slope, biome, territory, roads at the spot and builds a matching site.
- **Sync** (`atlas/parentSync.ts` pure, `io/parentSyncIo.ts`): per child tile, `sync.tiles` = the
  child's hash after the last sync, `sync.parentTiles` = the hash of the PLAIN resample (before
  detail) - compare like with like or every coast tile reads as an edit. Flow down on open (parent
  revision > sync.revision) replaces only tiles the child did not touch, one undo step; push up runs
  after `Editor.onSaved`, box-downsamples changed child tiles into the parent and keeps going up
  the chain, writing other projects via tiles + PATCH If-Match (409: re-read, retry once). A clash
  (both changed) writes nothing and opens `ParentSyncDialog` (Keep parent / Use child / Merge).
  The sync base is a journaled doc write, never an undo step. Paths / territories sync by id;
  names by `doc.featureNames` (R9, newest wins). Pins, stamps, labels and deletions do not sync.
- **The picker** (`components/editor/partOfWorld/`, maths `atlas/areaPicker.ts`): "I'm making a…"
  chips place a true-km box at the rung's size; fit bars (`fitFor`), mode in plain words, F20
  `realPlaces.ts` outlines (Natural Earth 1:110m, public domain, `data/realPlaces.json`). It works on
  the Flat view only. Automation `detail.create` takes `centre` + `widthKm` / `heightKm` + `kind` /
  `mode` (or the old `rect`); `parent.pull` / `pushPlan` / `push` / `setPushUp`; `feature.rename` /
  `feature.list`.

**People and kingdoms (S6, NM7)**, built 2026-12-02 - `worldgen/people/` (contract `types.ts`):

- **Runs on ANY map with land**, not only engine worlds ("kingdoms without touching land"):
  `applyPeople.ts` `peopleInputFor` builds a <= 512-wide `PeopleInput` from `climateFieldsFor` when
  the map has a world, else from the land / elevation / freshwater layers (climate guessed), plus
  `doc.rivers` and the world's deposits / volcanoes. `buildPeople` is pure, seeded, integer-hash,
  ONE golden in `people.test.ts`, and always runs every stage; the writer picks the parts.
- **Stages**: habitability -> settlement hierarchy with a reason each (RR21/22; only the tiers the
  map's km width can show) -> kingdoms (multi-source Dijkstra from capitals, slow across ridges /
  rivers / sea) and provinces inside them -> least-cost roads that merge into trunks, sea lanes
  downwind between ports -> names from 1..6 generated languages (cultures grown the same way) ->
  strongholds at passes / bridges / mouths / borders -> rule-placed tiered landmarks -> territory
  rings (marching squares) -> labels (R1 curved along the long axis; R2 greedy no-overlap by tier).
- **`settleWorld(editor, {settings, parts, area})`** writes ONE undo step onto layers found by
  `params.worldgenPeople` (Kingdoms, Provinces `fill:false`, Cultures `domain:true` GM-only hidden,
  Settlements / Strongholds / Landmarks (GM-only) pins, Roads, Sea lanes, Realm / Town / Local /
  Culture / Landmark names). Generated ids contain a dot (`pp<part><seed36>.<ref>`), so a re-run of
  a part replaces only its own items; hand-made ones stay. Pins never carry names: names are labels,
  facts live in `doc.people` (`PeopleRecord`, keyed by document ids; `peopleFactsForPin` feeds the
  pin card). Factions are server rows made BEFORE the undo step (`io/peopleFactions.ts`, needs a
  campaign; a re-run reuses them by index). Runs on `workers/people.worker.ts` via `setPeopleRunner`.
- **Document additions**: `RegionItem.level` / `parentId` (border style by level at draw time),
  regions layer `params.fill` / `border` / `domain` (+ `domainFade`: overlap and blend, no hiding),
  labels layer `params.minZoom` (R2 thinning, `render/zoomHider.ts`, undone for every export),
  `PinItem.tier` + pins layer `params.showFromTier` (Settlements defaults by map width:
  world 2 = capitals, continent 3). `playerDocument` == `player_document` drop `people` entirely.
- Commands `people.generate`, `kingdoms.generate`, `settlements.generate`, `roads.generate`,
  `landmarks.generate`, `cultures.generate`, `people.info`; in the chat vocabulary with the rule
  "never hand-draw what a generator command can make". UI: Map > World > People and kingdoms…
  (`components/editor/people/`), the New map People group (off by default) + the engine's real
  Kingdoms preview (`newmap/previewPeople.ts`). e2e `editor-people.spec.ts`.

**Economy, faiths, heraldry, monsters (S7, NM11)**, built 2026-12-02 - contract
`worldgen/people/societyTypes.ts`:

- **The society stage runs at the END of `buildPeople` and only reads S6** (`society.ts`: economy ->
  trade -> faiths -> lairs -> ruins, stage ids of those names, `PeopleResult.society`). It must never
  change what S6 made: `peopleFingerprint` leaves out `society` and the five S7 settings keys, so S6's
  golden did not move; `societyFingerprint` is S7's own golden (`society.test.ts`).
- RR20 main export = what lies within a day or two (deposits, soil + climate, forest, pasture, coast);
  `GOOD_INFO` has rarity / value / source noun. F11 trade routes ride the road net and sea lanes
  (30 / 120 km a day); turning roads or lanes off removes their trade. F10 demographics are derived
  counts. F16 religions are grown with `flood` and traced like cultures; heresies and missionary
  fronts are facts. RR19 lairs: chromatic dragons by terrain and age + SRD creatures, `creature.name`
  is the exact stat-block name. RR26 ruins carry a reason read off the land.
- **Parts** `trade` / `religions` / `lairs` / `ruins` (settings `trade`, `religions` 0..6, `lairs` /
  `ruins` 0..3, `heraldry`) write layers `tradeRoutes` (paths), `religions` (domain, hidden),
  `lairs` (pins, GM-only), `monsterRanges` (domain, GM-only, hidden), `ruins` (pins); id prefixes
  `ppt` / `ppf` / `ppx` / `ppy` / `ppu`. Economy and faith facts refresh whenever settlements, trade
  or religions run; a settlement's `edits` survive a re-run with the same pin id.
- **`doc.people` is v2** (`people/societyRecord.ts`, `PeopleRecordV2`; v1 still loads): per settlement
  export / imports / demographics / trade / faith / arms / biome / `edits` (the town card's
  overrides), per kingdom arms + stats, and religions / heresies / fronts / lairs / ruins /
  tradeRoutes lists. Players never see it (`player_document` drops `people`).
- **Lairs reference compendium creatures by id, never by copied text**: a `CreatureSink`
  (`io/peopleCreatures.ts`, exact case-insensitive name among campaign-less creatures) resolves names
  BEFORE the undo step, like the faction sink; a failure just leaves `creatureId` out.
- **Heraldry** (`editor/core/heraldry/`, imports nothing editor-side): `armsFor` is seeded and always
  obeys the rule of tincture (pinned over 2,000 seeds); a town differences its realm's arms through
  `Arms.mark` (bordure / canton / chief / label); on a divided field a tincture equal to a field
  tincture means "counterchanged". `blazon`, `armsSvg`, `flagSvg` (every SVG id prefixed - use
  `ArmsSvg.tsx`, which takes it from `useId`). Look before shipping: `$env:HERALDRY_SHEET='<dir>';
  npx vitest run heraldry.sheet` writes a contact sheet (serve it over http - Playwright blocks file://).
- **The town card** (`components/editor/people/TownCard.tsx`, data from `worldgen/townCard.ts`
  `townCardFor` / `setTownFact`, contract `townCardTypes.ts`) is the pin inspector's selection for a
  generated settlement: six facts at rest, the rest behind "More facts", each editable (one undo
  step "Edit town", Reset = the generated value), Nearby (ruins, lairs, landmarks, strongholds, the
  export's source), Roll encounter here (`components/editor/EncounterTablesHere.tsx`, shared with
  the climate probe), Make article (`townArticle.ts`: GM-only settlement article + pin link), Make
  city map (disabled until S12). Commands `trade.generate`, `religions.generate`, `lairs.generate`,
  `ruins.generate`, `heraldry.get`, `town.info`, `town.setFact`. e2e `editor-society.spec.ts`
  (`SOCIETY_DARK=1` for dark shots - the app reads the scheme at launch).

**Magic (S8, NM14)**, built 2026-12-02 - optional, OFF by default; contract `worldgen/magic/types.ts`:

- **Pure stage** `magic/build.ts` `buildMagic(input, settings)`: potential = closeness to a fault x
  how violent it is; nexuses = greedy strongest-potential picks with spacing; each joined to its
  nearest few by a least-cost path whose step cost is LOWER on faults (`1 + 1.2 (1 - P)`), so lines
  bend onto faults and ridges (RR29) without wandering; crossings away from a nexus become nexuses.
  Kinds, zones (RR30) and islands are placed by RULES with a `why` each - never at random. Integer
  hashes + polynomial trig, ONE golden (`magic.test.ts`). Changing it changes every saved ley web.
- **Faults**: on an engine world, `magic/faults.ts` `faultFieldOf` samples each px's nearest mesh
  cell's boundary (`btype` / `bdist`, BOUNDARY_TYPES and FAULT_KINDS share indices 0..7) plus the
  continent's suture; it rides `buildClimateFields` (optional `ClimateFields.fault` / `faultKind`),
  so it costs nothing extra on the cached worker rebuild. Without a world, `guessFaults` takes
  ridge lines from the heights. Input = the people grid + faults + war ruins (`magicInputFor`).
- **Writer** `worldgen/applyMagic.ts` `weaveMagic` / `removeMagic`: ONE undo step ("Weave magic");
  layers by `params.worldgenMagic` - Ley lines (paths, GM-only), Ley nexuses (pins, GM-only), Magic
  zones (regions, domain, GM-only, hidden), Floating islands (paths: a shape + its shadow each) and
  Floating island names (labels). Ids `mg<n|l|z|i|s|L><seed36>.<ref>` - a re-run replaces only
  those. Facts in `doc.magic` (`magic/record.ts`, `magicFactsFor` feeds the pin card);
  `playerDocument` == `player_document` drop it (shared case). Runs on the main thread (~0.3 s).
- **Magic view** (`mapView.ts` 'magic', offered when `doc.magic` exists - `availableMapViews`):
  hides like Physical but keeps the magic layers, and SHOWS them whatever their eye says
  (`shownLayerIds` -> `ViewHider`'s second list); `render/MagicOverlayRenderer.ts` adds one additive
  glow Graphics in the climate slot (built once per paths / pins / record identity, never
  exported); legend `magicLegend`. Commands `magic.generate` (chat vocabulary; cap now 14.5k),
  `magic.remove`, `magic.info`; Map › Magic… (`components/editor/magic/`); New map Magic group
  (`magic.generate` after `people.generate`, same step). e2e `editor-magic.spec.ts`
  (`MAGIC_DARK=1`), new-map "Continent with Magic".

**Seamless zoom (S9, NM8)**, built 2026-12-02 - the Atlas page zooms from the page's map into
its detail maps with no page change:

- **The camera is re-rooted** (`components/atlas/seamless.ts`, pure, tested). Each detail map sits
  in its parent by an axis-aligned affine (`placementOf`: its crop rect, or a globe child's frame
  linearised at its centre - so `ax != ay` there). The viewer keeps the camera (`SeamCamera`,
  with an `aspect` x stretch) in the px of the ROOT - the deepest map whose fade passed
  `ENTER_AT` under the screen centre and whose tiles are in (`pickRoot`, leaves below
  `LEAVE_AT`). Every map is placed on screen from it in doubles (`screenOf`), never through
  one huge-scale container: 1:5000 would break 32-bit GPU maths. Animations run in TOP px
  (`topViewToCamera` / `cameraToTopView`), so a re-root mid-flight changes nothing; pan deltas
  are applied incrementally for the same reason.
- **Crossfade / prefetch / release**: a child fades in from 0.5 to 1 screen px per PARENT RENDER
  px (`fadeIn`); its pyramid is asked for from `PREFETCH_AT` (0.25) and dropped below
  `RELEASE_AT` (0.125). `AtlasScene.setStack` draws one `BackgroundLayer` per map
  (`updateRegion` takes the visible image rect directly); an opaque map covering the viewport
  hides everything under it. Pins / territories / outlines are the ROOT's (`AtlasSceneData.rootId`
  must match the camera's, else they are hidden; they fade in after a re-root). **New data must
  mark the view dirty** - a re-root's pins otherwise sat at the map's corner until the next move.
- Zoom limits come from the stack (`maxScale`: 4 screen px per px of the deepest published map on
  screen); the globe hands over to the flat map when a zoom in passes 90% of its own max zoom, and
  back below that picture / 1.6 (a crossfade in `AtlasScene.setMode`).
- F14 search: `GET /atlas/worlds/{id}/places` (`services/atlas_places.py`; labels, territories,
  map names, pins by their linked entity's NAME - never resolving every pin; player reads go
  through `player_document` and drop blacked-out subtrees; LRU per (project, revision, side)).
  `AtlasPlaceSearch` sits in the map key; picking walks the chain loading children, then flies
  (`flyPath`, van Wijk & Nuij). A hit on another top-level map opens it with `?at=x,y`.
  `AtlasZoomLadder` (right edge) = the root chain + the map fading in; a rung flies there.
- F18 living atlas: `render/LivingAtlasLayer.ts` + `livingNoise.ts` (periodic integer-hash tiles,
  golden), an `AtlasScene` overlay ticked at ~30 fps (`animOnly` frames), Present only,
  `useAtlasViewerStore.livingAtlas` (off by default). Water from `GET /atlas/projects/{id}/water.png`
  (`services/water_mask.py`, 1:16, 255 = sea; zero under the blackout on player reads).
- Pixi's `resizeTo` hears only window resizes: the viewer's ResizeObserver calls `app.resize()`
  (element fullscreen in Present used to keep the old canvas size). e2e `atlas-seamless.spec.ts`
  (`SEAMLESS_SHOTS=<dir>`), hand-over in `atlas-globe.spec.ts`, `window.__wwAtlas.seamless()`.

**At the table (S10, NM12)**, built 2026-12-02 - contract `types/tableTop.ts`:

- **One date = one integer** (`AbsDay`, day 0 = 1st of the first month of `epochYear`), so the later
  Calendar page and the F5 timeline extend the minimal calendar instead of replacing it.
  `utils/worldCalendar.ts` (months, weekdays, era, moons, `seasonOf` by hemisphere - the solstice
  is "Midwinter"); stored per WORLD in `worlds.calendar`, null = `DEFAULT_CALENDAR`.
- **`campaigns.table_state`** (alembic `a6c3e8f1d4b7`, opaque JSONB, `routers/table_top.py`) holds the
  in-game `minute`, party (map, x/y, trail, `revealedPoints`, climate), journey, draft route, home
  climate, weather seed. The client normalises it (`utils/tableState.ts`, never throws) and
  `store/useTableTopStore.ts` PUTs it debounced. A campaign with no state seeds its minute from the
  Play bar's old local clock. The Play `SessionBar` date bar (`components/play/table/`) and the
  Atlas planner's Next day are the SAME store action (`stepJourneyDay`).
- **Weather** (`utils/weather.ts`) is a pure seeded function of climate x calendar day (integer
  hashes, fronts persist a few days); climate = the party's (from the terrain grid) else the home
  preset. The DMG roll is a today-only override in the local Play record (`weatherDay`).
- **Travel** (`utils/travel.ts`, paces `utils/travelPaces.ts`): `GET /atlas/projects/{id}/terrain`
  (`services/terrain_grid.py`, GM only, <= 512 cells wide, LRU per revision) = class bytes (land /
  freshwater / biome paint argmax / elevation), roads, towns, km per px, latitudes. `planTravel`
  cuts the route into days and seeds each day's encounter (RR27 distance from roads and towns).
  The Atlas page's planner (`components/atlas/travel/`, lazy - never in the viewer chunk) and the
  party / trail / route drawing (`render/TravelLayer.ts`, flat view, root map only) via
  `AtlasViewer` props `travel` / `onMapClick` / `onMapDoubleClick`.
- **R8**: the Unexplored tools have "Reveal by" Brush / Path / Territory / Cell
  (`core/unexplored/revealShapes.ts`, one undo step each; automation `unexplored.revealPath` /
  `revealTerritory` / `revealCell`). Opening an atlas map reveals any party trail past
  `party.revealedPoints` (`components/editor/usePartyTrailReveal.ts`) and writes the count back.
  **R12**: `ScaleBarItem.daysPace` adds a "≈ N days" caption and day ticks (`overlay/scaleBarDays.ts`).
- e2e `table-top.spec.ts` (`TABLE_SHOTS=<dir>`), the R8 test in `editor-unexplored.spec.ts`.

**Outputs (S11, NM13)**, built 2026-12-02 - none of them writes the document:

- **F9 legend** = pure `editor/core/legend/legend.ts` `buildLegend` (only what is DRAWN: visible
  layers, the map view's hidden / shown lists, pin tiers, a rect for "on screen"; `player: true`
  runs `playerDocument` first) + `legendEditor.ts` (reads camera rect, view, floor, faction colours,
  catalogue off an open editor). `EditorLegendCard` sits in `EditorCanvasChrome`'s column, OFF by
  default (`useEditorUiStore.legendVisible` / `legendScope`, view-cluster `view-legend`), recomputes
  at most 4x a second and re-renders only when `model.key` changes. `editor/io/legendImage.ts`
  draws it on a canvas (light / dark / `parchment`); `drawLegend` is synchronous - await
  `preloadLegendImages` first (`renderLegendPng` does). `legend.get` / `legend.show`.
- **F7 handout** (`editor/io/handoutIo.ts`): the player render (GM-only rendered layers out, no
  blackout) in 2048 chunks, then pure `core/handout/handout.ts` `makeHandout` in a worker (paper,
  stains, torn alpha edge, explored-only from the Unexplored mask, guessed coasts from the land
  mask, dragon spots, `mistakes` warp; integer hashes, ONE golden - `HANDOUT_SHEET=<dir>` writes a
  look sheet). `runHandout` TRANSFERS its buffers - pass copies of anything you reuse. Ink pins,
  "here be dragons", title and a parchment legend are drawn after on a canvas. Output ▾ > Handout
  map… (`HandoutDialog` in `components/editor/OutputDialogs.tsx`), `handout.render`.
- **F21 atlas book**: the SERVER owns it (`services/atlas_book.py`, `POST /jobs/atlas-book`,
  `GET /atlas/worlds/{id}/book-plan`): hero first, each map followed by its children; published
  renders only (player renders + the blackout drop rule for a players' copy, shared with the place
  search via `_chains` / `_blackout_dropped`); cover, contents, map pages with a grid-reference
  frame, view pages, index ("p.N C3", place indexes + resolved pin names), PDF bookmarks
  (`_PdfWriter.add_outline`). The client (`editor/io/atlasBookIo.ts`) only adds each map's legend
  PNG and the open map's climate / biome / temperature / rainfall views (`paintDataMap`).
  Players' copy is the default. `book.make`; e2e `editor-outputs.spec.ts` (`OUTPUTS_SHOTS=<dir>`,
  `OUTPUTS_DARK=1`).

**Cities and towns (S12, NM9)**, built 2026-12-02 - contract `worldgen/city/types.ts`:

- **Pure generator** `city/build.ts` `buildCity(input, settings)`: convex ward cells (half-plane
  clipping, seeded by layout), wall loop pulled in off the water, gates on the arriving roads, main
  streets gate -> market, districts by rule, lots split recursively into buildings, points of
  interest picked by rule with a `why`. Integer hashes, ONE golden (`city.test.ts`). The site is a
  `CityInput` (water grid, rivers, roads, coast facing): from the map's land / freshwater layers and
  `doc.parent.context` (`applyCity.ts cityInputFor`), or synthetic from the settings for a blank map
  and the New map preview (`city/site.ts`, the SAME coast / river builders S5's From-context children
  use).
- **Writer** `worldgen/applyCity.ts` `generateCity`: ONE undo step "Generate city" onto layers found
  by `params.worldgenCity` (Districts regions, Fields / Streets / Buildings / City walls paths +
  shapes, Places pins, City names labels); a blank map first gets its ground (land + a recorded
  river). Ids `ct<part><seed36>.<ref>` - a re-run replaces only those. Facts in `doc.city`
  (`city/record.ts`: building use / district per shape id, places with why, `mPerPx`); the player
  filter drops it on both sides (shared case); fence / thieves' den / haunted house pins are GM-only.
  `mPerPx` (option and arg) sets the map's km units in the same step.
- **Make city map** (`editor/io/cityMapIo.ts`): a From-context child at the pin (S5
  `createDetailMap`, kind city / town, true km on globes) + `requestCreationRecipe` queueing
  `city.generate` with settings read off the settlement (population -> size, site reason -> site,
  rank -> walls). A flat parent's crop is a 64 px dot, so the true scale rides on the recipe's
  `mPerPx`. The pin links to the new map. Town card button, pin right-click menu.
- **Battle map from a building**: `makeBuildingBattleMap` makes a battlemap the building's size (5 ft
  squares from the record's `mPerPx`, door on the side its nearest street is) and queues
  `interior.generate` (`worldgen/applyInterior.ts` + pure `city/interior.ts`: rooms named by use,
  every room reachable from the front door, walls cut at doors, lights; golden). The place pin links
  to it. From the place card (`CityCards.tsx`, pin inspector) or a selected building shape.
- UI: Map › World › City or town… (`components/editor/city/CityDialog.tsx` + `CityFields.tsx`, shared
  with the New map screen's City / Town kinds, whose live preview draws `buildCity` on a canvas -
  `CityPreview.tsx`). Commands `city.generate` / `city.remove` / `city.info` / `cityBuilding.get` /
  `interior.generate` (not in the chat vocabulary - its size budget). e2e `editor-city.spec.ts`
  (`CITY_SHOTS=<dir>`, `CITY_DARK=1`).

**Battle-style generators and the other kinds (S13, NM10)**, built 2026-12-02:

- **One contract for five battle generators** (`worldgen/battle/types.ts`): `buildDungeon`,
  `buildCave`, `buildWilderness`, `buildBuilding`, `buildShip` return a `BattleLayout` in 5 ft
  SQUARES (floors of areas, paths, walls, doors, lights, labels, procedural props, GM notes).
  Pure, integer hashes, one golden each; `battle/index.ts` `buildBattleLayout(kind, partial)`
  normalises (`battle/settings.ts`: defaults, ranges, labels, `VESSELS`, `battleMapSquares`) and
  dispatches. A building's ground floor IS S12's `buildInterior`; upper storeys / cellar reuse its
  room rects so stairs line up.
- **ONE writer** `worldgen/applyBattle.ts` (`generateBattleMap`, `writeBattleLayout`,
  `removeBattleMap`): battlemaps only, ONE undo step "Generate <kind>". Makes the layout's floors
  (reuses ids, renames only default / previously generated names, never deletes a floor) and per
  floor its own layers by `params.worldgenBattle` (ground / props / walls / lights / labels / notes
  GM-only). Ids `bg<part><seed36>.<floor>.<ref>`: a re-run removes every `bg…` item, hand-made stays.
  The last run sits in floor 1's ground layer params (`worldgenBattleRun`); omitted args keep it.
  Props are `gen:` procedural props scaled to `sizeSq`. Walls / doors / lights are real, so a sent
  map is ready for fog and line of sight.
- Commands `dungeon|cave|wilderness|building|ship.generate`, `battlemap.remove`, `battlemap.info`
  (`automation/battleGenCommands.ts`; walls and lights are counted under the `paths` write scope -
  there is none of their own). UI: Map › Generate battle map… (`components/editor/battlegen/`:
  `BattleGenDialog`, `BattleGenFields` shared with the New map screen, `BattleGenPreview` +
  `drawBattleLayout` = a canvas schematic of the pure layout, floor tabs). New map: each battle
  kind opens on a generated preset (`BattlePreset.gen`, `NewMapSettings.battleGen`); building and
  ship size the grid; the old Three rooms / Tavern layouts and Empty stay.
- **Atlas kinds' generators** (`worldgen/kinds/`, `AtlasKind.kindGen` runs after the land in the
  New map recipe with the map's seed): `hexcrawl.terrain` (one terrain per hex of the map's hex
  grid + GM-only sites), `pointcrawl.generate` (sites + trails + travel-time labels, graph kept in
  the Sites layer's params), `seachart.generate` (soundings, currents, ports, reefs),
  `underdark.generate` (caverns and tunnels written as LAND, lakes as freshwater, fungus forests,
  sites with reasons), `planar.generate` (Great Wheel / world tree / Astral Sea / custom cosmos as
  shapes, links, labels, portals). Each: pure + golden, one undo step, own layers by
  `params.worldgenKind`, own id prefix. Commands in `automation/crawlCommands.ts` /
  `beyondCommands.ts`. None of the S13 commands is in the map chat vocabulary (its size budget).
  e2e `editor-battlegen.spec.ts` (`BATTLE_SHOTS=<dir>`, `BATTLE_DARK=1`).

### Art and the asset catalogue (ART, Plan/09)

Built 2026-11-29 (Sessions A + B). The stamp catalogue is ~40k `editor_assets` rows plus ~200
procedural props; **the editor never loads it whole**.

- **Sources** (`sourceKind`, `core/assets/types.ts` == the server's `source_kind()`): `artpack`
  (`art-pack:*` / `dd-pack:*` - Forgotten Adventures, 22k rows), `symbols` (`bank:kma`,
  `bank:sanson-1688`, `bank:kenney` - ink, 12.5k), `community` (`wd-pack:*`), `custom` (uploads),
  `wonderdraft` (built-in), `generated` (procedural props, client-side only), `bank`
  (`bank:game-icons`, always last unless favourited). Source order is per mode:
  battlemap art packs first, atlas ink symbols first.
- **Style is data**: `raw_data.style` mirrored as the tag `style:<id>`; registry in
  `core/assets/styles.ts`. A map's style is `doc.artStyle`, else its mode's house style (battlemap
  `fa-painted` + `generated-painted`; atlas `kma-ink` + `pd-engraving` + `wd-inked` +
  `generated-ink`). The browser filters to it by default; ranking is **style match, then source,
  then relevance**. An unstyled row (your uploads) is never hidden by a style filter and ranks as a
  match.
- **Paging** (`core/assets/catalog.ts`): `searchCatalog` / `catalogFacets` - the server pages,
  ranks and counts (`/editor-assets`, `/editor-assets/facets`: each facet group ignores its own
  filter; cached per filter set behind a `count(*), max(xmin)` table fingerprint). Anything new
  that lists stamps goes through those two, **never `catalog.all()`** (that is only what is loaded
  so far). `ensure(ids)` still resolves a document's stamps; favourites + recent preload idle.
- **Procedural props** (`core/props`, `core/assets/generatedProps.ts`): no DB rows. Ids
  `gen:<def>:<seed>` (never reuse one), merged into every page FIRST by `ApiAssetCatalog`
  (`extras`); `objectTextures.ts` routes a `gen:` url to `workers/propsClient.ts` (OPFS cache per
  `PROPS_VERSION`). Golden hashes pin each generator - change one on purpose, bump the version.
  Automation `prop.list` / `prop.place`. Session C (v3) added the built pieces no house-style art
  had (`battlemap/furniture.ts`: ship's wheel, anchor, bar counter, market stall - hard shapes are
  signed-distance solids, `sdfSolid`) and `battlemap/plants.ts` (leafy shrub, fern). **Look at a
  generator before shipping it**: `$env:PROPS_SHEET='<dir>'; npx vitest run propsSheet`
  (`PROPS_SHEET_IDS=a,b`) writes a contact sheet per prop on planks + grass with the layer's drop
  shadow. `shadePainted`'s `smoothR` / `aoR` must be integers (a 1.5 blur radius turned a whole
  prop black). Picking a tile in the asset browser arms the stamp tool (unless stamp / scatter /
  area fill is active); `e2e/tests/flows/editor-props.spec.ts` covers browser -> click -> placed.
- **Battlemap size** (`objects/footprint.ts`): a placement on a battlemap scales by project
  `pxPerSquare` / the art's `pxPerSquare` (FA 200), applied ONCE at placement (stamp tool, scatter
  `assetScales`, `stamp.place`) so geometry stays a pure function of object + asset. Flat decals
  (`noShadow`) are placed with `shadow: null`.
- **Hidden content**: `content:gore` rows (FA's horror biome) are excluded unless
  `include_hidden` / the "Gore" chip, or a tag filter names the tag.
- **Suggested for this map** (`core/assets/suggest.ts`): `doc.mapTags` (map-library vocabulary,
  `site:tavern`, `env:forest`...) -> weighted search terms; saved filter sets per mode live in
  `useAssetBrowserStore` (persist v1, `normalizeSavedFilter`).
- **Files and seeds** (all git-ignored, personal use - keep them out of Docker images and the DB
  backup): FA under `Database/Maintainance/assets/editor/art-packs/` (referenced in place),
  ink under `assets/editor/bank/symbols/`. Licences per item in `art_packs/manifest.json`,
  `asset_bank/manifest.json` + CREDITS.md; credits ride `raw_data.credit` into the export line
  (`credits.ts`). Commands (back up first, `./scripts/backup.ps1`):
  ```
  Database/Maintainance/.venv/Scripts/python.exe -I Database/Maintainance/scripts/import_art_packs.py --write --prune --max-per-set 6
  Database/Maintainance/.venv/Scripts/python.exe -I Database/Maintainance/scripts/seed_symbol_bank.py --exclude-set <east-asian + lumbia>
  Database/Maintainance/.venv/Scripts/python.exe Database/Maintainance/scripts/backfill_asset_styles.py
  Server/.venv/Scripts/python.exe Database/Maintainance/scripts/audit_editor_assets.py --style fa-painted   (or kma-ink; --mode)
  ```
  The re-seeders (`seed_editor_assets.py`, `import_wd_packs.py`, `seed_asset_bank.py`) apply the
  same style mapping (`importer/asset_styles.py`), so a re-seed keeps styles.
- **Licence rules**: the repo only fetches open-licence art (`fetch_asset_bank.py` checks each);
  FA is a local import of your own download and is never bundled or served beyond localhost;
  Inkarnate is never used (its terms forbid extraction).
- Perf: `e2e/tests/perf/catalogue.perf.spec.ts` (open, browser, search, API with 40k rows); the
  dress-test that proves coverage is `ART_DRESS=1 npx playwright test tests/flows/art-dress.spec.ts`
  (screenshots in `e2e/art-dress/`).

### Play map on Pixi (Phase P, EDP)

Built and made the only renderer 2026-11-28 - **Konva, react-konva and use-image are gone**.
Status, numbers and traps: `Plan/phaseP-handoff.md`; behaviour-by-behaviour parity:
`Plan/phaseP-parity.md`.

- `components/map/MapCanvas.tsx` lazy-loads `PixiMapCanvas.tsx`; the props and the
  `MapStageHandle` callers drive zoom / Reset View through (`stageRef`: `scaleX x y width height
  scale() position() batchDraw()`) live in `mapCanvasTypes.ts`. `?renderer=` no longer exists.
- `map/render/` is the scene (`PlayMapView.ts` renders on demand; `background.ts` streams the
  512² WebP pyramid, `tokens.ts`, `overlay.ts`, `fog.ts`). Coordinate maths (rotation/flip,
  framing, drafts, hit tests) is in `utils/mapCanvasMath.ts`, unit-tested.
- The canvas shows the hardware consent dialog on first use; `e2e/tests/base.ts` pre-answers it
  for smoke and flows (not perf - one perf test is about that dialog).
- **The drop cost is the page, not the canvas.** MapPage rebuilds every handler each render, so
  its children are wrapped in `utils/withStableHandlers.tsx` (memo + stable proxies that call
  the latest handler), SectionLayout memoises its chrome, and `useMapSession`'s `mapTokens`
  keeps each enriched token's identity while its inputs do. Before that a token drop
  re-rendered the toolbar, menus, dialogs and shell (~2/3 of the commit). New MapPage children
  with handler props should go through `withStableHandlers`; an element prop (a ReactNode)
  defeats the memo, which is why MapToolbar takes the quick bar as flat `quickBar*` props.
- `e2e/tests/perf/playmap.perf.spec.ts`: 20 tokens, 300 walls, fog, 9800x6720 floor. Asserts
  Pixi work p95 <= 8 ms and a drop commit below Konva's last same-run median
  (`KONVA_COMMIT_MS`: RTX 21.1, Iris Xe 16.3 ms; Pixi 7.7-8.7 / 7.9 ms at the panel's native
  240 Hz). **Frame-bound numbers need the display at native refresh** (`Get-CimInstance
  Win32_VideoController`): at 60 Hz (e.g. over Parsec) this read 25-27 ms and looked like a fail.
  `PLAYMAP_PROFILE=1 E2E_NO_MINIFY=1` writes a `.cpuprofile`. The perf projects run with
  Playwright tracing off: a trace snapshots the DOM in-page on every action and skews exactly
  this.
- `E2E_APP_PORT` / `E2E_API_PORT` / `E2E_BUILD_DIR` let two Playwright suites run side by side
  (5178 is taken on this PC by another app - use 5177).

### Desktop shell and AI automation bridge (Phase 1b, ED1b)

Built 2026-11-28. **WorldWatcher Desktop** (`desktop/`, Electron, own `node_modules` like `e2e/`)
wraps the same `Client/dist`; nothing in the app requires it.

- **Contract:** `Client/src/desktop/shellApi.ts` is the one global the preload exposes,
  `window.worldwatcherDesktop`. Read it only through `getDesktopShell()` and handle null.
  Every shell feature has a browser fallback (`desktop/shell.ts`: save picker / blob download,
  `showDirectoryPicker`).
- **Run:** `./scripts/desktop.ps1` (builds `Client/dist` if it is stale, then launches).
  `cd desktop; npm run desktop:pack` gives `desktop/dist/win-unpacked/WorldWatcher.exe`, which
  still serves the repo's `Client/dist` and `Server/.venv` (so it bakes in the repo path;
  override with `WW_REPO_ROOT`). Other overrides: `WW_DIST_DIR`, `WW_SHELL_PORT` (5180),
  `WW_API_PORT`, `WW_USER_DATA_DIR` (a separate profile), `WW_WONDERDRAFT_ASSETS`. Logs go to
  `%APPDATA%\WorldWatcher\logs\desktop.log` and `Server/logs/desktop-backend.log`.
- The app is served over **http://localhost:5180**, not file://, because BrowserRouter and OPFS
  need an origin. 5180 is inside the backend's CORS range. The shell forces the RTX
  (`force_high_performance_gpu` plus the WebGPU power preference) and enables WebGPU and an
  8 GB JS heap. Chromium's GPU-info log marks the Intel iGPU "active" because it drives the
  display; the WebGPU adapter really is the NVIDIA (tested: `E2E_EXPECT_GPU=nvidia`).
- **Backend:** if `/health` answers on the `Client/.env` port, the shell **adopts** it and never
  stops it. Otherwise it spawns uvicorn from the venv (no `--reload`), restarts it with backoff,
  and `taskkill /T`s it on quit. An adopted backend can be **stale**: on 2026-11-28 a pre-ED1
  `--reload` child on 8009 rejected deflated export chunks ("Chunk (0, 0) must be 2048x2048").
  If an export fails like that, restart the backend with `dev-backend.ps1 -Stop` / `-Detached`.
- **Bridge** (Plan/04 §2.3): `desktop/automation/` runs HTTP + WS on 127.0.0.1:17890. It needs
  a Bearer token (in `%APPDATA%\WorldWatcher\automation.json`, reset in Settings > Automation),
  rejects non-loopback Host/Origin, and is **off by default**. The CDP port (9339) opens only if
  the bridge was on at launch. The routes are `/automation/schema`, `command`, `document`,
  `screenshot` (main's `capturePage`), `events` (WS) and `health`. Requests go over IPC to
  `Client/src/automation/rendererHost.ts`, which runs the **command registry** in
  `editor/core/automation/` (pure TS, JSON-schema args, unit-tested).
  - **A new editor feature registers its commands there, one entry each**, so the AI can do
    whatever the UI can.
  - A batch is one undo step, labelled "(via automation)" (`History.beginGroup/endGroup`). It
    still writes through `writeDoc`/`writeRaster`, so journal replay is unchanged.
  - `history.*`, `project.open/create` and `app.navigate` are barriers: each closes the
    current undo step.
  - Dev and `VITE_EDITOR_SPIKE=1` builds also expose `window.worldwatcher.automation`, which
    runs the same code path. `e2e/tests/flows/editor-automation.spec.ts` drives it.
- **Demo:** with the shell running and the bridge on, run `node desktop/automation/demo.mjs
  [--keep]`. It creates a scratch world, then a map, landmass, forest, screenshot, save and
  export, then deletes the world.
- **Tests:** `cd desktop; npm run test:automation` (node, the server and auth). `cd e2e; npm
  run desktop` launches the shell with Playwright's `_electron` on 5177/8018, with its own build
  and profile. `E2E_DESKTOP_FLOWS=all` adds every flow except the ones needing a second
  browser context or the player view. The harness pins the window's content area to the
  browser projects' 1600x900, because flows click at fixed positions.

### The Play page

The most important screen in the app, and the most machinery per pixel. Worth
knowing before touching it:

- `components/play/layout/playLayoutTrees.ts` — the 6 layouts as row/column
  split trees, **presets that seed an editable copy, not fixed shapes**.
  Splitting a pane writes to `usePlayLayoutStore.customTrees[layoutId]`; picking
  the preset again or "Reset this layout" discards it. Read the live tree with
  `getLayoutTree` / `getLayoutSlots` — never `PLAY_LAYOUTS[id].slots`, which
  only describes the unedited preset. `SplitPane.tsx` is the one generic
  renderer, and `LayoutGlyph.tsx` draws each preset's toolbar icon *from the
  same tree*, so a new preset gets a correct icon for free. Don't hand-pick an
  MUI icon for a layout; that is how the old icons came to show the wrong pane
  counts. Slots are `p1`–`p8`; a split allocates the lowest free one.
- **Both Play stores must tolerate older persisted records.**
  `usePlayLayoutStore.resolve` and `usePlayItemsStore`'s `normalizeSlot` fill in
  fields a record saved before a feature existed is missing. Skipping that is
  how a change that merely *reads more* of the stored shape (a loop over all
  sub-window kinds; a flag that now applies to every pane, not just chat ones)
  took the Play page down twice on 2026-09-04. Verify such changes against a
  hand-injected legacy record, not cleared storage.
- `PaneHeader.tsx` owns `PANE_HEADER_HEIGHT` (40px) and every pane's chrome:
  kind switcher, truncating title, actions, close button — and it is the drag
  handle. All three pane bodies render it; none of them draws its own header.
- Closing a pane sets its kind to `'empty'` (a real `PlayWindowKind`), leaving
  a droppable placeholder; "give space back" marks it in `dismissedPanes` and
  `SessionRunnerWorkspace` prunes it out of the tree, which is what makes the
  effective layout change without changing `layoutId`.
- `paneDrag.tsx` + `PaneDropZone.tsx` — native HTML5 drag; dropping one pane
  header on another swaps them. Both stores swap in step: `usePlayLayoutStore`
  for the assignment, `usePlayItemsStore` for the tab sets and pins.
- **Items state is per pane slot, not per campaign** (`usePlayItemsStore`,
  persist version 2). Two Items windows must behave independently; anything you
  add there takes a `slot`. That slot is typed `ItemsSurface = PaneSlot |
  'map'`, not `PaneSlot`: the map page's sidebar has a **Reference** section
  rendering the same `ItemsWindow` on a fifth `'map'` surface, so the Items
  window is no longer Play-only and a change there shows up in two places. It
  is what lets a map token or an initiative row open its creature in the Stats
  sub-window (`MapPage.showCreatureInReference`).
- **Every Items sub-window is ranked by relevance blended with recorded
  usefulness, never alphabetically, and never starts empty.** `tableSearch.ts`
  holds the ranking (`usageScore` is the kind-agnostic half, `rankByUsefulness`
  the generic ranker, `rankTablesByUsefulness` the table-flavoured one) and
  `useItemUsageStore` the signals, keyed per campaign AND per `ItemsTabKind`.
  All five sub-windows record an open on focus and a use on first expand, and
  all five end in the shared `ItemsBrowseSection` (Browse heading, live count
  chip, `BROWSE_PAGE` rows at a time, "Show N more" plus a scroll sentinel).
  Add a sixth sub-window and it inherits all of that.
- **The Map pane is a live DM map** (PM1, `components/play/map/`):
  `MapPaneSession` runs `useMapSession` + `MapCanvas` on the same floor WS room
  as the map page. What it shows follows the pane's **measured** size
  (`mapPane.ts` `mapPaneTier`, ResizeObserver on strip+canvas), never the
  preset: *compact* (every size) = canvas, pan/zoom, fit, drag tokens,
  right-click `TokenQuickMenu`, type-a-number `QuickHpPopover`, double-click ->
  Stats in an Items pane, current turn highlighted, Next turn in the header,
  map picker / floor switcher / player view / "open full map"; *full* (area
  >= 500k px, >= 560 wide, >= 360 tall - every half and a third at 2000x1000,
  not a quarter) adds the initiative strip (Prev/Next, Start combat, Run
  encounter) and C/V/Q/X templates + "Apply to N" + the F fog brush. Walls,
  grid, the token library and map creation stay on the full page.
  **One live Map pane per Play page** (`mapPaneOwner`): a second shows "already
  open in another pane" - two sessions on one floor would race their fog
  writes. Map hotkeys fire only while the pane is hovered or focused and never
  take D / Enter / Ctrl+. (`mapPaneActions`). The picked map is still
  `usePlayUiStore.mapId`. Opening a stat block never converts the map's own
  slot or the session note into Items.

## Running it

Two independent options — don't mix them.

**Docker (the whole stack, closest to deployed):**

```powershell
./scripts/up.ps1          # docker compose up -d + prints URLs
```

Serves the app at `http://localhost/campaigns`. Images are pulled from Docker
Hub, not built locally. On first run the DB restores from
`Database/WorldWatcher_DB_Backup_v1.sql`; re-seed with `docker compose down -v`.

**Native dev (what you want for iterating):**

```powershell
# backend - supervised and detached; survives the terminal that started it
./scripts/dev-backend.ps1 -Detached
# frontend
cd Client; npm run dev        # http://localhost:5173
```

### Why the backend kept "randomly stopping"

It never crashed. Both old logs (`Server/server.log`, `server_restart.log`) end
mid-request with no traceback and no shutdown line: the process was **killed**,
because uvicorn was a child of whatever shell or agent session started it and
died with it. Nothing brought it back, and `app.main`'s lifespan opens a DB
connection at startup, so if Postgres is not up yet uvicorn *exits* rather than
retrying.

`scripts/dev-backend.ps1` is the answer to all of that. It reads the port from
`Client/.env` (so the two cannot drift), starts uvicorn from the venv, restarts
it whenever it exits with backoff, and logs to `Server/logs/`.

```powershell
./scripts/dev-backend.ps1 -Detached   # start, hand the prompt back
./scripts/dev-backend.ps1 -Status     # listening? answering /health?
./scripts/dev-backend.ps1 -Stop
./scripts/dev-backend.ps1 -Install    # per-user scheduled task: up after every logon
./scripts/dev-backend.ps1 -Uninstall
```

`-Install` is the only thing that makes it survive a reboot or a logoff, since a
scheduled task runs under the Task Scheduler service rather than under any
terminal. Everything else about the script works without it.

### Ports — read this before starting the backend

The backend port has drifted repeatedly because stale processes held ports open
(8000 → 8001 → 8002 → 8003 → 8006 → 8007 → 8008 → 8009). **The cause, found
2026-11-28:** `uvicorn --reload` serves from a multiprocessing child
(`spawn_main(parent_pid=…)`) that inherits the listening socket. Kill the reloader
parent and the child lives on, still serving the *old* code, while
`Get-NetTCPConnection` reports the *dead parent's* pid, so killing "the owner"
did nothing. Kill the child: find `python.exe` processes whose `ParentProcessId`
is that dead pid. `dev-backend.ps1 -Stop` now kills the whole tree
(`Stop-PortHolder`), so this shouldn't recur. Don't use `uvicorn --workers` on
Windows ad hoc for the same reason. **The port is whatever `Client/.env` says**,
currently `8009`:

```
VITE_API_BASE_URL=http://127.0.0.1:8009/api
VITE_WS_BASE_URL=ws://127.0.0.1:8009/ws
```

**127.0.0.1, not `localhost`** (ED1a, measured 2026-11-29): the backend listens on IPv4 only, so
Chromium's IPv6-first `localhost` costs ~300 ms per fresh connection (127.0.0.1: 2-5 ms). The e2e
builds use 127.0.0.1 too.

There is no Vite dev proxy, so the client talks to that absolute URL directly.
If you must move the port, change `Client/.env` and restart Vite, otherwise the
UI silently fails every request. `Server/.env` and `core/config.py` now both say
8009 as well (they said 8000 long after the client moved); the README still says
8001 and is stale. `dev-backend.ps1` reads the port out of `Client/.env`, so use
it rather than retyping a `--port` flag.

Always use `Server/.venv/Scripts/python.exe -m uvicorn`, never a bare
`uvicorn`. Backgrounding a bare `uvicorn` here has silently run under the pyenv
global Python instead of the venv, producing confusing import errors.

**The CORS allowlist used to be 5173-only**, so if 5173 was already taken and
Vite fell back to 5174 the app loaded but *every* request failed with a CORS
error and the page sat on a spinner — which looks exactly like a dead backend.
`ww_cors_origins` in `core/config.py` now covers **5173-5180 on both
`localhost` and `127.0.0.1`**, so Vite's whole fallback range works. Note that
`Server/.env` overrides the default, and it was updated to match; a stale
`WW_CORS_ORIGINS` there will reintroduce the symptom. Override per-shell with:

```powershell
$env:WW_CORS_ORIGINS="http://localhost:5173,http://localhost:5174"
```

That fallback is still worth noticing for a second reason: two dev servers means
one of them is serving stale modules. Check which port Vite actually printed.

## Verifying a change

The gates are:

```powershell
cd Client; npm test            # vitest     — unit tests, all pass
cd Client; npx tsc -b          # type-check — clean, keep it that way
cd Client; npx oxlint src      # lint       — 11 warnings, no errors
cd Client; npm run build       # tsc -b + vite build, and it passes
cd Server; .venv/Scripts/python.exe -m pytest -q   # backend, throwaway DB
cd e2e; npm run flows          # browser flow tests on scratch data
./scripts/backup.ps1           # before a session; restore.ps1 -List
cd e2e; npm run smoke          # browser   — every route loads, ~25 s
cd e2e; npm run perf           # frame-time/memory budgets, real GPU (perf:igpu = iGPU)
cd e2e; npm run desktop        # the Electron shell (E2E_DESKTOP_FLOWS=all = flows inside it)
cd desktop; npm run test:automation   # bridge server: auth, loopback, IPC round trip
```

**Tiered checks (the user's call, 2026-12-02): start cheap, escalate only on a reason.**
Tier 0 while iterating: vitest on the files you touched (node benchmarks instead of browser
perf for pure engine work). Tier 1 once at the end of a session: `npm test`, `tsc -b`,
`oxlint`, `build`, pytest for touched backend modules, the e2e specs for the feature, smoke.
Tier 2 only when a hot path changed (render loop, Pixi layers, MapPage re-renders, tiles,
interactive-tool workers): the ONE matching perf spec on the RTX, iGPU only if within 20% of
budget. Tier 3 (full perf + soak) only at the end of a plan or after Tier 2 fails twice. Never
run the full `npm run flows` or the whole perf suite mid-plan.

**`e2e/` is the browser gate, and it's how to test UI.** It's a Playwright suite in
its own folder with its own `node_modules`, so installing there never touches
`Client/node_modules` under a running Vite. First time: `cd e2e;
$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1; npm install` (Chromium 1234 is already
in `~/AppData/Local/ms-playwright`).

- `npm run smoke` builds the client and starts **its own** servers: `vite preview`
  on 5179 and a single-process backend without `--reload` on 8019, against the
  dev DB. It loads every route in `routes.tsx` 8-way parallel and fails on a
  blank `#root`, an uncaught error, a console error or a Vite 504. Your dev
  servers are untouched. `E2E_BASE_URL=http://localhost:5173 npm run smoke`
  tests the running dev servers instead (slower, no build).
- `npm test` also runs `tests/flows/*.spec.ts`. Flows that **write** use the
  `scratch` fixture (`tests/flows/scratch.ts`), which creates a throwaway world
  and campaign and deletes everything afterwards. Never write to the DM's real
  campaigns. `examples.spec.ts` has the two templates (scratch write, read-only).
- **Prefer a scripted test over Playwright-MCP click-throughs.** One MCP click
  costs a model round trip; a script re-runs in seconds. Write the flow once in
  `e2e/tests/flows/`, run it, keep it. Use the MCP tools only to explore a page
  you're about to script.
- Add new routes to `ROUTES` in `tests/smoke.spec.ts`. External calls
  (`/api/external/*`, GitHub/Docker Hub) are stubbed in `tests/base.ts`, because
  GitHub rate-limits repeated runs.
- Speed notes (measured): the single backend process is the bottleneck past 8
  workers, and the dev server is ~10× slower per page than the preview build.

`npm test` (Vitest, `test` block in `vite.config.ts`) is node-only and runs in
well under a second. It covers the pure, risky modules - `mapFit`, `fogMask`,
`visibility`, `playLayoutTrees`, `tableSearch` and the map raw_data handling in
`adapters.ts` - via `*.test.ts` files beside each module, which `tsc -b`
type-checks too. New pure logic should get a test there. There is no DOM / React
component testing; UI still means running the app.

`npm run build` no longer produces one big bundle: every page in `routes.tsx`
is a `React.lazy` import, so the entry chunk is ~197 kB (62 kB gzipped) across
~114 chunks, with Pixi in its own lazily-loaded chunks and TipTap in a shared editor one.
Vite still warns about a chunk over 500 kB — that is the TipTap chunk, not a
regression.

**Do not use `npx tsc --noEmit` here.** The root `tsconfig.json` is a solution
file — `"files": []` plus two project references — so a bare `tsc --noEmit`
compiles **zero files** and exits 0 no matter what is broken (`tsc --noEmit
--listFilesOnly` prints nothing). It was treated as the type-check gate for a
long time and never checked anything. Use `npx tsc -b`, or
`npx tsc --noEmit -p tsconfig.app.json` for the errors without build info.

`npm run build` used to fail on 18 "pre-existing library-version mismatch"
errors in 11 files. **They are all fixed as of 2026-09-04** and the build is
green. They were never an unfixable mismatch — each was a MUI v9 API removal
with a documented replacement (`<Stack justifyContent=>` → the same value in
`sx`, `primaryTypographyProps` → `slotProps.primary`, `PaperProps` →
`slotProps.paper`, Autocomplete's `params.InputProps` → `params.slotProps`),
plus `JSX.Element` → `ReactElement` for React 19 and one real Konva typing on
`onTap`. See `B0` / `E9` in `checklist.txt`. **A `tsc -b` error is now always
yours.**

For backend changes, hit the endpoint — the API serves interactive docs at
`/docs`. For DB state, connect directly:

```powershell
psql -h localhost -U postgres -d WorldWatcher_DB
```

Credentials come from `Server/.env` (git-ignored). Migrations:

```powershell
cd Server; .venv/Scripts/python.exe -m alembic current
cd Server; .venv/Scripts/python.exe -m alembic upgrade head
```

## Conventions that matter here

- **Reference, never duplicate.** This is the core rule of the data model. Any
  field naming a creature, NPC, spell, magic item, skill, damage type,
  condition or CR must FK to the existing entity, with encounter-specific
  metadata (quantity, role, attitude) living on the join row. Free-text
  restatement of an entity is a bug.
- **Chat messages and note/article bodies are all HTML** and all edited with
  TipTap. `ChatComposer` is the one chat input (compose and edit), a small
  subset of `TipTapArticleEditor`'s toolbar; `utils/bbcode.ts`'s `bbcodeToHtml`
  now only renders *legacy* bodies, converted on open by `toEditorHtml`.
- **Random tables have three orthogonal dimensions**, kept as three separate
  fields and never collapsed: exactly one `category` (a node in a browsable
  tree — what the table is about), many `tags` (faceted: `env:forest`,
  `tier:1`, `theme:horror`), and exactly one `format` (how it rolls). Do not
  add category nodes per environment or tier; that belongs in tags and makes
  the tree explode combinatorially.
- **Server DTO vs domain type.** `Client/src/api/types.ts` holds server shapes,
  `Client/src/types/` holds domain shapes, and `Client/src/api/adapters.ts`
  maps between them. New endpoints get a resource module in
  `Client/src/api/resources/`, not ad-hoc `fetch` calls.
- **One Zustand store per domain**, named `use<Domain>Store.ts`. UI preference
  state (layouts, pins, collapse) persists to `localStorage` through these
  stores — follow `usePlayLayoutStore.ts` as the pattern.
- **Itemized multi-value text fields** (NPC personality, appearance, secrets,
  relationships) are stored as newline-joined Text on the server and edited
  with `ItemListField` on the client. Reuse that pattern rather than inventing
  a new one.
- **One UI scale, applied through the design system.** `theme/uiScale.ts`
  holds `UI_SCALE` (default 0.6 - 1 on a touch device, `pointer: coarse` - persisted,
  changed in Settings) and `su(px)`;
  `theme/layout.ts` holds every chrome measurement that scales. A new fixed
  size that is part of the *chrome* goes through `su`. **Do not reach for CSS
  `zoom` or `transform: scale`** - MUI v9 positions overlays through
  `@popperjs/core` v2 and Popover's own rect math, neither of which compensates
  for a scaled ancestor, so a tooltip lands 84px off its anchor and `100vh`
  stops meaning the viewport. Measured; see `I-S` in `checklist.txt`. Map and
  note-canvas geometry is excluded from scaling on purpose.
- **Reuse before adding.** The codebase already has search bars, filter chip
  groups, pinnable rows, split panes and BBCode/TipTap editors. Look for the
  existing component before writing a parallel one.
- Some files are large by intent (`EncounterFormDialog.tsx` ~1600 lines,
  `adapters.ts` ~1400, `MapPage.tsx` ~1550). Match the surrounding style;
  don't opportunistically refactor them as part of an unrelated change.

## Known dead weight

The old random-table subsystems' backend (`models/situational_table.py`, the
`situational_tables.py` and `random_encounter_tables.py` routers and their
schemas) is **gone** — deleted, and unregistered from `api/router.py`. That was
`E5`, and it is done. Don't reintroduce them; random tables are one unified
system now (`models/random_tables.py`).

`components/layout/AppShell.tsx` (the pre-redesign shell) is **gone**, deleted
2026-11-27 once it had no callers. Every page uses `SectionLayout`; the tour's
`data-tour` targets live on `shell/TopBar.tsx`.

`BBCodeEditor.tsx` is **gone** too, along with `utils/bbcode.ts`'s
`BBCODE_TOOLBAR_TAGS` (its only remaining caller). That was `N7`. The rest of
`utils/bbcode.ts` is very much alive: `bbcodeToHtml` renders chat messages and
legacy note bodies, and `buildEntityRefTag` writes chat mentions.
