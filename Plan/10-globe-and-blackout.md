# 10 · Globe view and unexplored blackout

[← Plan index](README.md) · checklist ID **GLB** (sub-steps GLB0-GLB9)

## The plan in one table

**Two sessions** finish this. A third runs only if Session 2's seam and speed checks leave work.
Rough wall-clock: **1 ≈ 4-6 h, 2 ≈ 4-6 h, 3 ≈ 1-3 h** (most of it is agents and the gates
running; the full e2e perf gate alone is ~25 min).
Start each as a **new session**, paste its prompt, and let it commit before the next one starts.
**Look first:** the mock-ups in `screenshots/globe/` (§3) show every new screen. Change §2's
decisions or §3's screens before Session 1 starts; that's the cheap time to change them.

| Session | Start when | Paste this | What it does | Done when |
|---|---|---|---|---|
| **1: blackout, globe maps, globe view** ✅ done 2026-11-30 (leftovers: checklist GLB-S1) | Phase 9 and Plan/09 Session B are committed (see "When" below) | *Run Plan/10-globe-and-blackout.md Session 1.* | Adds the **Unexplored** layer (black / parchment / mist), the reveal brush and its player rules. Adds **2:1 globe maps** (New Map preset, "Make globe-ready" for old maps, landmass that wraps). Adds the **Globe view** in the editor (rotate, zoom, lighting, graticule) with pins and labels placeable on it | You can black out half a world map, reveal a coast with the brush, flip to the globe and spin it, and drop a pin on it, and players never see what's under the blackout |
| **2: edit on the globe, Atlas page globe** ✅ done 2026-11-30 (leftovers: checklist GLB-S3) | Session 1 is committed | *Run Plan/10-globe-and-blackout.md Session 2.* | Brushes (land, paint, freshwater, unexplored) and stamps work on the globe, with pole correction and the left-right seam handled. The seam audit (coast effects, textures, vignette, objects crossing the edge). The globe on the **Atlas page** for GMs and players. Docs and ✅ marks | You can paint a coastline and drop a forest straight onto the globe with no visible seam, and the Atlas page shows the published world as a globe with the blackout |
| **3: only if needed** ✅ done 2026-11-30 (checklist GLB-S3 ✅, list empty) | Session 2 lists seam or speed items it couldn't close | *Run Plan/10-globe-and-blackout.md Session 3.* | Closes Session 2's leftover list | That list is empty |

### When to run it (and why not in parallel with Plan/09)

**Run it after Plan/09 Session B. Session C of Plan/09, if it runs at all, can overlap with
Session 1 here.** Running this in parallel with Plan/09 A or B is possible but not worth it:

- **Same files.** Both touch `EditorPage.tsx`, `EditorTopBar.tsx`, `EditorToolRail.tsx`, the
  keymap, `automation/index.ts`, `stampTool.ts` / `objects/geometry.ts` (Plan/09 changes stamp
  scale, this adds globe placement), `CLAUDE.md`, `checklist.txt` and Plan/07. Two sessions
  editing those at once means merge conflicts in the files that matter most.
- **One GPU.** Both sessions' gates include `npm run perf`, which measures frame times on the
  RTX. Two suites at once skew each other's numbers, so a pass or fail means nothing.
- **Plan/09 A changes how the stamp catalogue loads**, and every editor e2e flow loads it. A
  globe session started before that lands tests against a catalogue that's about to change.
- A parallel run would need a git worktree with its own `npm install` in `Client/` and `e2e/`
  (never junction `node_modules`), its own e2e ports (`E2E_APP_PORT=5177`,
  `E2E_API_PORT=8018`) and perf runs taken in turns. That costs about what it saves.

**Plan/09 Session C** is generating art with the local image model, which barely touches the
code. It *can* run alongside Session 1 here, as long as neither runs `npm run perf` while the
image model is using the RTX.

