# 07 · Roadmap

[← Plan index](README.md)

Both modes share one engine, so the plan builds the **engine first** and then runs a
**battlemap track** and an **atlas track** that reuse it. Every phase ends with something
you can use, and it passes the repo gates: `npm test`, `npx tsc -b`, `npx oxlint src`,
`npm run build`, and `cd e2e; npm run smoke` plus that phase's flow test.

```
            Phase 0        Phase 1          Phase 2–6 (shared tools)                 Phase 7 / 8 (modes)        Phase 9
         ┌──────────┐  ┌────────────┐  ┌──────────────────────────────────────┐  ┌─────────────────────┐  ┌──────────┐
 shared  │ Spike +  │─►│ Editor     │─►│ 2 Terrain & coast  3 Paint & water   │─►│                     │─►│ Polish,  │
 engine  │ assets   │  │ core shell │  │ 4 Stamps & scatter 5 Paths & regions │  │                     │  │ perf,    │
         └──────────┘  └────────────┘  │ 6 Labels & overlays                  │  │                     │  │ snapshots│
                                       └──────────────┬───────────────────────┘  │                     │  └──────────┘
                                                      │                          │ 7 Battlemap mode    │
 battlemap track ─────────── usable after 1+3+4+6 ────┼─────────────────────────►│ (walls, lights,     │
                                                      │                          │  send-to-map)       │
 atlas track ─────────────── usable after 1+2+4+5+6 ──┴─────────────────────────►│ 8 Atlas mode        │
                                                                                 │ (page, pins, nest)  │
                                                                                 └─────────────────────┘
```

Size key: **S** ≈ one focused session · **M** ≈ 2–3 · **L** ≈ 4–6 · **XL** ≈ 7+.
These are relative sizes, not dates.

---

## Phase 0 · Spike and asset pipeline  `M`

**Goal:** prove the risky parts before building the UI.

| Deliverable | Detail |
|---|---|
| Pixi spike page (`/editor-spike`, dev only) | An 8192² canvas, sparse 512² mask tiles, a land brush with a coast shader, 50k sprites, pan/zoom 3–800% |
| Wonderdraft extractor | `importer/wonderdraft/extract.py`: pck index → `.stex` / `.wonderdraft_image` decode → PNG tree + `manifest.json` |
| Seed script | `scripts/seed_editor_assets.py` → `assets` + `editor_assets` (idempotent) |
| Dependency pins | `pixi.js`, `rbush`, `simplex-noise`, `clipper2-js`, `comlink`, `fflate` at exact versions |

