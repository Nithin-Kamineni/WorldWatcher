# 04 · Engine and architecture

[← Plan index](README.md)

## 1. Engine choice

### What the editor demands

| Requirement | Why |
|---|---|
| 8192 px maps, zoom up to 800% with crisp detail | Your requirement |
| Soft texture blending of many materials | Inkarnate-style terrain and floors |
| Coastline effects generated from a mask (hatching, glow, rings, outline) | The Wonderdraft look |
| Tens of thousands of stamps (forests, mountain ranges, cities) at 60 fps | Scatter brushes |
| Custom per-sprite shaders (3-colour recolour masks, tint by ground colour) | Wonderdraft's paintable and custom-colour assets |
| Crisp text at any zoom, text on curves | Labels |
| Lives *inside* WorldWatcher: MUI panels, Zustand stores, routes, auth, `tsc -b`, vitest, Playwright | It's one app, not a separate program |

### Candidates

| Engine | GPU path | Big textures and render-to-texture | Custom shaders | Sprite throughput | Fits React/MUI and our gates | Bundle | Verdict |
|---|---|---|---|---|---|---|---|
| **Konva** (today) | Canvas 2D | No RTT, CPU compositing | None | ~5–10k nodes before it bogs down | ✅ already used | small | ❌ Can't do splat blending, coast FX or 8K painting. Stays for the *play* map. |
| **PixiJS v8** | **WebGL2** (WebGPU optional) | ✅ RenderTexture, tiling, mipmaps | ✅ GLSL filters and mesh shaders | ✅ 100k+ batched sprites | ✅ plain TS, imperative, tree-shakable | ~450 kB min (~140 kB gz) | ✅ **Chosen** |
| **Godot 4 web export** (Wonderdraft's engine family, which uses Godot **3.0**) | WebGL2 | ✅ | ✅ | ✅ | ❌ A separate UI toolkit, no MUI, no shared stores. JS bridge only. The canvas is opaque to Playwright. GDScript is outside `tsc`/vitest. Multithreaded builds need COOP/COEP headers. | **25–40 MB wasm** | ❌ A great engine for a separate desktop app, a bad fit for a page in this app |
| **Three.js** (orthographic) | WebGL2 | ✅ | ✅ | ✅ (instancing) | ✅ | ~600 kB | ⚠️ Possible, but built for 3D. We'd have to write the 2D batching, text and hit-testing that Pixi already has. |
| **Babylon.js** | WebGL2 / WebGPU | ✅ | ✅ | ✅ | ✅ | ~2 MB+ | ⚠️ Heavy and 3D-first |
| **Skia CanvasKit** | WebGL (Skia) | partial | SkSL | medium | ✅ | ~7 MB wasm | ⚠️ Beautiful vector and text, weaker at mass sprites and custom blending |
| **Raw WebGL2** (twgl/regl) | WebGL2 | ✅ | ✅ | ✅ | ✅ | tiny | ⚠️ Total control, but months of work rebuilding a scene graph, text and batching |

### Why PixiJS v8

1. **It's a 2D engine that is GPU-first.** Batched sprites, RenderTextures, mesh and
   shader APIs, MSDF bitmap text and filters are all built in. That covers about 80% of the
   renderer, which leaves us the map-specific shaders (splat, coastline, recolour, lights).
2. **It's imperative and outside React.** The map page lesson in `CLAUDE.md` is that *React
   reconciliation, not the canvas, was the bottleneck*. Pixi lets the editor core own a
   scene graph that React never re-renders. React draws only the panels.
3. **It runs in the browser with nothing special.** No COOP/COEP headers, no wasm download,
   and it works with Vite code-splitting (the editor gets its own lazy chunk, like Konva in
   MapPage today).
4. **It's testable with our gates.** TypeScript is checked by `tsc -b`. The pure logic
   (document, commands, splines, masks, procgen) runs under vitest in node. The editor page
   is covered by the e2e smoke and flow tests.
5. **It has room to grow.** v8's WebGPU renderer can be switched on later with no API
   change.

> We learn from Godot: Wonderdraft's design (a mask-driven landmass shader, a freshwater
> shader, colorize/custom-colour sprite shaders, SDF fonts) maps directly onto Pixi's mesh,
> filter and BitmapText features.