Full order: **Phase 9 → Plan/09 A → Plan/09 B → (Plan/09 C ‖ Plan/10 Session 1) → Plan/10
Session 2 → (Session 3)**.

---

## Session 1: blackout, globe maps, globe view

**Start when:** Plan/09 Session B is committed (`git log`, `git status` mostly clean). Use
parallel agents: one for the Unexplored layer (§4.1 + §4.2, client and server), one for globe
maps and the wrapped landmass (§4.3, §4.4), one for the globe view (§4.5) once §4.3's
`projection` field exists.

1. **Unexplored layer (GLB1)**, see §4.1: layer kind, renderer, the three styles, GM
   translucency and "Preview as players", the reveal / hide brush (F / Shift+F), "Reveal
   territory", "Reveal selection", "Hide everything".
2. **Player rules (GLB2)**, see §4.2: the player filter on both sides (shared cases), the
   publish split (a player render whenever an Unexplored layer exists), the viewer's
   blackout mask, and detail maps inheriting the blackout.
3. **Globe maps (GLB3)**, see §4.3: `canvas.projection`, the New Map "World (globe)" preset
   at 2:1, "Make globe-ready" for existing maps (pads with ocean + Unexplored).
4. **Landmass on the sphere (GLB4)**, see §4.4: globe maps generate on the sphere (wraps
   left-right, no pinched poles), new goldens; flat maps byte-identical (old goldens untouched).
5. **Globe view (GLB5)**, see §4.5: Flat | Globe switch (Alt+G), the sphere shader, the live
   globe texture, rotate / zoom / reset, lighting, graticule, "Open flat view here".
6. **Pins and labels on the globe (GLB6, first half)**, see §4.6: the input projector, so the
   pin and label tools work on the globe. Other tools show as "flat view only".
7. **Automation:** `unexplored.*`, `canvas.makeGlobeReady`, `globe.*` (§4.8).
8. **Tests:** §5's Session 1 rows.
9. **Gates:** `npm test`, `tsc -b`, `oxlint`, `npm run build`, backend pytest, the editor and
   atlas e2e flows, smoke, `npm run perf` (add the globe perf spec). Then commit and mark
   GLB1-GLB5 ✅ in `checklist.txt`, update Plan/07.

## Session 2: edit on the globe, Atlas page globe

**Start when:** Session 1 is committed.

1. **Brushes and stamps on the globe (GLB6, second half)**, see §4.6: elliptical dabs by
   latitude, dabs split across the seam, stamps placed from the globe, Space-drag rotates.
2. **Seam audit (GLB7)**, see §4.7: the distance field wraps on globe maps; coast noise,
   water / ground / material textures, vignette and paper, frame / compass / scale bar,
   objects and labels crossing the edge. An automated seam test.
3. **Atlas page globe (GLB8)**, see §4.9: the light viewer gets the globe (no editor bundle),
   pins and the blackout on it, Flat | Globe toggle, player preview.
4. **Docs (GLB9):** a "Globe and unexplored blackout" section in CLAUDE.md; mark GLB ✅ in
   `checklist.txt`, update Plan/07 and this file's table. Anything not closed goes under GLB
   as **Session 3** items.
5. **Gates**, then commit. The perf gate must include the globe spec on both GPUs
   (`npm run perf` and `npm run perf:igpu`).

## Session 3: only if Session 2 left items

- Close the listed seam / speed items. Don't widen scope (territories, paths, lasso and shapes
  on the globe stay out unless you ask; §2).

---

# Details

Sessions read these sections. The table above is all you need.

## 1 · What exists to build on

