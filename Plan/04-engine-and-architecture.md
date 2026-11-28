# 04 · Engine and architecture

[← Plan index](README.md)

> **Priority above all features: the app runs smoothly, with no crashes and no lag.**
> Every choice in this document is judged against that first. The rules that enforce it are
> in [§6 Stability and smoothness charter](#6-stability-and-smoothness-charter).

## 1. Engine choice

### What the editor and the play map demand

| Requirement | Why |
|---|---|
| **8192 px maps by default**, zoom up to 800% with crisp detail | Your requirement (R3) |
| Soft texture blending of many materials | Inkarnate-style terrain and floors |
| Coastline effects generated from a mask (hatching, glow, rings, outline) | The Wonderdraft look |
| Tens of thousands of stamps at 60 fps | Scatter brushes |
| Custom per-sprite shaders (3-colour recolour masks, tint by ground colour) | Wonderdraft's paintable and custom-colour assets |
| Crisp text at any zoom, text on curves | Labels |
| The **play map** shows 8K backgrounds, fog, lights and tokens without lag | R5: Konva is replaced on the play map too |
| Uses the PC's real hardware (GPU, CPU cores, RAM, disk) like a desktop app | R3 |
| Lives inside WorldWatcher: MUI panels, Zustand stores, routes, `tsc -b`, vitest, Playwright | It's one app |

### Candidates

| Engine | GPU path | Big textures and render-to-texture | Custom shaders / compute | Sprite throughput | Fits React/MUI and our gates | Bundle | Verdict |
|---|---|---|---|---|---|---|---|
| **Konva** (today) | Canvas 2D | No RTT, CPU compositing | None | ~5–10k nodes | ✅ | small | ❌ **Retired** from the editor **and** the play map (R5) |
| **PixiJS v8** | **WebGPU** first, WebGL2 fallback | ✅ RenderTexture, tiling, mipmaps | ✅ WGSL/GLSL shaders; WebGPU **compute** through its device | ✅ 100k+ batched sprites | ✅ plain TS, imperative | ~450 kB min | ✅ **Chosen** for the editor and the play map |
| **Godot 4 web export** (Wonderdraft is Godot **3.0**) | WebGL2 | ✅ | ✅ | ✅ | ❌ A separate UI toolkit with no MUI and no shared stores; the canvas is opaque to Playwright; GDScript is outside our gates | **25–40 MB wasm** | ❌ |
| **Three.js** / **Babylon.js** | WebGL2 / WebGPU | ✅ | ✅ | ✅ | ✅ | 0.6–2 MB+ | ⚠️ 3D-first; we'd rebuild the 2D batching, text and hit-testing that Pixi has |
| **Skia CanvasKit** | WebGL | partial | SkSL | medium | ✅ | ~7 MB wasm | ⚠️ Great vectors, weak at mass sprites |
| **Raw WebGPU/WebGL2** | — | ✅ | ✅ | ✅ | ✅ | tiny | ⚠️ Months rebuilding a scene graph |

### Why PixiJS v8

1. **It's a GPU-first 2D engine with WebGPU.** On a PC with a real graphics card it runs on
   WebGPU (Direct3D 12 under the hood on Windows) and falls back to WebGL2 automatically.
   That's the same class of hardware path that desktop apps use.
2. **It's imperative and outside React.** `CLAUDE.md` records that *React reconciliation,
   not the canvas, was the map page's bottleneck*. Pixi lets an engine own the scene graph
   that React never re-renders.
3. **One renderer for the editor and the play map.** The tile cache, camera, shaders, fog
   and lights are written once. The play map gets 8K tiled backgrounds for free ([§5](#5-the-play-map-moves-to-pixi-r5)).
4. **It's testable with our gates.** TS through `tsc -b`, pure logic through vitest, and
   pages through the e2e smoke and flow tests.

---

## 2. Using the PC's hardware (R3)

A browser tab can still use the machine properly. The editor detects the hardware, asks you
once, and then uses all four resources below.

```
┌──────────────────────────── This PC ─────────────────────────────────────────────────────────┐
│                                                                                              │
│  GPU  ── WebGPU (D3D12) / WebGL2, powerPreference: 'high-performance' (the discrete GPU on   │
│          laptops) → all rendering, splat/coast/light shaders, compute shaders for the        │
│          distance field, scatter placement and mask ops                                      │
│                                                                                              │
│  CPU  ── Web Workers sized to navigator.hardwareConcurrency − 1 → procgen, polygon ops,      │
│          tile compression, export encoding                                                   │
│                                                                                              │
│  Local backend (FastAPI on the same PC, Python + NumPy/OpenCV, multiprocessing)              │
│       ── heavy one-off jobs: Wonderdraft extraction, sprite-atlas packing, 8K/16K export     │
│          encoding, wall auto-detect, tile storage on disk                                    │
│                                                                                              │
│  Disk ── OPFS (browser's private file system) for undo spill, crash-recovery journal and    │
│          the asset cache; server disk for projects and tiles                                 │
│                                                                                              │
│  Optional: WorldWatcher Desktop (Electron shell around the same build) — picks the discrete  │
│          GPU, enables WebGPU on every machine, raises memory limits, reads asset folders     │
│          such as %APPDATA%\Wonderdraft\assets directly, native save/export dialogs           │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

### 2.1 First-run hardware consent

Browsers don't show a GPU permission prompt, so **we** ask, once, before using the
hardware heavily:

```
┌ Use this PC's graphics card? ─────────────────────────────────────────────────┐
│ The map editor and the play map run fastest on your graphics card.           │
│                                                                               │
│ Detected:  NVIDIA GeForce RTX ····  (WebGPU)   ·  16 CPU threads  ·  32 GB RAM │
│ Profile:   ● High (8K default, 1.5 GB GPU cache)                              │
│            ○ Balanced (8K, 768 MB cache)   ○ Low (4K default, 384 MB cache)   │
│                                                                               │
│ [ ] Remember on this PC                     [Not now — use basic mode] [Allow]│
└───────────────────────────────────────────────────────────────────────────────┘
```

- The choice is stored per PC (`useEditorUiStore`, localStorage) and can be changed in
  **Settings > Performance**.
- **Basic mode** (declined, or no WebGPU/WebGL2) still works: WebGL2 or a CPU-light path,
  a 4K default, smaller caches.
- The profile is picked from detected facts: WebGPU adapter limits
  (`maxTextureDimension2D`, `maxBufferSize`), `deviceMemory`, CPU threads, and a 2-second
  micro-benchmark on first run. A profile is a recommendation; you can override it.

### 2.2 Desktop shell (optional, recommended for big sessions)

| | Browser | WorldWatcher Desktop (Electron) |
|---|---|---|
| GPU | the discrete GPU if the browser picks it | **forces the high-performance GPU** |
| WebGPU | Chrome/Edge 113+ | always on |
| Memory | browser's per-tab limits | raised JS heap; GPU process not shared with other tabs |
| Files | upload and drag-drop | reads `%APPDATA%\Wonderdraft\assets` and pack folders directly, native save |
| Updates | none needed | wraps the same `npm run build` output; no separate codebase |
| **AI automation** | dev-build console API only | **automation bridge** over the command bus ([§2.3](#23-ai-automation-bridge)) |
| Backend | started separately | started and supervised by the shell |

The shell is built early, right after the play map moves to Pixi (Phase 1b). Nothing
depends on it: every feature works in the browser.

### 2.3 AI automation bridge

You also want an AI to be able to use the application easily (Q8). The editor is already
built around a **command bus**: every UI action is a typed command (`CreateLayer`,
`GenerateLandmass`, `PlaceStamps`, `AddLabel`, `Export`…). The bridge exposes that same bus,
so an AI does exactly what a user can do, with the same undo history, and no
pixel-clicking.

```
 AI agent (Claude Code, MCP client, script)
        │  localhost only · per-session token · off by default (Settings > Automation)
        ▼
 Desktop shell automation server  (HTTP + WebSocket on 127.0.0.1)
   GET  /automation/schema            → every command with its JSON schema + description
   POST /automation/command           → dispatch one command or a batch (one undo step per batch)
   GET  /automation/document          → query: layers, objects, labels, pins, selection, camera
   GET  /automation/screenshot?rect=  → PNG of the canvas or a region, at any zoom
   WS   /automation/events            → document changes, job progress, errors
        │
        ▼
 Editor core command bus  ── the same path the React UI uses
```

| Also available | For |
|---|---|
| Chrome DevTools Protocol port (shell flag, localhost) | Playwright and browser-automation tools attach to the real app window |
| Stable `data-testid` / ARIA names on every tool, panel and dialog | Reliable UI automation when clicking is the point (e2e, demos) |
| `window.worldwatcher.editor` (dev builds) | Console and scripted tests in the browser without the shell |
| Optional MCP server wrapper (`desktop/mcp/`) | Exposes `/automation/*` as MCP tools, so an AI client can connect directly |

**Safety:** the bridge is off until you switch it on. It only listens on 127.0.0.1, needs a
token, logs every command to the history panel (marked "via automation"), and can be
undone like any other edit. It can't read files outside the project and asset folders.

---

## 3. Architecture

### 3.1 Layers of the software

```
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│  React UI (MUI v9)          components/editor/**   ·   components/map/** (play chrome)   │
│        ▲ useEngineSelector(sel)  (useSyncExternalStore, throttled to rAF)               │
│        │                                │ engine.dispatch(cmd) / setTool(id)            │
├────────┼────────────────────────────────┼────────────────────────────────────────────────┤
│  Editor Core (plain TS, no React, no Pixi)                       editor/core/**         │
│  Document · Command bus + History · Tools · Selection + rbush · Asset catalog           │
├────────────────────────────────────────┼─────────────────────────────────────────────────┤
│  Shared engine (PixiJS v8, WebGPU → WebGL2)                       engine/**             │
│  PixiHost (device, context-loss recovery) · Camera · TileCache (LOD, VRAM budget)       │
│  Shaders: splat · coast · freshwater · recolour · light · fog · grade                   │
│  Memory Governor (budgets, watchdog, degrade steps)                                     │
│     ├── Editor renderers   editor/render/**   (terrain, paint, objects, paths, labels…) │
│     └── Play renderers     map/render/**      (tiled background, grid, tokens, AoE,     │
│                                               fog, walls/doors, lights, selection)      │
├──────────────────────────────────────────────────────────────────────────────────────────┤
│  Workers (Comlink)          procgen · geometry · tile codec · export encoder            │
│  GPU compute (WebGPU)       distance field (JFA) · scatter placement · mask ops         │
│  Local backend jobs         extraction · atlas packing · big export encode · storage    │
├──────────────────────────────────────────────────────────────────────────────────────────┤
│  IO                         projects API · autosave · OPFS journal + undo spill · export │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

**Rule:** the core never imports React or Pixi; the engine never imports React. The core
stays unit-testable, and React stays out of every hot path.

### 3.2 Folder layout

```
Client/src/engine/          shared: PixiHost.ts  Camera.ts  TileCache.ts  MemoryGovernor.ts
                            hardware.ts (detect + profile)  shaders/  compute/
Client/src/editor/
  core/    document/ commands/ raster/ vector/ procgen/ spatial/ tools/ assets/  Editor.ts
  render/  TerrainRenderer  PaintRenderer  FreshwaterRenderer  ObjectRenderer  PathRenderer
           RegionRenderer  LabelRenderer  EffectRenderer  OverlayRenderer
  workers/ procgen.worker  geometry.worker  tilecodec.worker  export.worker
  io/      projectApi  autosave  journal (OPFS)  undoSpill (OPFS)  exporter  sendToMap  vtt
Client/src/map/render/      play map on Pixi: BackgroundTiles  Grid  Tokens  Aoe  Fog  Walls  Lights
Client/src/components/editor/   React panels
Client/src/pages/EditorPage.tsx (React.lazy)
desktop/                     Electron shell (Phase 1b): main.ts, preload.ts, package.json
```

### 3.3 One brush stroke, end to end

```
 pointer events (getCoalescedEvents → every OS sample)
        ▼
 Tool.onPointerMove(sample{x,y,pressure,time})          core, pure
        ▼  strokeSampler → dabs[]
 RasterCommand (open)  — first touch of a tile → snapshot "before" bytes (undo)
        ▼
 GPU: dabs drawn into the mask tile (render pass)                         ≤ 1 ms
        ▼  tile marked dirty
 next frame: recomposite dirty tiles only                                 ≤ 4 ms
        ▼
 pointerup → History.push → async readback → OPFS journal append (crash safety)
          → autosave debounce (5 s idle) → UI notified ONCE
```

Nothing writes React state during a stroke. That's the `FOG9` rule, applied everywhere.

### 3.4 Render pipeline (compositing order)

```
 cached per visible 1024² tile until dirty:
 1 Water base (world-space texture × colour paint × HSV)   2 Coast FX from the distance field
 3 Land (mask threshold + noise → ground texture)          4 Texture-paint layers (splat)
 5 Colour-paint layers (tint)                              6 Land outline   7 Freshwater
 drawn live every frame over the cache (vector, always crisp):
 8 Paths  9 Regions  10 Objects (batched, Y-sorted, recolour, shadows)
 11 Effects (night/fog/vignette/grade, lights, masks)  12 Labels (MSDF)  13 Overlay (grid, frame…)
 14 Editor gizmos (selection, brush cursor, ghost stamp, walls/doors, pins)
```

### 3.5 Shaders and compute

| Program | Kind | Produces | Equivalent |
|---|---|---|---|
| `coast` | fragment | hatch, ripple rings, glow, outline from the distance field | WD `landmass.shader` |
| `jfa` | **compute** (WebGPU) / ping-pong fragment (WebGL2) | distance field after a land edit, at 8K in ~5 ms | (WD rasterizer) |
| `splat` | fragment | up to 16 blended materials per layer, noise-broken edges | IN texture brush |
| `freshwater` | fragment | lakes, rivers, outline, shore glow | WD `freshwater.shader` |
| `recolour` | fragment | 3 custom colours + ground-tint for paintable symbols | WD `custom_colors*.shader` |
| `scatter` | **compute** | Poisson-disk placement for scatter and area fill (CPU fallback in a worker) | WD tree/mountain brush |
| `light` / `fog` | fragment | light pools over darkness; play-map fog of war (explored dim, LOS clear) | IN lights, today's MapFogLayer |
| `grade` | fragment | gradient-map grade, vignette, paper overlay | WD color grading |
| MSDF text | Pixi BitmapText | crisp labels at 800% | WD `font_sdf.shader` |

---

## 4. 8K maps and deep zoom (8K is the default)

### 4.1 Store each thing at the resolution it needs

| Content | Stored as | Resolution | Worst case at 8192² | Why it's crisp when zoomed in |
|---|---|---|---|---|
| Ground, water and floor textures | tiled in world space | 1024² per material, mipmapped | ~4 MB per material | They repeat rather than stretch |
| Land / freshwater masks | R8 tiles 512², sparse | 1:2 | 16 MB each | Shader threshold + noise gives an SDF-style crisp edge |
| Distance field | R16F, regenerated by GPU compute | 1:4 | 8 MB | FX are computed from distances, not stored pixels |
| Texture-paint weights | RGBA8 tiles, sparse | 1:2 | 64 MB per 4 materials | Noise-modulated borders |
| Colour paint | RGBA8 tiles, sparse | 1:4 | 16 MB | Soft tint needs no pixel detail |
| Stamps, paths, regions, walls, labels | vectors/references | — | tiny | Native-resolution art, meshes, MSDF |
| **Play map background** (exported image) | **512² tiles, mip pyramid** | full 8K | streamed; only visible tiles in VRAM | Deep zoom loads the full-res tiles of the visible area only |

### 4.2 Tile cache and the Memory Governor

```
                 zoom ≥ 100%               zoom 25–100%              zoom < 25%
           ┌─────────────────────┐  ┌──────────────────────┐  ┌─────────────────────┐
           │ LOD0 full-res tiles │  │ LOD1 ½-res tiles     │  │ LOD2 whole map ¼-res│
           │ in view + 1 margin  │  │                      │  │ (one 2048² texture) │
           └─────────────────────┘  └──────────────────────┘  └─────────────────────┘
 VRAM budget by profile:  High 1.5 GB · Balanced 768 MB · Low 384 MB   (LRU eviction)
```

The **Memory Governor** watches the GPU cache size, JS heap
(`performance.measureUserAgentSpecificMemory` where available), undo size and frame time. It
**degrades before it crashes**:

| Step | Trigger | Action | Shown to you |
|---|---|---|---|
| 0 | normal | — | — |
| 1 | cache > 90% of budget | evict far tiles more aggressively, shrink the margin ring | — |
| 2 | frame time > 20 ms for 2 s | drop live effects quality (glow passes, shadows) while interacting, restore when idle | small "Performance mode" chip |
| 3 | heap > 75% or VRAM allocation failure | spill undo to OPFS, flush caches, lower LOD0 to ½ res while panning | toast: "Reduced quality to stay smooth" |
| 4 | `webglcontextlost` / WebGPU `device.lost` | **rebuild the scene from the document** (nothing is lost; masks are re-uploaded from the CPU copies and the journal) | "Graphics restarted, nothing was lost" |

### 4.3 Performance budgets (release blockers; measured on the production build)

| Scenario | Budget |
|---|---|
| Brush stroke at 8K, 256 px brush, 2 texture layers | ≤ 16 ms/frame, dab on the next frame |
| Pan or zoom with 50,000 stamps | ≥ 55 fps |
| Scatter brush, 200 trees/second | no dropped frames |
| Landmass wizard at 8K | ≤ 1.5 s, UI responsive throughout |
| Open an 8K fully painted project | ≤ 4 s to the first interactive frame |
| Export 8K PNG | ≤ 20 s with progress and cancel (local backend encodes) |
| **Play map: drag a token on an 8K background with fog + 20 lights** | **≤ 8 ms/frame**, and fewer React renders per move than the current 21.8 ms median |
| Play map: open an 8K floor | ≤ 1.5 s to the first frame (low-res mip first, then sharpen) |
| **Soak test**: a scripted 60-minute editing session | no growth beyond budget, 0 crashes, 0 context losses unrecovered |
| Peak tab memory, 8K fully painted | ≤ 2.5 GB (browser), ≤ 4 GB (desktop shell) |

### 4.4 Export at 8K (and 16K)

```
 exporter ──► 2048² chunks rendered on the GPU ──► readback ──► stream to local backend
 backend  ──► NumPy stitch (memory-mapped) ──► PNG/WebP encode (OpenCV/Pillow, multi-core)
          ──► assets row + 512² tile pyramid for the play map
```

The browser never holds the full 8K/16K bitmap. That's what keeps big exports from
crashing the tab. If the backend is unavailable, the browser path (OffscreenCanvas in a
worker) is the fallback, up to 8K.

---

## 5. The play map moves to Pixi (R5)

Konva is retired. The play map (MapPage, Play's Map pane, PlayerViewPage) renders on the
same engine as the editor.

### 5.1 What changes and what doesn't

```
 UNCHANGED (logic)                                CHANGED (pixels)
 hooks/useMapSession.ts  (WS room, LOS memo,      components/map/MapCanvas.tsx → thin React host for
   explored-mask accumulator, undo, actions)        map/render/PlayMapView (Pixi)
 utils/mapFit.ts, visibility.ts, fogMask.ts       MapBackgroundLayer → BackgroundTiles (512² mip
 types/fog.ts, adapters (authoredStage etc.)        pyramid, 8K streaming)
 MapCanvas's PROPS (same interface, so MapPage,   MapFogLayer → fog shader (explored dim + LOS clear,
   MapPaneSession, PlayerViewPage don't change)     one pass instead of destination-out layers)
                                                  MapObjectsLayer/MapOverlayLayer → Tokens/AoE/
                                                    selection sprites + MSDF labels
                                                  MapWallsLayer → Walls/Doors meshes
                                                  NEW: Lights (from map_floors.lighting)
```

The Konva code is 6 files (~1,800 lines: `MapCanvas` + 5 layers). Everything else talks to
`MapCanvas` through its props, so the swap is contained.

### 5.2 How it's done safely

| Step | Detail |
|---|---|
| 1 Parity list | Every MapCanvas behaviour enumerated: pan/zoom, fit, rotation/flip (F1.8), authoredStage fit, token drag/select/multi-select, HP rings, conditions, AoE templates C/V/Q/X, Apply-to-N, fog brush, walls/doors editing, grid square/hex, readOnly player view, right-click menu, double-click, swallowNextStageClick (MP20) |
| 2 Side by side | `?renderer=pixi` / Settings toggle; Konva stays the default until parity passes |
| 3 Tests | Existing pure tests stay green; new `PlayMapView` coordinate tests (stage ↔ image ↔ screen); e2e flows for token drag, fog reveal, wall blocks sight, player view |
| 4 Perf proof | Token-move timing on the production build vs the 21.8 ms Konva median |
| 5 Switch | Pixi becomes the default; one release later `konva` / `react-konva` / `use-image` are removed from `package.json` |

The coordinate contract in `CLAUDE.md` (stage pixels pinned by `authoredStage`, walls and
fog in image pixels, rotation never changes the fit) is kept exactly. Only the drawing
changes.

---

## 6. Stability and smoothness charter

These rules apply to the editor and the play map, in every phase. A change that breaks one
doesn't merge.

| # | Rule |
|---|---|
| S1 | **No React state writes on pointer move**, ever. React is notified at most once per animation frame, and only for UI that's visible. |
| S2 | **Nothing heavy on the main thread.** Anything over 4 ms goes to a worker, GPU compute or the local backend. |
| S3 | **Every allocation has a budget** (VRAM, heap, undo, journal) owned by the Memory Governor; overrun degrades quality, never crashes ([§4.2](#42-tile-cache-and-the-memory-governor)). |
| S4 | **Context loss is routine**: the scene can always be rebuilt from the document plus CPU tile copies; tested by forcing `WEBGL_lose_context` / `device.destroy()` in e2e. |
| S5 | **Never lose work**: OPFS journal after every committed command; on reopen after a crash, "Recover unsaved changes?" restores the journal. |
| S6 | **Undo never drops silently**: past the RAM cap it spills to OPFS (disk); only past the disk cap (default 4 GB) are the oldest steps dropped, with a notice. |
| S7 | **Progressive loading**: low-res first, sharpen after; the UI is interactive before full-res tiles arrive. |
| S8 | **Perf tests are gates**: frame-time and memory checks run in e2e on the production build; a regression over 10% fails. |
| S9 | **Profile the production build**, not `npm run dev` (it's ~10× slower; `CLAUDE.md`). |
| S10 | **Stable object identities** for anything passed to renderers (the `flipPivot` lesson): no fresh literals per render. |

---

## 7. Libraries

| Need | Library |
|---|---|
| Rendering (editor + play map) | `pixi.js` v8 (WebGPU + WebGL2) |
| Spatial index | `rbush` |
| Noise | `simplex-noise` |
| Polygon ops | `clipper2-js` |
| Worker RPC | `comlink` |
| Compression | `fflate` |
| Desktop shell (Phase 1b) | `electron` + `electron-builder` |
| Backend export/extraction | `numpy`, `opencv-python` (already used), `Pillow`, `texture2ddecoder` (Godot VRAM-compressed textures) |

Each one is pinned to an exact version when it's added (see [07 Phase 0](07-roadmap.md#phase-0--spike-and-hardware-profile--m)).