---

## 2. Architecture

### 2.1 Layers of the software

```
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│  React UI (MUI v9)                         components/editor/**                          │
│  TopBar · ToolRail · LayerPanel · ToolOptions · AssetBrowser · HistoryPanel · Minimap   │
│  StatusBar · Dialogs (new map, export, themes, snapshots)                                │
│        ▲ useEditorSelector(sel)  (useSyncExternalStore, throttled to rAF)               │
│        │                                   │ editor.dispatch(cmd) / editor.setTool(id)   │
├────────┼───────────────────────────────────┼─────────────────────────────────────────────┤
│  Editor Core (plain TypeScript, no React, no Pixi)        editor/core/**                │
│  ┌────────────┐ ┌─────────────┐ ┌──────────────┐ ┌─────────────┐ ┌────────────────────┐  │
│  │ Document   │ │ Command bus │ │ Tool manager │ │ Selection   │ │ Asset catalog      │  │
│  │ (versioned │ │ + History   │ │ (active tool │ │ + spatial   │ │ (packs, sets,      │  │
│  │  schema)   │ │ undo/redo   │ │  + options)  │ │ index rbush)│ │  search, atlases)  │  │
│  └─────┬──────┘ └──────┬──────┘ └──────┬───────┘ └──────┬──────┘ └─────────┬──────────┘  │
│        └───────────────┴─────── change events (dirty rects, layer ids) ─────┘            │
├──────────────────────────────────────────┼───────────────────────────────────────────────┤
│  Renderer (PixiJS v8 / WebGL2)           ▼                     editor/render/**          │
│  Camera · TileCache · LayerRenderers (terrain, paint, freshwater, objects, paths,        │
│  regions, labels, effects, overlay) · Shaders (splat, coast, recolour, light, grade)     │
├──────────────────────────────────────────────────────────────────────────────────────────┤
│  Workers (Comlink-style RPC)                                    editor/workers/**        │
│  procgen (noise landmass, lakes, meander) · distance field / coast SDF · polygon ops     │
│  (clip, smooth, offset) · export tiler + encoder · tile compression for save and undo    │
├──────────────────────────────────────────────────────────────────────────────────────────┤
│  IO                                                               editor/io/**           │
│  load/save project · autosave · snapshots · export → /assets · send-to-map · VTT export  │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

**Rule:** the core never imports React or Pixi. The renderer reads the core, and the UI
reads the core. That's what makes the core unit-testable and keeps React out of the hot
path.

### 2.2 Proposed folder layout

```
Client/src/editor/
  core/
    document/   types.ts  schema.ts  migrate.ts (+ .test.ts)   ids.ts
    commands/   Command.ts  History.ts (+ .test.ts)  layerCommands.ts  objectCommands.ts  rasterCommands.ts
    raster/     TileGrid.ts  MaskTile.ts  dab.ts  strokeSampler.ts (+ tests)
    vector/     spline.ts  polygon.ts  smoothing.ts  textOnPath.ts (+ tests)
    procgen/    noise.ts  landmass.ts  meander.ts  lake.ts  scatter.ts (+ tests)
    spatial/    ObjectIndex.ts (rbush)
    tools/      Tool.ts  registry.ts  land/ water/ paint/ stamp/ path/ region/ label/ overlay/ battle/
    assets/     catalog.ts  search.ts (reuses utils/tableSearch ranking ideas)
    Editor.ts   (façade: dispatch, setTool, subscribe, getSnapshot)
  render/
    PixiHost.ts  Camera.ts  TileCache.ts
    layers/      TerrainRenderer.ts  PaintRenderer.ts  FreshwaterRenderer.ts  ObjectRenderer.ts
                 PathRenderer.ts  RegionRenderer.ts  LabelRenderer.ts  EffectRenderer.ts  OverlayRenderer.ts
    shaders/     splat.frag  coast.frag  freshwater.frag  recolour.frag  light.frag  grade.frag
  workers/       procgen.worker.ts  sdf.worker.ts  geometry.worker.ts  export.worker.ts
  io/            projectApi.ts  autosave.ts  exporter.ts  sendToMap.ts  vtt.ts
