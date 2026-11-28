# 03 · Combined feature spec

[← Plan index](README.md)

This is the list we build. Each row says where the idea came from, which mode turns it on
by default, its priority, and the roadmap phase ([07](07-roadmap.md)).

**Legend**
- Source: **WD** = Wonderdraft · **IN** = Inkarnate · **WW** = new, WorldWatcher-only
- Mode: **A** = Atlas · **B** = Battlemap · **A B** = both. Every tool is still available in
  both modes. The mode column only says where it's shown by default.
- Priority: **P0** = needed for a usable first release · **P1** = full feature parity ·
  **P2** = nice to have, later

---

## 1. Project and document

| Feature | Source | Mode | Pri | Phase |
|---|---|---|---|---|
| New map: **8K default**, preset sizes (2K/4K/8K, A-series print, VTT 1 in = 70/100/140 px), custom W×H, orientation, mode, theme, asset packs | WD IN | A B | P0 | 1 |
| Battlemap new map **by grid**: "30 × 20 squares at 140 px/square" → 4200 × 2800 | WW | B | P0 | 1 |
| Autosave (debounced) + manual save, "unsaved" indicator | WW | A B | P0 | 1 |
| Undo / redo with a **history panel** (named steps, click to rewind) | WD+ | A B | P0 | 1 |
| **Snapshots**: named restore points, list, restore, delete | IN | A B | P1 | 9 |
| Change map size: canvas resize with anchor, and scale content | WD IN | A B | P1 | 9 |
| **Create detail map**: crop a region into a new linked map at higher resolution | WD | A | P1 | 8 |
| Duplicate map / save as template / start from template | IN | A B | P1 | 9 |
| **Import `.wonderdraft_map`** files: landmass, water, colour paint, symbols, paths, regions, labels, theme; anything not understood goes in an import report (Q6) | WW | A | P1 | 8 |
| Projects **outside a campaign**: world-level atlas and battlemaps, or straight into the map library (Q5) | WW | A B | P0 | 1 |
| Recent maps and thumbnails on the Atlas and Maps pages | WW | A B | P0 | 1 |

## 2. Canvas and navigation