| Need | Already there |
|---|---|
| A mask you paint and erase | Raster layers + `SparseMaskTiles`, `stampDab`, `editRaster`, the filter layer's "removed here" mask (Phase 7) |
| Hiding things from players | `playerDocument` / `player_document` (one pure function per side, shared cases), GM-only layers, the publish split into GM and player renders (Phase 8) |
| Padding an old map to 2:1 | Canvas resize / crop (`core/canvas/resize.ts`, one history group, Phase 9) |
| Generating land | `procgen/landmass.ts` (integer-hash noise, whole-map positions, goldens) |
| A whole-map picture to wrap on a sphere | `EditorScene.renderRegion`, the published render + WebP pyramid |
| Drawing pins in screen space | `pinTextures.ts`, `pinGlyphPaths.ts` (Atlas viewer and editor) |
| A light viewer that must stay small | `AtlasViewer` + `AtlasScene` (WebGL2, ~49 kB, no editor imports) |

Nothing here needs a new library: the globe is one fragment shader on a quad in the existing
PixiHost (ray-sphere intersection, sampling an equirectangular texture). No three.js.

## 2 · Decisions

**Already made (the user's, 2026-11-29):**
- Globe maps are **2:1 equirectangular** and wrap left to right.
- Globe editing covers **pins, labels, stamps, terrain brushes and paint brushes**.
  Territories, paths, lasso and shapes stay flat-view only.
- Blackout is for **atlas maps**. Battlemaps keep fog of war.

**Defaults this plan picks (change them here before Session 1 if you want something else):**

| Topic | Default | Alternatives |
|---|---|---|
| Blackout look | **Parchment "terra incognita"** for players (aged paper, faint hatching, soft torn edge); **black** and **mist** as options per layer | Black only |
| GM sees | The map **under a 55% veil** with a dashed edge, plus "Preview as players" (like the map page's fog) | Fully hidden for the GM too |
| Edge | Soft, noise-broken (integer hash, like the coast edge) | Hard edge |
| What blackout hides from players | Everything under it: the art (baked into the player render), **pins** whose point is under it, territory **outlines and names** under it, detail-map outlines | Pins only |
| Sizes for globe maps | **4096×2048**, **8192×4096** (default), 16384×8192 experimental | — |
| Unexplored hotkey | **F** reveal, **Shift+F** hide (free in both modes today) | — |
| Globe toggle | **Alt+G** and a Flat / Globe switch in the top bar | — |
| Globe texture size | 8192×4096 on the RTX, 4096×2048 on the iGPU / Low profile (Memory Governor can step it down) | — |
| Stamps near the poles | Placed with their normal (uniform) scale, so on the globe they look narrower above ~60°. No new stretch field | Add a non-uniform `sx` to objects (touches every object path) |
| Old maps on the globe | Not shown on the globe until "Make globe-ready" pads them to 2:1 | Show stretched |

## 3 · What it looks like (mock-ups)

Rendered from `mockups/10-globe-and-blackout.html` (open it in a browser, or re-render with
`node Plan/mockups/render.mjs`). They're mock-ups, not the real app: they show layout,
controls and wording, which is what to change now.

| # | Screen | File |
|---|---|---|
| 1 | Editor, flat world map with the Unexplored layer (GM view: veil + dashed edge), the reveal brush options and the layer at the top of the stack | `screenshots/globe/1-editor-blackout.png` |
| 2 | New Map dialog with the "World (globe)" preset and 2:1 sizes | `screenshots/globe/2-new-map-globe.png` |
| 3 | "Make globe-ready" for an existing map | `screenshots/globe/3-make-globe-ready.png` |
| 4 | Editor, Globe view, painting land with the brush (elliptical cursor, flat-only tools greyed) | `screenshots/globe/4-editor-globe.png` |
| 5 | Atlas page, player preview, the published globe with the parchment blackout and pins | `screenshots/globe/5-atlas-globe-player.png` |
| 6 | The three blackout styles side by side | `screenshots/globe/6-blackout-styles.png` |

## 4 · Code to build

### 4.1 Unexplored layer (GLB1, Session 1)

- **Layer kind `unexplored`** (`document/types.ts`), group `overlay`, at most one per map, fixed
  id `UNEXPLORED_LAYER_ID` like freshwater (`document/unexplored.ts`: `ensureUnexploredLayer`,
  a journaled `writeDoc`, not an undo step). Add it to `RASTER_KINDS` so its R8 mask (store id =
  layer id) saves, journals and undoes like any raster, and to the save / migrate / copy paths
  through `ownsRaster`. No schema bump.
- **The mask means "unexplored here"** (255 = hidden). A new layer starts empty; "Start with
  everything unexplored" in New Map (and "Hide everything" in the menu) fills it. Stored at 1:4
  like the other masks, so an 8K map's mask is 2048×1024.
- `params`: `{ style: 'parchment' | 'black' | 'mist', edge: 0..1 (softness), gmOpacity: 0..1
  (default 0.55), label?: string }` (`label` = optional "Terra incognita" text drawn on the
  parchment at a fixed spacing; off by default).
- **Renderer** `render/UnexploredRenderer.ts`: one shader quad (`engine/shaders/unexplored.ts`,
  GLSL `#version 300 es` + WGSL) reading the mask texture with the integer-hash edge noise from
  `coastEdge.ts`. Parchment = a WD paper ground texture (`/editor-textures/ground`) + hatching
  in the shader; black = flat; mist = soft noise. Drawn in a **new overlay slot above labels
  and overlays** (`overlaySlots.unexplored`, under trace / measure), so it covers labels,
  compass and frame too. Register its container in `layerContainerSources`.
- **GM view:** drawn at `gmOpacity` with a dashed iso-line at the edge. **"Preview as
  players"** (top bar eye toggle, also `unexplored.preview`) draws it opaque. Export / publish
  passes pick the mode explicitly (§4.2).
- **Tools** (`tools/unexploredTools.ts`): F reveal brush (erases the mask), Shift+F hide brush
  (paints it), round dab with softness (`stampDab` - no new dab code in Session 1). Tool
  options: size, softness, Reveal / Hide switch, style, "Preview as players".
- **Actions** (menu, right-click, palette, automation): *Reveal territory* (rasterise a
  territory's smoothed outline into the mask as a reveal), *Reveal selection* (the lasso),
  *Hide everything*, *Reveal everything*. Each is one `editRaster` undo step.
- **Editing under it:** every other tool keeps working under the blackout for the GM. Revealing
  is just the brush; nothing is lost when you hide or reveal.

### 4.2 Player rules (GLB2, Session 1)

- **Player filter** (`atlas/visibility.ts` `playerDocument` == `services/atlas_visibility.py`
  `player_document`, shared `playerFilter.cases.json`): the Unexplored layer is **kept** (it's
  what hides things). Pins whose point is under the mask (sampled at the pin's x/y, value ≥
  128) are dropped. Territories that are **entirely** under it are dropped; partly covered ones
  keep their shape (their outline is drawn under the viewer's mask, below). Detail-map links
  whose rect is entirely under it are dropped.
- The filter stays pure: it takes an optional `isUnexplored(x, y)` sampler. The client builds
  it from the mask store; the server builds it from the layer's tiles on disk with NumPy (the
  WD importer already reads and writes these tiles). The shared cases carry a tiny inline mask.
- **Publish** (`io/publisher.ts`, `services/map_publish.py`): an Unexplored layer with any
  hidden pixel forces the GM / player split. The player render draws it opaque in its style;
  the GM render leaves it out. The render key includes the mask, so a reveal re-publishes.
- **Viewer mask:** the light view (`GET /atlas/projects/{id}/view`) gains
  `unexploredMaskUrl` - the mask at 1:16 as a PNG (`/atlas/projects/{id}/unexplored.png`,
  player-safe: it's only the shape). `AtlasScene` draws it over its screen-space layer, so
  territory outlines and names under the blackout are hidden too, not just the baked art.
- **Detail maps** (`detailResample.ts`): the Unexplored mask is resampled with land /
  freshwater / paint (same layer id in the child), and "Re-pull terrain from parent" re-pulls
  it. A detail map of an unexplored corner starts unexplored.

### 4.3 Globe maps (GLB3, Session 1)

- `doc.canvas.projection?: 'flat' | 'equirect'` (omitted = flat). No schema bump. Only
  `equirect` maps get the Globe view; the server mirrors the field in the light view so the
  Atlas page knows.
- **New Map** (`NewMapDialog.tsx`): atlas mode gets a "Shape" row: *Flat* / *World (globe)*.
  Globe offers 4096×2048, 8192×4096 (default), 16384×8192 (experimental, same rules as 16K
  export), unit km/mi with the circumference shown ("Equator ≈ 40,000 km") so the scale bar
  means something. Checkbox "Start with everything unexplored". Battlemap mode doesn't show it.
- **Make globe-ready** (Map menu, `docOps.makeGlobeReady`): pads an existing atlas map to 2:1
  with the canvas resize command (saves + snapshots first, like any resize). Options: where the
  old map sits (horizontal and vertical position), fill the padding with *ocean* (always) and
  optionally *mark it unexplored* (default on). Sets `projection: 'equirect'`. One undo group.
  A map that's already 2:1 just flips the field.
- Detail maps of a globe map are **flat** (a crop of an equirectangular map near the poles is
  stretched; it says so in the dialog when the crop is above ±60°).

### 4.4 Landmass on the sphere (GLB4, Session 1)

- When `projection === 'equirect'`, `landmass.ts` samples noise at the pixel's point on the unit
  sphere: (cos φ cos λ, cos φ sin λ, sin φ) from its whole-map position. That wraps exactly at
  the left-right edge and doesn't pinch at the poles.
- Needs a **3D integer-hash value / gradient noise** (`procgen/noise3.ts`) under the same rules:
  integer hashing, fixed polynomials for sin/cos (`props/math.ts` has them), no `Math.random`,
  `pow`, `sin`. Per-pixel from the whole-map position, so worker / tile splits stay
  byte-identical.
- The pattern shapes (continent, archipelago...) are re-expressed as distance on the sphere
  (great-circle distance to the pattern's centres), so a "continent" is a continent on the
  globe.
- **New goldens** for every pattern with `equirect`. Flat maps go through the old code path
  untouched; their goldens must not change (the test says so).
- Lakes and rivers keep working in image px; a river crossing the seam is not handled (rare;
  note it in CLAUDE.md).

### 4.5 Globe view (GLB5, Session 1)

- **Where:** `render/GlobeView.ts` (editor), with the shader and maths in shared modules
  (`engine/shaders/globe.ts`, `editor/core/globe/globeMath.ts`, pure and tested) so the Atlas
  viewer can reuse them without the editor bundle (§4.9).
- **Shader:** a full-screen quad. Per pixel: ray-sphere hit → (λ, φ) → equirect UV → sample.
  Manual LOD from the UV derivatives with the **two-UV trick** at the seam (sample with u and
  fract(u + 0.5), pick the one with the smaller derivative), or the seam shows a one-pixel
  line. Optional soft day/night terminator and an atmosphere rim; a dark starfield background.
  Graticule (every 15°, equator brighter) as an option.
- **Live texture:** the globe samples a GPU **render texture** of the whole map (8192×4096 or
  4096×2048, §2), not `renderRegion` (that reads back to the CPU). EditorScene renders into it
  in **dirty rects** after edits (the scene already tracks dirty regions for tiles), at most one
  rect batch per frame, ≤ 4 ms. The Unexplored layer is drawn into it in GM mode or player mode
  to match the "Preview as players" toggle.
- **Camera:** `GlobeCamera` (quaternion, north stays up by default): drag rotates (with
  inertia), wheel zooms (from whole globe to ~1/12 of the circumference across the screen),
  double-click centres the point, Home resets, a small compass shows north. "Open flat view
  here" switches to Flat with the camera on the globe's centre point; switching to Globe
  centres on the flat view's centre.
- **Switching:** Flat | Globe in the top bar and Alt+G. The flat scene is kept (not torn down)
  so switching is instant; the flat render pauses while the globe shows.
- **Memory:** the render texture counts in `gpuBytes()`; the Governor's steps drop it to 4096
  then 2048 wide. Context loss rebuilds it from the editor like everything else.

### 4.6 Editing on the globe (GLB6: pins / labels in Session 1, the rest in Session 2)

- **Input projector:** `CanvasInput` gets its point mapping from an `InputProjector`: flat =
  `camera.screenToWorld` (unchanged); globe = `globeMath.screenToImage` (ray-sphere hit → image
  px, `null` off the sphere). Tools receive image px exactly as now, so the funnel (`writeDoc` /
  `writeRaster`, journal, undo) is untouched.
- **Which tools:** each tool declares `globe: true` when it works there. Session 1: pin (N),
  label (X), select (V) for those two. Session 2: land brush / eraser (B/E), raise / lower coast
  (R), texture and colour brushes, eyedropper, freshwater brush (W), unexplored (F), stamp (S),
  scatter brush (T). Everything else is greyed on the rail with "Flat view only" and switches to
  Flat if picked by key.
- **Brush dabs by latitude:** at latitude φ, one degree of longitude is cos φ times as wide on
  the sphere, so a round dab on the globe is an ellipse in the image: rx = r / cos φ, ry = r
  (clamped at the poles, |φ| > 85°). A new `stampEllipseDab` branch beside `stampTipDab`; the
  round dab and its goldens stay untouched. The brush cursor on the globe is drawn as the
  projected circle.
- **The seam:** a dab or stroke segment that crosses x = 0 / x = W is split and written to both
  sides, in the same `RasterCommand`. Stroke spacing is measured on the sphere, not in image px.
- **Stamps:** placed at the projected point with their normal scale (§2). Scatter brush dabs
  use the same ellipse rule for their area.
- **Rotate while a tool is active:** Space-drag or middle-drag rotates the globe, like panning
  in Flat.

### 4.7 Seam audit (GLB7, Session 2)

Things drawn in image px that don't know the map wraps. Each gets a fix on `equirect` maps only,
and the automated seam test (§5) checks the first and last pixel columns of a whole-map render
match within a small tolerance.

| Source of a seam | Fix |
|---|---|
| Distance field (coast glow, ripple, hatch, ring) | `GpuDistanceField` and the CPU EDT sample neighbours with x wrapped when `equirect` |
| Coast edge noise, unexplored edge noise | Noise sampled with x wrapped (period = W) |
| Water / ground / splat textures | Repeat snapped so W is a whole number of periods |
| Vignette, paper grain, grade filter | Off in the globe texture (they're canvas-space by design) |
| Frame, compass, scale bar, rhumb lines | Left out of the globe texture (they're flat-map furniture) |
| Stamps, labels, paths crossing the edge | Drawn a second time shifted by ±W into the globe texture's dirty rects near the edge |
| Scatter near the edge | Candidate cells wrap in x on equirect maps |

### 4.8 Automation (Sessions 1-2)

One registry entry each (`editor/core/automation/`): `unexplored.reveal` / `hide` (rect,
polygon `{x, y}[]`, territory id, or `all`), `unexplored.setStyle`, `unexplored.preview`,
`canvas.makeGlobeReady` {position, markUnexplored}, `globe.show` / `hide`, `globe.lookAt`
{lon, lat, zoom}, `globe.pointer` {screen x, y} → image px (for tests), `globe.screenshot`,
`landmass.generate` gains nothing new (projection comes from the document).

### 4.9 Atlas page globe (GLB8, Session 2)

- The light viewer (`AtlasViewer` / `AtlasScene`) gets a **Flat | Globe** toggle on maps whose
  view says `projection: 'equirect'`. It reuses `engine/shaders/globe.ts` and `globeMath.ts` only
  - **never** the editor bundle (check the chunk size stays ~49 kB + the shader).
- The globe texture comes from the published render's pyramid at the level that fits the
  texture size (player render for players). Pins are drawn in screen space at their projected
  point and hidden on the far side; detail-map outlines are drawn projected and clickable.
- The blackout already sits in the player render; the 1:16 mask covers outlines and names (§4.2).
- `?view=globe` in the URL opens it on the globe (bookmarkable), via `atlasPath`.

## 5 · Tests

| Session | Test |
|---|---|
| 1 | Player filter cases (vitest + pytest, shared): pin under / outside the mask, territory fully / partly covered, detail link covered, no Unexplored layer = unchanged output |
| 1 | `unexplored.test.ts`: reveal / hide / reveal territory / hide everything are one undo step each; journal replay exact |
| 1 | `noise3` + landmass `equirect` goldens; flat goldens unchanged; left and right columns of a generated globe landmass are identical |
| 1 | `globeMath.test.ts`: screen ↔ (λ, φ) ↔ image px round trips, off-sphere = null, seam and pole cases |
| 1 | `makeGlobeReady` maths: 3000×2000 → 4000×2000 at each position, padding marked unexplored |
| 1 | e2e flow `editor-unexplored.spec.ts`: paint blackout, publish, the player view has no pin under it and the render is covered |
| 1 | e2e flow `editor-globe.spec.ts`: new globe map, landmass, switch to Globe, rotate, place a pin through `globe.pointer`, reload, pin is there |
| 1 | perf `globe.perf.spec.ts`: rotate at display rate (RTX) and p95 ≤ 16.7 ms (iGPU) at 8192×4096 with 500 pins; the switch Flat → Globe ≤ 300 ms |
| 2 | `stampEllipseDab` goldens; round dab goldens unchanged; a dab across the seam writes both edges in one command |
| 2 | Seam test: whole-map render of a globe map with coast effects, textures, a stamp and a label on the edge; first vs last column within tolerance |
| 2 | e2e flow: paint land on the globe across the seam, undo, redo; place a stamp on the globe |
| 2 | Atlas page: `atlas-globe.spec.ts` (toggle, player preview hides pins under the blackout); the viewer chunk stays editor-free |
| 2 | perf: globe stroke frame p95 on both GPUs; texture dirty-rect update ≤ 4 ms |

## 6 · Risks

- **The live globe texture is the expensive part.** If dirty-rect rendering into one big render
  texture is too slow on the iGPU, fall back to updating it only at stroke end (the brush shows
  its own preview on the sphere meanwhile). Decide from the perf spec, not by guessing.
- **WebGPU texture limits.** 16384×8192 RGBA is 512 MB and beyond some adapters' max texture
  size; the experimental size shows the globe from a 8192 texture.
- **Seams are fiddly.** Every image-px effect is a possible seam (§4.7). The automated seam test
  is what keeps them from coming back.
- **Players and secrets.** Everything player-facing goes through the server filter; the viewer's
  mask is only a convenience for drawing. Never trust the client to hide anything.
- **Old maps.** Non-2:1 maps don't get a globe until padded; the pad is undoable and snapshotted.

## 7 · Reference

- Checklist: `GLB` (GLB0 this plan, GLB1 unexplored layer, GLB2 player rules, GLB3 globe maps,
  GLB4 sphere landmass, GLB5 globe view, GLB6 globe editing, GLB7 seam audit, GLB8 Atlas page
  globe, GLB9 docs).
- Mock-ups: `mockups/10-globe-and-blackout.html`, rendered to `screenshots/globe/` by
  `mockups/render.mjs` (uses `e2e/`'s Playwright).
- Related: Plan/09 (art, runs first), checklist PV (the full player view, which will show the
  same blackout and globe).