Client/src/components/editor/   (React panels, one file each)
Client/src/pages/EditorPage.tsx (React.lazy route)
Client/src/store/useEditorUiStore.ts (persisted UI prefs: panel widths, last tool options)
```

### 2.3 One brush stroke, end to end

```
 pointerdown/move (getCoalescedEvents → every OS sample, smooth even at 1000 Hz mice)
        │
        ▼
 Tool.onPointerMove(sample{x,y,pressure,time})            core, pure
        │  strokeSampler: spacing, jitter → dabs[]
        ▼
 RasterCommand (open, accumulating)                        core
        │  first touch of a tile → snapshot "before" bytes (undo)
        ▼
 render: draw dabs into GPU mask tile (RenderTexture, blend = max/add/erase)   ≤1 ms
        │  mark tile dirty → TileCache invalidates composite of that tile
        ▼
 next rAF: recomposite only dirty tiles (splat + coast + paint)                ≤4 ms
        │
 pointerup → command closes → History.push(cmd)
          → async readback of touched tiles → document (for save)
          → autosave debounce (5 s idle)
          → UI store notified ONCE (history list, "unsaved")
```

Nothing writes React state during a stroke. That's the same rule the map page follows
(`FOG9`).

### 2.4 Render pipeline (compositing order)

```
 ┌ per visible 1024² tile (cached in TileCache until dirty) ───────────────────────────────┐
 │ 1 Water base: water texture (world-space UV) × water colour paint × water HSV          │
 │ 2 Coast FX on water: distance-to-land field → hatch / ripple rings / glow (theme)      │
 │ 3 Land: land mask (smooth threshold + noise detail) → ground texture                   │
 │ 4 Texture-paint layers: splat weights → material textures, blended (height-blend opt.) │
 │ 5 Colour-paint layers: tint (multiply/overlay per theme)                               │
 │ 6 Land outline: inner distance band → outline colour, blend                            │
 │ 7 Freshwater: lakes + rivers mask/mesh → freshwater colour + outline                   │
 └─────────────────────────────────────────────────────────────────────────────────────────┘
 then drawn live every frame over the cached tiles (vector, always crisp):
 8  Paths (triangulated spline meshes, textured or styled)
 9  Regions (smoothed polygons, fill + styled border)
 10 Objects (sprite batches per layer, Y-sorted, recolour shader, shadows)
 11 Effects (night / fog / vignette / grade filters, light sources, each with optional mask)
 12 Labels (MSDF text, curved), boxes, cartouches
 13 Overlay (grid, frame, scale bar, compass, rhumb lines, trace image)
 14 Editor-only: selection handles, brush cursor, ghost stamp, wall/door gizmos, pins