| Feature | Source | Mode | Pri | Phase |
|---|---|---|---|---|
| Pan (Space-drag, middle-drag), zoom to the cursor (wheel), zoom % box, fit, 100% | WD | A B | P0 | 1 |
| Zoom range **3% → 800%** with crisp detail when zoomed in (see [04 §4](04-engine-and-architecture.md#4-8k-maps-and-deep-zoom-8k-is-the-default)) | WW | A B | P0 | 1 |
| **Minimap** with the viewport rectangle; drag to move around | WW | A B | P1 | 9 |
| Rulers and guides, snapping to grid / guides / objects | IN+ | B | P1 | 6 |
| Collapsible side panels (Tab), distraction-free mode | WD | A B | P0 | 1 |
| Cursor shows the brush footprint at its true size | WD IN | A B | P0 | 2 |

## 3. Layers

Wonderdraft has fixed groups; Inkarnate has free, typed layers. **We use both**: a fixed
order of **groups**, and inside each group as many **user layers** as you like, of a type
that fits the group.

```
 Overlay group     : grid · frame · scale bar · compass · trace image (reference)
 Labels group      : label layers (≥1), text boxes / cartouches
 Effects group     : filter layers — night, fog, vignette, colour grade, light sources (+ masks)
 Regions group     : territory layers
 Objects group     : stamp layers (≥1)   ← was WD "symbols ±5", now unlimited, named
 Paths group       : path layers (roads, walls, borders)
 Terrain group     : texture-paint layers · colour-paint layers · land mask · freshwater mask
 Water / background: water texture, base colour
```

| Feature | Source | Mode | Pri | Phase |
|---|---|---|---|---|
| Fixed group order, plus unlimited typed user layers in each group | WD+IN | A B | P0 | 1 |
| Per layer: visible, lock, opacity, rename, reorder (drag), duplicate, delete, merge down | IN | A B | P0 | 1 |
| Per-layer **mask** (paint to hide or reveal; works on filters too) | IN | A B | P1 | 7 |
| Per-layer blend mode (normal, multiply, screen, overlay, soft light) | IN | A B | P1 | 3 |
| **GM-only** layers (hidden from player exports and the player view) | WW | A B | P1 | 8 |
| Object count shown per layer, e.g. "Campsite (387)" | IN | A B | P0 | 4 |

## 4. Terrain: land and water

| Feature | Source | Mode | Pri | Phase |
|---|---|---|---|---|
| **Land brush / eraser** (paint land onto water) | WD IN | A B | P0 | 2 |
| **Landmass wizard**: pattern (uniform, continent, archipelago, pangaea, island), roughness, detail, water level, seed, generate, invert | WD | A | P0 | 2 |
| **Raise / lower coast** brush: push the coastline out or in with noise roughness | WD | A | P1 | 2 |
| **Lasso**: fill, erase, cut, copy, paste, mirror landmass | WD | A | P1 | 2 |
| Coastline FX from the mask: **hatch / ripple / ring / solid** styles, coastal FX distance, outline width, colour and blend, shallow-water glow | WD IN | A B | P0 | 2 |
| **Freshwater**: brush, eraser, **lake tool** (size, roughness, detail) | WD | A B | P0 | 3 |
| **River tool**: click points; width, roughness, **meander distance**, source fade-in, width tapering | WD | A B | P0 | 3 |
| Water style: HSV, stain amount, randomise | WD | A | P1 | 2 |
| Elevation shading (optional hillshade from a painted height mask) | WW | A | P2 | 9 |

## 5. Texture and colour painting

| Feature | Source | Mode | Pri | Phase |
|---|---|---|---|---|
| **Multi-material texture brush**: soft or hard tips, size, opacity, flow, spacing, jitter; materials blend softly (grass → sand → mud) | IN | A B | P0 | 3 |
| Material library (ground, floor, water textures), with tiling that isn't visibly repetitive (random rotation and scale per tile cell) | IN | A B | P0 | 3 |
| **Colour painter** (Wonderdraft ground/water tint): soft / hard / cloud tips, size, opacity, velocity, fill, palette | WD IN | A B | P0 | 3 |
| Tint **filter**: choose what the tint affects (ground, symbols, trees, mountains) | WD | A | P1 | 4 |
| **Paintable symbols** take the ground tint beneath them (like WD's trees) | WD | A | P1 | 4 |
| Bucket fill (within land, water, a region, or a selection) | WD+ | A B | P1 | 3 |
| **Custom brushes** (upload a tip PNG, set spacing and scatter) | IN | A B | P2 | 9 |
| Brush API takes `pressure` (pen support comes later) | WW | A B | P0 | 2 |

## 6. Objects: stamps, symbols and scatter

| Feature | Source | Mode | Pri | Phase |
|---|---|---|---|---|
| **Asset browser**: packs, sets, categories, **search**, tags, **favorites**, recent; sorted by **source priority** (community WD packs → your PNGs → generated), then usefulness (`tableSearch`-style ranking) | WD IN WW | A B | P0 | 4 |
| **Art-source fallback** for battlemap categories: community WD packs, then your PNG packs, then generated materials ([05 §4.3](05-data-model-and-integration.md#43-where-art-comes-from-in-your-priority-order-r2)) | WW | B | P0 | 0A/4 |
| **Stamp tool** with ghost preview; scale, rotation, mirror, **shuffle** (random variant from a set), random rotate/scale/flip ranges | WD IN | A B | P0 | 4 |
| **Scatter brushes** (trees, mountains, rocks, grass): rate, density, spray, spacing, scale jitter, Y-sorting so lower items overlap upper ones | WD | A B | P0 | 4 |
| **Area / density fill**: fill a lasso or region with a set density | IN | A B | P1 | 4 |
| Object eraser (brush-deletes objects of the active layer only) | WD | A B | P0 | 4 |
| **Select / transform**: click, marquee, lasso; move, rotate, scale, flip; align and distribute; bring forward or back; group | WD IN | A B | P0 | 4 |
| Colour: **3 custom-colour masks** (WD recolourable assets), HSV and tint per object, outline width and colour | WD IN | A B | P1 | 4 |
| **Drop shadow** per layer or object (offset, blur, opacity) | IN | B | P1 | 4 |
| **Save as stamp** (group → reusable asset) | IN | A B | P2 | 9 |
| **Custom asset upload** (PNG/WebP, drag and drop), Wonderdraft custom-pack folder import | IN WD | A B | P1 | 4 |

## 7. Paths, shapes and regions

| Feature | Source | Mode | Pri | Phase |
|---|---|---|---|---|
| **Path tool**: Catmull-Rom spline, click or drag; colour, width, roughness (wobble), **styles** (solid, dotted, dashed, dash-dot, arrows, double, hash, outlined), draw over or under objects | WD | A B | P0 | 5 |
| **Textured paths** (road, cobble, stream, cliff edge, wall) with tiled texture along the curve and soft edges | IN | B | P1 | 5 |
| Path edit: drag points, insert or delete points, split, join, reverse | WD+ | A B | P0 | 5 |
| **Shape tool**: polygon / rectangle / ellipse filled with a material, with an optional border texture (floors, buildings, ponds) | IN | B | P1 | 5 |
| **Territory tool**: polygon, colour, border width, inner opacity, **smoothing**, border styles, sort order, **area in units²**, **coast snapping** | WD | A | P0 | 5 |
| Territory linked to a **faction** (colour from the faction, click to open it) | WW | A | P1 | 8 |

## 8. Labels and cartography overlays

| Feature | Source | Mode | Pri | Phase |
|---|---|---|---|---|
| **Label tool**: font, size, colour, outline, glow, shadow, align, letter spacing, **curvature** / text on a path, rotation | WD IN | A B | P0 | 6 |
| Label **presets** (Country, City, Town, Sea, Mountain range, Room…) saved in themes | WD | A B | P0 | 6 |
| **Name generator** button using WorldWatcher **random tables** (settlement, tavern, river…) | WD WW | A B | P1 | 6 |
| Text boxes and **cartouches / banners** (9-patch boxes; banner stamps behind labels) | WD IN | A | P1 | 6 |
| **Frames** (9-patch, 18 WD styles), tint, scale | WD | A | P1 | 6 |
| **Compass roses** and **windrose rhumb lines** (directions, radii, fade, circles) | WD | A | P1 | 6 |
| **Scale bar** (segments, distance, unit, font, colours) tied to the map's units | WD | A B | P1 | 6 |
| **Grid**: none / square / flat hex / pointed hex; size, line width, colour, opacity, offset; above or below objects | WD IN | A B | P0 | 6 |
| **Measure tool**: distance and area in map units | WD | A B | P1 | 6 |
| **Trace image**: reference underlay with scale, opacity, rotation, blend; never exported unless asked | WD | A B | P1 | 6 |

## 9. Atlas mode specifics

| Feature | Source | Mode | Pri | Phase |
|---|---|---|---|---|
| **Atlas page** lists the world's maps (hero map + others), replacing the "Coming soon" page | WW | A | P0 | 8 |
| **Viewer** (read-only): pan/zoom, layer toggles, pins, search places | WW | A | P0 | 8 |
| **Pins**: place a marker linked to an **article, NPC, faction, quest, map or note** (FK; never free text). Hover for a preview, click to open. **Visible to players by default**, with a GM-only switch per pin and per group (Q4). | WW | A | P0 | 8 |
| Pin groups as toggleable layers (Cities, Dungeons, Quests, GM notes) with custom icons | WW | A | P1 | 8 |
| **Nested maps**: a pin or region links to a detail map; breadcrumb world → region → city → dungeon | WD WW | A | P1 | 8 |
| Map units and scale (miles/km per px) feed the scale bar, measure tool and territory area | WD | A | P0 | 6 |
| **Player view** of an atlas map: pins shown, GM-only layers and pins hidden; live over WS | WW | A | P0 | 8 |

## 10. Battlemap mode specifics

| Feature | Source | Mode | Pri | Phase |
|---|---|---|---|---|
| Grid **in squares**: px per square, 5 ft per square, offset; matches the map page's grid | WW | B | P0 | 7 |
| **Wall tool** (polyline) and **door tool** (segment, starts open or closed) in image pixels. Saved as `map_floors.walls` / `doors` on export. | WW | B | P0 | 7 |
| **Auto-walls**: derive walls from shape and path borders marked "blocks sight" | WW | B | P1 | 7 |
| **Light sources** (radius, colour, intensity, flicker in the preview) | IN | B | P1 | 7 |
| **Filters as layers**: night, fog, vignette, colour grade, each with a mask | IN | A B | P1 | 7 |
| **Multi-floor** projects (one project → several floors of one campaign map) | WW | B | P1 | 7 |
| **Send to campaign map** at **8K** by default: creates or updates a `maps` row and floor, image asset + 512² tile pyramid, grid, walls, doors, lights | WW | B | P0 | 7 |
| Save to the **Map library** (campaign-less, tagged with the existing `map_tag` vocabulary) | WW | B | P1 | 7 |
| **VTT export** (`.dd2vtt` / Universal VTT JSON: image, grid, walls, doors, lights) | IN | B | P2 | 7 |

## 11. Theme and global look

| Feature | Source | Mode | Pri | Phase |
|---|---|---|---|---|
| **Themes**: a named bundle (water/ground texture, coastline style and colours, FX distances, vignette, colour grading, palettes, path colour, symbol custom colours, label presets) | WD | A B | P0 | 2 |
| Apply a theme partially (checkbox filter), save as, import or export a theme file | WD | A B | P1 | 9 |
| Built-in themes: Adventure, Paper, Vintage, Worn, Feudal, Black & White, Imagination, Equirectangular (WD textures) + Battle Day / Battle Night / Dungeon | WD WW | A B | P0 | 2 |
| **Colour grading** (gradient map), vignette, paper texture overlay | WD IN | A B | P0 | 2 |

## 12. Export

| Feature | Source | Mode | Pri | Phase |
|---|---|---|---|---|
| Export PNG / JPEG / WebP at **1K–8K** (16K experimental): chunked GPU render, stitched and encoded by the local backend, with progress and cancel | WD IN | A B | P0 | 1 → 9 |
| Export only some layers (e.g. without grid, without GM layers, with or without the trace image) | WD+ | A B | P1 | 9 |
| Export a **region** (crop rectangle) | WW | A B | P2 | 9 |
| Print layout: A4 / A3 / Letter tiles with overlap and crop marks | WW | B | P2 | 9 |

## 13. Performance, hardware and stability (top priority)

| Feature | Source | Mode | Pri | Phase |
|---|---|---|---|---|
| **Hardware consent** on first run, with detected GPU/CPU/RAM and a High / Balanced / Low profile; Settings > Performance | WW | A B | P0 | 0 |
| WebGPU renderer (discrete GPU preferred) with automatic WebGL2 fallback; "Force WebGL2" switch | WW | A B | P0 | 0 |
| **Memory Governor**: budgets and degrade steps instead of crashes; "Performance mode" chip | WW | A B | P0 | 0 → 1 |
| **Crash recovery**: OPFS journal, "Recover unsaved changes" on reopen | WW | A B | P0 | 1 |
| **Undo spill to disk** (OPFS) instead of dropping history | WW | A B | P0 | 1 |
| Context-loss / device-lost rebuild with nothing lost | WW | A B | P0 | 0 |
| Heavy jobs on the local backend (export encode, pyramids, imports) with progress | WW | A B | P0 | 1 |
| **Desktop shell** (Electron): forced discrete GPU, raised memory limits, direct asset-folder access, supervised backend | WW | A B | P0 | 1b |
| **AI automation bridge**: localhost, token-protected API over the editor command bus, document queries, screenshots, DevTools port, optional MCP wrapper (Q8) | WW | A B | P0 | 1b |
| Performance HUD (dev toggle): fps, frame ms, VRAM/heap use, tiles cached | WW | A B | P1 | 0 |

## 14. Play map on the shared engine (Konva retired)

| Feature | Source | Mode | Pri | Phase |
|---|---|---|---|---|
| `MapCanvas` re-implemented on Pixi with **the same props** (MapPage, Play pane, Player view unchanged) | WW | — | P0 | P |
| **8K backgrounds** streamed from 512² tile pyramids (low-res first, sharpen in view) | WW | — | P0 | P |
| Fog of war as one shader pass (explored dim + live LOS clear) | WW | — | P0 | P |
| **Lights** on the play map from `map_floors.lighting` (editor lights carry over) | IN WW | — | P1 | P |
| Konva fallback (`?renderer=konva`) until parity, then `konva` / `react-konva` removed | WW | — | P0 | P |

## 15. Usability ("refined and well usable")

These are part of the definition of done for **every** phase. Details are in [06](06-editor-ux.md).

| Feature | Pri |
|---|---|
| Every tool has a hotkey; `[` `]` change size; Shift+`[` `]` change opacity/strength; `Alt` gives a temporary eyedropper or eraser | P0 |
| Tool options remember their last values per tool | P0 |
| **Brush cursor** shows the true footprint; scatter brushes preview density | P0 |
| No input lag: a stroke draws within 1 frame (16 ms) at 8K | P0 |
| Tooltips show the name, hotkey and a one-line description | P0 |
| Context menu on objects (duplicate, delete, layer, link…) | P0 |
| Keyboard nudge (arrows, Shift = ×10) for selected objects | P0 |
| Searchable **command palette** (reuse the app's `CommandPalette`) | P1 |
| First-run **tour** (reuse the app's tour targets) | P2 |