**Exit criteria (go / no-go):** the budgets in [04 §4.3](04-engine-and-architecture.md#43-performance-budgets-acceptance-tests-in-07)
are met for brush, pan and 50k sprites on your machine, and all ~2,400 Wonderdraft assets
are extracted and viewable. If the brush budget fails, adjust tile size or LOD first;
switching engines is the last resort.

## Phase 1 · Editor core shell  `L`

| Deliverable | Detail |
|---|---|
| Route + page | `EditorPage` (lazy), `editorPath()` in `routes/paths.ts`, entry points from the Atlas and Maps pages |
| Core | `Document` + `schemaVersion` + `migrate`, `Command`/`History` (undo, redo, merge), Tool registry, Camera |
| Chrome | TopBar, ToolRail, ToolOptions, LayerPanel (groups + user layers: visible, lock, opacity, rename, reorder), StatusBar, panel collapse |
| Persistence | `map_projects` + tiles + API; autosave; 409 conflict dialog; unload guard |
| Export v1 | PNG/WebP at 1×, chunked (proves the tiler) |
| New-map dialog | Both modes, sizes, units, grid spec |

**Tests:** `migrate.test.ts`, `History.test.ts`, `TileGrid.test.ts`, `Camera.test.ts` (zoom-to-cursor
math); e2e flow `editor-create-save-reload.spec.ts` using the `scratch` fixture.

## Phase 2 · Terrain and coastline  `L`  *(atlas look)*

Land brush and eraser · raise/lower coast · lasso (fill, erase, cut, copy, paste, mirror) ·
**landmass wizard** (worker) · distance field (JFA) · **coast shader** (hatch, ripple, ring,
glow, outline) · water style · **themes v1** (8 WD themes + battle day/night/dungeon) ·
vignette and colour grading.

**Tests:** `landmass.test.ts` (seeded output is stable), `sdf.test.ts` (CPU reference against
the expected distance), lasso polygon ops. Flow: generate → paint → undo → reload, and the
pixels match (`page.screenshot` diff tolerance).

## Phase 3 · Painting and freshwater  `L`  *(battlemap floors and atlas tint)*

Multi-material **texture brush** (splat shader, up to 16 materials per layer, noise-broken
edges, random tiling) · **colour brush** (soft, hard, cloud; velocity) · fill · eyedropper ·
blend modes · freshwater brush and eraser · **lake tool** · **river tool** (meander, taper,
source fade-in).

**Tests:** `strokeSampler.test.ts`, `meander.test.ts`, `lake.test.ts`; perf flow: a 5 s
scripted stroke at 8K must average ≥ 55 fps.

## Phase 4 · Stamps and scatter  `XL`

**Asset browser** (packs, sets, search, tags, favorites, recent, usefulness ranking) · stamp
tool (ghost, shuffle, random ranges) · **scatter brushes** (rate, density, spray, Y-sort) ·
area/density fill · object eraser · **select/transform** (marquee, lasso, handles,
align/distribute, z-order, group) · recolour (3 custom colours, HSV, tint, paintable
ground-tint) · drop shadows · custom upload · **Wonderdraft custom-pack import**.

**Tests:** `scatter.test.ts` (Poisson-disk spacing, density), `ObjectIndex.test.ts`,
transform math; flow: place 1,000 trees, select 100, rotate, undo.

## Phase 5 · Paths, shapes and regions  `L`

Spline path tool (10 styles, roughness, over/under objects) · **textured paths** (roads,
streams, cliffs, walls) · point editing (insert, delete, split, join, reverse) · **shape
tool** (material fill + border) · **territory tool** (smoothing, border styles, area in
units², coast snapping).

**Tests:** `spline.test.ts`, `polygon.test.ts` (area, smoothing, clip to coast), snapping.

## Phase 6 · Labels and cartography overlays  `L`

Label tool (MSDF fonts, outline, glow, shadow, curvature, text on a path, presets) · **name
generator** (random tables) · boxes/cartouches (9-patch) · frames (18 WD styles) · compass
roses + windrose rhumb lines · scale bar · **grid** (square, flat hex, pointed hex) ·
measure (distance and area) · trace image.

**Tests:** `textOnPath.test.ts`, `grid.test.ts` (hex math), `scaleBar.test.ts`.

## Phase 7 · Battlemap mode  `L`

Grid in squares · **wall tool** (polyline, snap to grid/corners) and **door tool** · auto-walls
from shapes and paths marked "blocks sight" · **light sources** + **filter layers** (night,
fog, vignette, grade) with **layer masks** · multi-floor projects · **Send to campaign map**
(create or update `maps` / `map_floors`, grid math, walls/doors copied, lights →
`map_floors.lighting`) · **Save to library** with `map_tag` tags · VTT export (`.dd2vtt`).

**Tests:** `sendToMap.test.ts`: the **grid-alignment proof** (square corners land on
stage multiples of `gridSize`), walls round-trip unchanged, and a re-send keeps tokens and
fog. Flow: build a 10×10 room → send → open the map page → fog of war blocks sight at the
drawn wall.

## Phase 8 · Atlas mode  `L`

**Atlas page** (list + hero map + light viewer) · **pins** linked to articles, NPCs,
factions, quests, maps and notes (hover preview, click to open) · pin groups as toggleable
layers · territories linked to factions · **detail maps** (crop → child project at higher
resolution, breadcrumb) · GM-only layers and pins · player view.

**Tests:** pin link validation, "missing link" handling, detail-map rect math (parent ↔
child coordinates). Flow: create a world atlas → pin an NPC → click it → the NPC opens;
create a detail map → breadcrumb back. Add the new routes to `ROUTES` in `smoke.spec.ts`.

## Phase 9 · Polish and performance  `L`

Minimap · snapshots UI · change map size / crop · templates and duplicate · theme manager
(partial apply, import/export) · export options (layers, region, up to 16K experimental,
print tiles) · save as stamp · custom brushes · hotkey remapping · command palette ·
preferences (VRAM budget, low-memory mode) · Wonderdraft `.wonderdraft_map` import (best
effort) · first-run tour.

**Exit:** every budget in [04 §4.3](04-engine-and-architecture.md#43-performance-budgets-acceptance-tests-in-07)
is met on the **production build** (`npm run build` + `npm run preview`, per `CLAUDE.md`),
and the U1–U12 standards in [06](06-editor-ux.md#3-interaction-standards-definition-of-done-for-every-tool)
are verified.

---

## Quickest route to something useful

| If you want first… | Do phases | You get |
|---|---|---|
| **Battlemaps for next session** | 0 → 1 → 3 → 4 → 6 (grid only) → 7 | Paint floors, stamp props, walls/doors, send to the campaign map with fog working |
| **A world map on the Atlas page** | 0 → 1 → 2 → 4 → 5 → 6 → 8 | Generate a continent, coastlines, forests, mountains, borders, labels, pins to NPCs |
| Everything | 0 → 9 in order | Full parity with both apps, plus the WorldWatcher-only features |

Each phase also updates `checklist.txt` (item `ED*`) and the relevant `CLAUDE.md` section.
The Map Editor gets its own section, as the fog and Play features have.