```

---

## 3. Shaders we write

| Shader | Inputs | Produces | Wonderdraft or Inkarnate equivalent |
|---|---|---|---|
| `coast.frag` | land distance field, theme params | hatch lines, ripple rings, glow, outline | WD `landmass.shader` + coastline styles |
| `splat.frag` | up to 4 RGBA weight maps (16 materials), material array texture | blended ground with noise-broken edges | IN texture brush |
| `freshwater.frag` | freshwater mask + river mesh | water fill, outline, shore glow | WD `freshwater.shader` |
| `recolour.frag` | sprite + colour mask texture, 3 custom colours, ground tint sample | recoloured symbol | WD `custom_colors*.shader`, "paintable" trees |
| `light.frag` | light list, darkness level, mask | additive light pools over a night multiply | IN lights + night filter |
| `grade.frag` | gradient LUT, vignette params, paper texture | final colour grade | WD color grading + vignette |
| MSDF text | Pixi BitmapText (MSDF) | crisp text at 800% | WD `font_sdf.shader` |

---

## 4. 8K maps and deep zoom

The goal: an 8192 × 8192 map that stays sharp at 800% zoom and smooth on an ordinary
desktop GPU.

### 4.1 The rule: store each thing at the resolution it needs

| Content | Stored as | Resolution | Memory at 8192² (worst case, fully painted) | Why it stays crisp when zoomed in |
|---|---|---|---|---|
| Ground/water/floor **textures** | material images, tiled in **world space** | each image 1024² with mipmaps | ~4 MB per material | They repeat instead of being stretched, so pixels never get bigger |
| **Land / freshwater masks** | R8 tiles 512², sparse | 1:2 (4096²) | 16 MB each | Smooth threshold plus shader noise gives a sharp, detailed coast at any zoom (an SDF-style edge) |
| **Distance field** (coast FX) | R16F, recomputed on edit (worker, jump flooding) | 1:4 | 8 MB | Rings and hatch lines are drawn from the distance values, not stored as pixels |
| **Texture-paint weights** | RGBA8 tiles, sparse, 4 materials per channel set | 1:2 | 64 MB per 4 materials | Material borders are noise-modulated, so they look hand-made at any zoom |
| **Colour paint** | RGBA8 tiles, sparse | 1:4 | 16 MB | Soft tint never needs pixel detail |
| **Stamps** | references (asset id, transform, colours) | — | ~100 B each | Drawn from source art at its native size (WD sprites are 256–1024 px) with mipmaps |
| **Paths, regions, walls** | vector points | — | tiny | Re-triangulated meshes |
| **Labels** | text + style | — | tiny | MSDF text is resolution-independent |

"Sparse" means a 512² tile only exists once something is painted in it. A typical atlas
uses 20–40% of its tiles, so real memory is a fraction of the worst case above.

### 4.2 Tile cache (GPU budget)

```
            zoom ≥ 100%                    zoom 25–100%                 zoom < 25%
      ┌──────────────────────┐      ┌──────────────────────┐     ┌──────────────────────┐
      │ LOD0: 1024² tiles at │      │ LOD1: tiles composed │     │ LOD2: whole map      │
      │ full res, only those │      │ at ½ res             │     │ composed at ¼ res    │
      │ in view (+1 margin)  │      │                      │     │ (one 2048² texture)  │
      └──────────────────────┘      └──────────────────────┘     └──────────────────────┘
 LRU budget: 384 MB VRAM default (adjustable in Preferences; 192 MB "low-memory" mode)
 A dirty tile is recomposed on the next frame; others are reused, so panning is free.
```

At 800% only about 4–6 LOD0 tiles are visible, so deep zoom is the *cheapest* case.
The hardest case is "zoomed out with everything dirty", for example after the landmass
wizard. That uses the LOD2 path, about 15 ms once.

### 4.3 Performance budgets (acceptance tests in [07](07-roadmap.md))

| Scenario | Budget |
|---|---|
| Brush stroke at 8K, 256 px brush, 2 texture layers | ≤ 16 ms/frame (60 fps), dab visible on the next frame |
| Pan or zoom with 50,000 stamps | ≥ 55 fps (culling via rbush plus Pixi batching) |
| Scatter brush placing 200 trees/second | no dropped frames |
| Landmass wizard at 8K | ≤ 1.5 s (worker), UI stays responsive |
| Open an 8K project (fully painted) | ≤ 4 s to the first interactive frame |
| Export an 8K PNG | ≤ 20 s, with progress bar and cancel |
| Peak tab memory, 8K fully painted | ≤ 2.5 GB |

### 4.4 Export at 8K (and up to 16K)

```
 exporter.ts ──► split the target into 2048² chunks ──► for each chunk:
                    render all layers into a RenderTexture at export scale
                    readPixels → transfer to export.worker
 export.worker ──► stitch into OffscreenCanvas (≤ 16384², Chrome limit ~268 Mpx)
                ──► encode PNG or WebP (lossless or q92) ──► Blob ──► upload to /assets
```

Chunking keeps GPU memory flat no matter the export size. 16K works the same way but
needs about 1 GB of RAM, so it's marked experimental.

---

## 5. Libraries

| Need | Library | Notes |
|---|---|---|
| Rendering | `pixi.js` v8 | The only big new dependency |
| Spatial index | `rbush` | Hit-testing and culling for stamps and labels |
| Noise | `simplex-noise` | Landmass, coast detail, meander |
| Polygon ops | `clipper2-js` (or `polygon-clipping`) | Lasso cut/merge, region clipping to coast, offsets |
| Triangulation | `earcut` (comes with Pixi) | Regions and shape fills |
| Worker RPC | `comlink` | Typed worker calls |
| Compression | `fflate` | Tile blobs for save and undo memory |

Each library is pinned to an exact version when it's added (see [07 Phase 0](07-roadmap.md#phase-0--spike-and-asset-pipeline--m)).
