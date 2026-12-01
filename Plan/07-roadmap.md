# 07 · Roadmap

[← Plan index](README.md)

> **Priority: smooth, with no crashes and no lag.** Every phase must pass the
> [stability and smoothness charter](04-engine-and-architecture.md#6-stability-and-smoothness-charter)
> and its performance budgets on the **production build** before the next phase starts.
> Features never jump the queue ahead of smoothness.

All phases share one engine. **Build order (decided 2026-11-28):**

1. **The fastest win first: 0 → 1 → P.** Prove the engine, build the core, and move the
   play map onto it, so every session gets smoother before any editor tool exists.
2. **The desktop shell early (1b)**, including the AI automation bridge.
3. **The atlas track**: 2 → 3 → 4 → 5 → 6 → 8.
4. **Then the battlemap track**: 7, which reuses everything the atlas track built.
5. **Then 9**: polish and soak tests.

**0A (asset extraction)** is Python on the local backend and needs no engine, so it runs **in
parallel** from the start. It must be finished and signed off before Phase 2 needs textures
and Phase 4 needs stamps.

```
 MAIN TRACK (one at a time)

 Phase 0        Phase 1          Phase P                Phase 1b
┌─────────┐   ┌───────────┐   ┌──────────────────┐   ┌──────────────────┐
│ Engine  │──►│ Editor    │──►│ Play map on Pixi │──►│ Desktop shell +  │──┐
│ spike + │   │ core      │   │ Konva retired    │   │ AI automation    │  │
│ hardware│   │ shell     │   │ 8K tiles, fog,   │   │ bridge           │  │
│ profile │   │           │   │ lights           │   │                  │  │
└─────────┘   └───────────┘   └──────────────────┘   └──────────────────┘  │
     ▲  fastest win: sessions get smoother here ─────────┘                    │
     │                                                                        ▼
     │        ATLAS TRACK (first)                                                       
     │   ┌──────────┐  ┌───────────┐  ┌──────────┐  ┌───────────┐  ┌──────────┐  ┌───────────────┐
     │   │2 Terrain │─►│3 Paint &  │─►│4 Stamps &│─►│5 Paths &  │─►│6 Labels &│─►│8 Atlas mode   │
     │   │ & coast  │  │ freshwater│  │ scatter  │  │ regions   │  │ overlays │  │ page, pins,   │
     │   └──────────┘  └───────────┘  └──────────┘  └───────────┘  └──────────┘  │ nesting, WD   │
     │        ▲ needs 0A textures          ▲ needs 0A stamps                     │ map import    │
     │        │                            │                                     └───────┬───────┘
     │   ┌────┴────────────────────────────┴────┐                                        ▼
     └───│ Phase 0A Wonderdraft asset pipeline  │                     BATTLEMAP TRACK: 7 Battlemap mode
         │ (parallel, Python, open-ended)       │                                        │
         └──────────────────────────────────────┘                                        ▼
                                                                         9 Polish, soak tests, snapshots
```

## Progress (updated 2026-11-30)

✅ done · 🟡 in progress · ⬜ not started. Overall ≈ **100%**, weighting each phase by its size
(S=1, M=2.5, L=5, XL=8; 0A counted as 6).

| Phase | Status |
|---|---|
| 0 · Spike and hardware profile | ✅ done (`194310a`) |
| 0A · Wonderdraft asset pipeline | ✅ done, signed off (`fe266f2`, `2ede88a`); community-pack importer done in Phase 4 |
| 1 · Editor core shell | ✅ done (`9348d33`) |
| P · Play map on Pixi | ✅ done — Konva retired 2026-11-28 |
| 1b · Desktop shell + AI bridge | ✅ done 2026-11-28 — follow-ups in `checklist.txt` ED1ba |
| 2 · Terrain and coastline | ✅ done 2026-11-28 — follow-ups in `checklist.txt` ED2a / ED2L |
| 3 · Painting and freshwater | ✅ done 2026-11-28 — follow-ups in `checklist.txt` ED3a |
| 4 · Stamps and scatter | ✅ done 2026-11-28 — follow-ups in `checklist.txt` ED4a |
| 5 · Paths, shapes and regions | ✅ done 2026-11-29 — follow-ups in `checklist.txt` ED5a |
| 6 · Labels and overlays | ✅ done 2026-11-29 — follow-ups in `checklist.txt` ED6a |
| 7 · Battlemap mode | ✅ done 2026-11-29 — follow-ups in `checklist.txt` ED7a |
| 8 · Atlas mode | ✅ done 2026-11-29 — follow-ups in `checklist.txt` ED8a; player view = its own phase (PV) |
| 9 · Polish, soak and performance | ✅ done 2026-11-29 — follow-ups in `checklist.txt` ED9a; the soak gate ran at 15 min per spec (your call) |
| ART · Art expansion (Plan/09) | ✅ done 2026-11-29 — Sessions A + B: 22k FA + 12.5k ink stamps, paged catalogue, styles, grid-sized props, 24 procedural props, browser polish, 5-map dress-test; leftovers = `checklist.txt` ART-C (Session C) |
| GLB · Globe + unexplored blackout (Plan/10) | ✅ Sessions 1-3 done 2026-11-30 — Unexplored layer + player rules, 2:1 globe maps, sphere landmass, Globe view; brushes / stamps / scatter on the globe, seam audit, Atlas page globe (GLB1-GLB9 ✅). Session 3 closed every GLB-S3 leftover (globe previews, spherical-cap dabs, more tools on the globe, the rest of the seam list, Atlas legend / banner / options, "Generate land now") |
| UI · Calm UI redesign + Map chat (Plan/11) | ✅ done 2026-12-01 — decisions D1-D21 answered 2026-11-30; 9 sessions (+1 only if needed), tracked in Plan/11's Sessions table. **Session 1 ✅ 2026-11-30 (UI0 + UI1)**: surface tokens + layout constants, `targets.json` in the UI audit, the calm top bar (8 at rest, was 12 + 3 chips), the canvas view cluster, the one-column bottom-right chrome, the trimmed status bar, key hints from the keymap. **Session 2 ✅ 2026-11-30 (UI2)**: the right panel is one inspector with Tool · Layers · Style tabs, every tool shows at most six essentials with the rest behind one remembered "More", the layer chip replaced the "On layer:" caption, selections open in a shared card, Look + Grid became Style, and the rail is 12 categories in journey order (measured: T2 53 → **7** of ≤ 16, T3 83 → **35** of ≤ 46). **Session 3 ✅ 2026-11-30 (UI3)**: the Layers tab is a keyboard `role=tree` with a right-click menu and calm rows, the active layer's details moved into a card under the list, a material can be removed or moved from the middle of a texture layer with its painted weights (one undo step), and the sea draws depth bands off the coast distance field — closing ED9a 1 + 13, ED3a 4 and AU5. **Session 4 ✅ 2026-11-30 (UI4 part 1)**: the canvas says what it will do — click inside a territory to edit it (midpoint "+" handles, live area), double-click a label from **any** tool (the new `Tool.midDraft` keeps it for tools finishing a draft), trace images get 8 scale handles + a rotate knob + a floating bar, a custom brush draws its tip's outline and the scatter brush the dots one dab would drop, and substituted Wonderdraft stamps get an amber badge with Replace / Keep — closing ED5a 6, ED6a 5 + 7, ED9a 4, ED4a 8 and ED8a 4. **Session 5 ✅ 2026-12-01 (UI4 part 2)**: a selection spans stamps layers and one drag moves the lot as one undo step ("All layers" is the default on atlas maps), smart guides line the dragged box's edges and centres up with what is around it and with the canvas (Alt off, a pure unit-tested module), and a placed river is re-editable at last — `doc.rivers` remembers its course and settings, clicking it with the river tool or V gives it handles and a card, and a re-draw subtracts its old water, lays the new river and re-lays every other river through those tiles in ONE step — closing ED3a 5 and the multi-layer / guide half of ED4a 7. **Session 6 ✅ 2026-12-01 (UI5 + UI6)**: the asset browser's filters live in one Filters popover, "Mine" lists your uploads with Rename / Anchor / Category / Delete on each tile, and Upload ▾ takes a .zip pack that the server unpacks with the folder-drop category guess; every document-changing command runs from Ctrl+K — id arguments get pickers (layer / theme / floor / item, "use the selection", "Pick on the map…"), a destructive one asks first inside the palette, and Ctrl+Enter on any row binds it to a key; the tour is rewritten to the calm layout's 8 steps, every target pinned by a unit test, with a first-open e2e — closing ED9a 2, ED9a 11's tour half and ED4a 9's upload half. **Session 7 ✅ 2026-12-01 (UI7 + UI8)**: the Atlas page is a full-bleed hero with its header overlaid, one GM / Players eye, Edit map ▾, Present (fullscreen for the table) and map cards with a ⋮ menu (Rename / Duplicate / Save as template / Delete), a "changed since publish" dot and a "New map" tile; the map chat opens "coming soon" in the panel, beside the map or full screen with a working composer and the sample conversation, and its Activity tab lists every real automation batch on the map with Undo on the newest — closing ED9a 9 and ED1ba 5. **Session 8 ✅ 2026-12-01 (UI9)**: the map chat is live — the DM's own Claude Code (a `claude -p` turn restricted to WorldWatcher's six tools: plan, read the map, sketch → land, reference → regions, names, assets) proposes a plan card; Preview applies it step by step, any step can be unticked, re-rolled or re-argued by local replay (no tokens), and Keep makes it one undo step (or one per step); conversations resume per map; Settings › Map chat shows the setup state. CI replays a recorded plan. **Session 9 ✅ 2026-12-01 (UI10)**: opt-in per chat, Claude may write its own Python generators in the chat's scratch folder - every run asked first (a denied run never starts), sandboxed to its folder with no network, its PNGs arriving as `land` / `elevation` / `colour.fromImage` plan steps you can untick; "Save as a generator" keeps a script as a tool Claude runs without writing code. **Session 10 ✅ 2026-12-01 (leftovers)**: Session 1's two - Publish ▾ gained the "Publish when I leave" switch (on by default, remembered), and the status bar's performance warning opens its reason, what it does to the map and **Restore quality** |

Size key: **S** ≈ one focused session · **M** ≈ 2–3 · **L** ≈ 4–6 · **XL** ≈ 7+.
These are relative sizes, not dates. Phase 0A is deliberately open-ended (R6).

Every phase ends green on: `npm test` · `npx tsc -b` · `npx oxlint src` · `npm run build` ·
`cd e2e; npm run smoke` + its own flow tests + **its perf/memory checks**.

---

## ✅ Phase 0 · Spike and hardware profile  `M`

**Goal:** prove the engine and the hardware path before building any UI.

| Deliverable | Detail |
|---|---|
| ✅ Engine spike (`/editor-spike`, dev only) | 8192² canvas, sparse 512² mask tiles, land brush + coast shader, 50k sprites, pan/zoom 3–800%, on **WebGPU and WebGL2** |
| ✅ `engine/hardware.ts` | Detect adapter (WebGPU info and limits), CPU threads, `deviceMemory`; 2-second micro-benchmark; pick a High / Balanced / Low profile |
| ✅ Hardware consent dialog | First-run "Use this PC's graphics card?" ([04 §2.1](04-engine-and-architecture.md#21-first-run-hardware-consent)); stored per PC; Settings > Performance |
| ✅ Memory Governor v0 | VRAM/heap budgets, the degrade steps, forced context loss → rebuild |
| ✅ Perf harness | e2e helper that records frame times and memory on the production build (used by every later phase) |
| ✅ Dependency pins | `pixi.js`, `rbush`, `simplex-noise`, `clipper2-js`, `comlink`, `fflate` at exact versions |

**Exit (go / no-go):** brush, pan and 50k-sprite budgets ([04 §4.3](04-engine-and-architecture.md#43-performance-budgets-release-blockers-measured-on-the-production-build))
are met on your PC on both WebGPU and WebGL2, and a forced context loss recovers with
nothing lost.

## ✅ Phase 0A · Wonderdraft asset pipeline  `L–XL, open-ended, runs in parallel`

Takes as long as it needs (R6). It runs alongside 0 → 1 → P → 1b (Python on the local
backend, no engine needed). It must be signed off before Phase 2. It also researches the
`.wonderdraft_map` format, for the import in Phase 8 (Q6). Full detail is in [05 §4](05-data-model-and-integration.md#4-wonderdraft-asset-pipeline).

| Step | Deliverable |
|---|---|
| ✅ Format research | Survey every `.stex` format flag and `.wonderdraft_image` variant in the pack; a decoder per format; unit tests per decoder with fixture files |
| ✅ Extract + verify | md5 check against the pack table; per-folder counts == index counts |
| ✅ Validate | opens, alpha correct, non-blank, size matches metadata; anything else is quarantined with a reason |
| ✅ Classify + tag + pair masks | trees ↔ colour masks; paintable and custom-colour flags |
| ✅ **Review** | HTML contact sheets per category + extraction report, **for your sign-off** |
| ✅ Atlas packing + seed | Sprite atlases, `editor_assets` rows, idempotent re-seed |
| ✅ Community-pack importer | (built in Phase 4) Same pipeline for `%APPDATA%\Wonderdraft\assets\*` and pack zips (source priority 1, R2) |

**Exit:** 100% of the 2,404 entries accounted for, 0 unexplained image entries, contact
sheets approved.

## ✅ Phase 1 · Editor core shell  `L`

| Deliverable | Detail |
|---|---|
| ✅ Route + page | `EditorPage` (lazy), `editorPath()` in `routes/paths.ts`, entry points from the Atlas and Maps pages |
| ✅ Core | Document + `schemaVersion` + `migrate`, Command/History, Tool registry, Camera |
| ✅ Chrome | TopBar, ToolRail, ToolOptions, LayerPanel, StatusBar, panel collapse |
| ✅ Persistence | `map_projects` + tiles on disk + API; autosave; **OPFS journal + crash recovery**; **undo spill to OPFS**; 409 dialog |
| ✅ Export v1 | Chunked GPU render → backend export job (stitch + encode + pyramid) |
| ✅ New-map dialog | Both modes, **8K default**, units, grid spec |

**Tests:** `migrate`, `History` (including spill/restore), `TileGrid`, `Camera`, journal
replay; e2e `editor-create-save-reload`, **kill-the-tab-mid-stroke → recover** flow.

## ✅ Phase P · Play map on Pixi (Konva retired)  `L`

Detail is in [04 §5](04-engine-and-architecture.md#5-the-play-map-moves-to-pixi-r5).

| Step | Deliverable |
|---|---|
| ✅ Parity list | Every MapCanvas behaviour enumerated and ticked off |
| ✅ `map/render/PlayMapView` | BackgroundTiles (pyramid streaming), grid, tokens, AoE, selection, fog shader, walls/doors. **Lights deferred to Phase 7** (nothing authors `map_floors.lighting` yet) |
| ✅ `MapCanvas` swap | Same props, so MapPage, MapPaneSession and PlayerViewPage don't change; `?renderer=konva` fallback |
| ✅ Pyramids for existing floors | Backend job generates 512² pyramids for all current floor images (library maps included) |
| ✅ Tests | Coordinate tests (stage ↔ image ↔ screen with rotation/flip/authoredStage); e2e token drag, fog reveal, wall blocks sight, player view |
| ✅ Perf proof | Pixi work ≤ 8 ms/frame while dragging (p95 0.5 ms), and the drop commit beats Konva's (measured on the same run before it was retired): RTX ~11 vs 21.1 ms, Iris Xe ~10 vs 16.3 ms — `e2e/tests/perf/playmap.perf.spec.ts` |
| ✅ Retire Konva | Done 2026-11-28 on your go: removed `konva`, `react-konva` and `use-image` and the renderer switch; updated the `CLAUDE.md` map sections |

## ✅ Phase 1b · Desktop shell and AI automation bridge  `M`

| Deliverable | Detail |
|---|---|
| ✅ Electron shell | Wraps the same `dist/`: forces the high-performance GPU, enables WebGPU, raises memory limits, native save/export dialogs |
| ✅ Backend supervision | Starts and supervises the local backend (`dev-backend.ps1` behaviour: port from `Client/.env`, restart with backoff) so the app is one double-click |
| ✅ Asset folders | Reads `%APPDATA%\Wonderdraft\assets` and pack folders directly (feeds 0A's community-pack importer) |
| ✅ **AI automation bridge** (Q8) | See [04 §2.3](04-engine-and-architecture.md#23-ai-automation-bridge): a localhost-only, token-protected API over the editor's **command bus** (the same commands the UI dispatches); document queries; canvas screenshots; a DevTools debugging port for Playwright / browser-automation tools |
| ✅ Fallbacks | Every shell-only capability has a browser fallback |

**Exit:** the same e2e suite passes inside the shell; the 8K budgets have more headroom
than in the browser; a scripted AI session (create a map → generate a landmass → place a
forest → label it → export) completes through the bridge alone.

**Exit status (2026-11-28):** ✅ the e2e suite inside the shell (`npm run desktop` with
`E2E_DESKTOP_FLOWS=all`: 35 pass, excluding the crash-recovery, player-view and C2 flows that
need a second browser context). ✅ the scripted session (`desktop/automation/demo.mjs`) ran in
the real shell through the bridge alone: create an 8K map → paint a landmass → paint a forest →
screenshot → save → export. Since Phase 2 the landmass step is `landmass.generate` (the wizard);
labels are skipped until Phase 6. ✅ measured 2026-11-28 (`npm run desktop:perf`, 7/7 pass): the
shell meets every 8K budget, but with **no more headroom than the browser** - its window runs
vsync-capped (~8.3 ms frame interval vs 4.3 ms, pan 210 vs 240 fps); brush, open, export and the
wizard are within noise of the browser (ED1ba).

## ✅ Phase 2 · Terrain and coastline  `L`

| Deliverable | Detail |
|---|---|
| ✅ Land brush / eraser | B / E pick the land tools on atlas land (seeded roughness); the generic brush stays for paint layers |
| ✅ Raise / lower coast | R / Shift+R: local dilate/erode with seeded world-space noise |
| ✅ Lasso ops | L: freehand or polygon, Shift add / Alt subtract (clipper2); fill, erase, cut, copy, paste, mirror; big jobs in a worker |
| ✅ Landmass wizard | Ctrl+G: continent / archipelago / pangaea / island / uniform, roughness, detail, water level, seed + reroll, invert, **plus** live preview, land %, replace / add (your choice). 8K in **0.41 s** (budget 1.5 s) on a worker pool |
| ✅ Distance field via GPU (JFA) | WebGPU compute / WebGL2 ping-pong, r16float, incremental; full 8K 1.4 ms RTX, 14–18 ms Iris Xe; stroke → coast p50 2–4 ms (was ~0.5 s). CPU worker kept as fallback + reference |
| ✅ Coast shader | solid, glow, ring, ripple, hatch, dashes (Wonderdraft's `coastline_style` 0–6), FX distance, outline, shallow glow |
| ✅ Water style | HSV, stain, randomise, world-space water texture |
| ✅ Themes v1 | All **9 Wonderdraft themes** (your choice); new atlas maps start on **Adventure** with its own coast (hatch) |
| ✅ Vignette and grading | From the theme, per-map overrides in the Look panel; canvas-space so exports match |
| ✅ Automation | `land.*`, `coast.*`, `lasso.*`, `landmass.generate/preview`, `theme.*`, `look.*` - one registry entry each |

**Tests:** ✅ seeded landmass stability (golden hashes per pattern), ✅ JFA vs CPU reference
(vitest + real-GPU e2e), ✅ lasso polygon ops; ✅ flow `editor-terrain.spec.ts`: generate →
paint → undo → reload, mask bytes equal and pixels match (≤ 2 levels, ≤ 0.01% of pixels).

**Found on the way:** every Phase 1 export chunk was a copy of the top-left chunk (the fixed
`renderRegion` transform). With real chunks export was 17–23 s; raw Blob uploads from a worker
plus a multi-core PNG encoder bring 8K export to **3.0–3.4 s** on both GPUs, pixel-checked
against `renderRegion`.

## ✅ Phase 3 · Painting and freshwater  `L`

| Deliverable | Detail |
|---|---|
| ✅ Colour brush | Wonderdraft ground/water tint: soft / hard / cloud tips, size, opacity, velocity (speed-sensitive flow), the theme's WD palettes + recent colours. RGBA8 premultiplied at 1:4; tints land, water or everywhere |
| ✅ Multi-material texture brush | Splat, **16 materials per layer, weight sets added lazily** (your choice); noise-broken edges; anti-repetition tiling (hashed rotation/scale/offset per cell) |
| ✅ Generated floor materials | **12 procedural materials + the 6 WD parchment grounds** (your choice), integer-hash noise, 1024² seamless, made in a worker; nothing bundled |
| ✅ Bucket fill, eyedropper, blend modes | Fill within land / water / a region / a lasso selection (big fills in the raster worker); eyedropper reads the rendered scene; normal, multiply, screen, overlay, soft light per layer |
| ✅ Freshwater brush / eraser | **One map-wide mask** (your choice), shader at order 7 with the theme's freshwater colours, outline and shore glow; a no-op over the sea |
| ✅ Lake tool | Size, roughness, detail, seed; deterministic; live preview |
| ✅ River tool | Click points; width, roughness, meander distance, source fade-in, width tapering (WD defaults); big rivers in a worker |
| ✅ Automation | `material.*`, `splat.*`, `colour.*`, `palette.get`, `layer.setBlend`, `freshwater.*`, `lake.add`, `river.add/preview` - one registry entry each; `demo.mjs` paints ground, tint, a lake and a river |

**Tests:** ✅ stroke sampler, meander, taper/fade-in, lake, generated materials (golden hashes),
splat blending and colour tint/blend maths in node; ✅ flows `editor-phase3.spec.ts` (materials +
colour + river + lake → undo → reload, every raster store equal, pixels match), plus
`editor-colour`, `editor-freshwater`, `editor-river`; ✅ perf `paint.perf.spec.ts`: an 8K scripted
stroke averages 205–210 fps (RTX, WebGPU / WebGL2; budget ≥ 55), brush work p95 2.1–2.6 ms with 2
texture layers (budget ≤ 16 ms).

## ✅ Phase 4 · Stamps and scatter  `XL`

| Deliverable | Detail |
|---|---|
| ✅ Object model | `PlacedObject` set per stamps layer, edited only as put/remove deltas (`writeObjects`), so the journal and undo stay small at 50k; `ObjectIndex` (rbush) kept in step incrementally |
| ✅ Asset browser | `/api/editor-assets` + A panel: search, category/pack/set/tag chips, favourites, recent; **per-category source fallback** (community → yours → Wonderdraft → generated, your choice) then usefulness (`rankByUsefulness`) |
| ✅ Community packs + upload | Importer for `%APPDATA%\Wonderdraftssets` folders and zips (source priority 1), tested on a generated fixture; PNG/WebP upload into **one global library** (your choice) |
| ✅ ObjectRenderer | Batched bands per (z, row) = Y-sort order; recolour shader only for recoloured objects; drop shadows (off on atlas, on for battlemaps); context-loss rebuild |
| ✅ Stamp tool / object eraser | S: ghost = the exact next seeded stamp; scale, rotation, mirror, shuffle, random rotate/scale/flip. E on a stamps layer erases the active layer only |
| ✅ Scatter + area fill | T / Shift+T: integer-hash placement per whole-map cell, Wonderdraft defaults (spray off, Y-sort on); GPU selection rounds byte-identical to the CPU worker; lasso / land / water / patch fills |
| ✅ Select / transform | V: click, marquee, lasso; move, rotate, scale, flip; align, distribute, order, group, clipboard; right-click menu |
| ✅ Recolour | 3 Wonderdraft custom colours (keys in the sprite), HSV, tint, outline, per-object shadow |
| ✅ Automation | `asset.*`, `stamp.place`, `objects.*`, `scatter.*`, `select.*`, `transform.apply`; `demo.mjs` scatters a forest and a mountain ridge |

**Tests:** ✅ `editorAssetPriority`, scatter goldens + spacing/density properties, `ObjectIndex`,
transforms, selection, tools and every command (vitest); ✅ flows `editor-objects` (fill 1,000+
trees → select 100 → rotate → undo → reload, objects equal and pixels match; GPU == CPU),
`editor-select`, `editor-assets`; ✅ perf `objects.perf.spec.ts`: pan/zoom with 50,001 stamps at
102–192 fps on RTX and Iris Xe, WebGPU and WebGL2, shadows on and off (budget ≥ 55).

**Found on the way:** the grade filter had no `filterArea`, so Pixi walked every stamp's bounds
each frame (27 ms, 28 fps at 50k); fixing it took frame work to 1–3 ms.

## ✅ Phase 5 · Paths, shapes and regions  `L`

| Deliverable | Detail |
|---|---|
| ✅ Vector model | `doc.paths` / `regions` / `shapes` as id-keyed sets edited only through `writeVector` deltas (journal + undo stay small; live drags = one step, Esc cancels); `VectorIndex` (rbush); geometry cached per item |
| ✅ Path tool + styles | P: Catmull-Rom, click or drag; colour, width, roughness (integer-hash wobble), over/under objects; the 10 Wonderdraft styles from the 0A strips |
| ✅ Textured paths | Road, cobble, stream, cliff edge, wall: generated strips tiled along the curve with soft edges, **in both modes** (your choice) |
| ✅ Path edit | Shift+P: drag, insert, delete points; split, join, reverse; end snapping; right-click menu |
| ✅ Shape tool | U: polygon / rectangle / ellipse with a Phase 3 material fill and an optional border strip |
| ✅ Territory tool | Y: colour, border width, 4 WD borders, inner opacity, smoothing, sort order, area in units² and px²; **Shift snaps to the distance field's zero contour** and follows the coast between snapped points; **a higher sort hides lower territories at draw time** (your choices) |
| ✅ Automation | `path.*`, `path.styles`, `shape.*`, `territory.*`; `demo.mjs` draws roads between the towns, a coastal kingdom and a second territory, and edits a road |

**Tests:** ✅ spline, wobble golden, dash maths, smoothing, area, split/join/reverse, sort order,
coast snap (marching squares, coast path), strip-generator goldens, path chunking, every tool and
command (vitest); ✅ flows `editor-paths`, `editor-path-render`, `editor-territory`,
`editor-shapes` (draw, edit, undo, reload: document equal and pixels match); perf
`vector.perf.spec.ts`: 500 paths + 100 territories + 50k stamps pan/zoom and a live path drag.

**Found on the way:** clipper2-js 1.2.4's offset and difference are broken (only union is
trusted), so territory overlap uses stencil masks rather than cut polygons.

## ✅ Phase 6 · Labels and cartography overlays  `L`

| Deliverable | Detail |
|---|---|
| ✅ Label model | `doc.labels` and `doc.overlays` are vector collections on the Phase 5 machinery (`writeVector` deltas, one-step drags, Esc, layer delete); a label keeps **its own curve** (WD arc or own spline), "fit to path" copies a shape once (your choice) |
| ✅ MSDF fonts | **WD's 15 fonts, atlases built offline** (your choice): `build_label_fonts.py`, msdf-atlas-gen MTSDF + GPOS kerning; `/api/editor-fonts`; missing glyphs from the default font |
| ✅ LabelRenderer | One shader (GLSL + WGSL) for fill, outline, glow and soft shadow - no filters; chunked meshes binding up to 8 atlases; straight, arc and spline layout with inner-edge spacing (no overlap on tight curves) |
| ✅ Label tool | X: ghost, gizmo (rotate, curve, spline points), double-click **edits in place** (draft only, Enter = one step), presets per theme (WD `label_presets` + Country / Region / City / Town / Water / Terrain; battlemap Room / Area / Note), right-click menu |
| ✅ Name generator | Random tables tagged `names:<kind>` (your choice: curated tags, ranked by usefulness, a use recorded on accept); seeded, golden-tested roll |
| ✅ Boxes / cartouches, frames | Shift+X: WD 9-patch boxes; the map frame (17 WD styles), tint, scale |
| ✅ Compass, rhumb lines, scale bar | Shift+C Cartography tool: catalogue compass roses (or a drawn one), windrose rays with fade and circles, a scale bar in the map's units with MSDF numbers |
| ✅ Grid | Square / flat hex / pointed hex as one shader quad; # toggles; above or below objects; **exported, with a per-export toggle** (your choice) |
| ✅ Measure, trace image | M: distance and area in map units, view-only; trace image = an uploaded project asset, never exported (your choice) |
| ✅ Automation | `label.*`, `name.*`, `font.*`, `box.*`, `frame.*`, `compass.add`, `windrose.add`, `scaleBar.add`, `overlay.*`, `grid.*`, `measure.*`, `trace.*`; `demo.mjs` names the towns and both kingdoms (the kingdom name fitted to its territory), adds a title cartouche, frame, compass and scale bar |

**Tests:** ✅ layout (advance, kerning, arc, spline, no overlap at a tight curve), hit tests, name
generator golden, scale-bar units, hex / square grid maths, measure, 9-slice (vitest); ✅ flows
`editor-labels`, `editor-overlays`, `editor-grid` and `editor-phase6` (everything together → undo →
reload: document equal and pixels match); ✅ perf `labels.perf.spec.ts`: 2,001 labels on the Phase 5
scene pan at 186–192 fps (RTX), 125–165 (Iris Xe), 156–166 (desktop shell), label drag with 0
dropped frames.

**Found on the way:** an "under the map" trace image could never show (the background is opaque),
so it now sits just above the terrain; a font-per-mesh split made ~one mesh per label and
overflowed WebGPU's uniform buffer on export, hence several atlases per mesh. The five new tools made the
tool rail taller than a 900 px window (the desktop perf run couldn't reach the landmass wizard), so
the rail scrolls now.

## ✅ Phase 7 · Battlemap mode  `L`  *(after the atlas track)*

| Deliverable | Detail |
|---|---|
| ✅ Grid in squares | 5 ft / 140 px default; one snap helper for every battle tool (corners, edge midpoints, centres; Alt off, Shift 45°); squares only (hex battlemaps: ED7a, your choice) |
| ✅ Walls / doors | Vector collections in **image px**, the play map's own shape, so send is a copy; W wall (rooms, rectangle rooms), Shift+W edit, D door cuts the wall in one step, open / secret, right-click; keys per mode (your choice: atlas W stays freshwater) |
| ✅ Auto-walls | From the editor's geometry (blocks-sight paths / shapes, wall stamps, painted floor edges) or OpenCV on the render; both **append candidates**, never doors (your choice) |
| ✅ Lights + filter layers | Bright / dim in ft, colour, intensity, torch / pulse flicker, walls block; live in the editor and on the play map (`map_floors.lighting`), never baked; night / mist / underwater / vignette / grade with paintable masks, baked on send except night → ambient darkness (your choice) |
| ✅ Multi-floor | One project, `doc.floors`, layers per floor; floor N → its map floor by `editorFloorId` |
| ✅ Send to campaign map at 8K | Full-size floor renders + 512² pyramid; authoredStage pinned so every editor square edge lands on a play-map grid line; re-send keeps tokens, initiative, fog and door state; a map-page edit asks Replace / Keep / Merge (your choice) |
| ✅ Save to library | Linked library row (re-save updates it), tags pre-filled, world-level battlemaps too; Add to campaign copies walls / doors / lights |
| ✅ VTT | Universal VTT `.dd2vtt` export per floor and import into a new battlemap |
| ✅ Art priority | Community packs → your PNG packs (folder upload) → generated (flagstone, planks, water added) |
| ✅ Player filter | `playerFloor` == `player_floor` (secret doors → walls, GM-only lights gone), shared cases |

**Tests:** ✅ grid-alignment proof (every size / grid / offset / rotation / flip), walls + doors +
lights round-trip and journal replay, merge rule (pytest), floor player filter (vitest + pytest,
shared cases), send API (create, re-send keeps tokens / initiative / fog, conflict + each choice,
multi-floor, library), dd2vtt schema + golden round trip; flows `editor-walls`, `editor-lights`,
`playmap-lighting`, `editor-floors`, `editor-send` (room → walls + door → send → map page → sight
stops at the wall → open the door → re-send keeps the token and fog → library), `editor-vtt`; perf
`battlemap.perf.spec.ts`: lit 8K floor (300 walls, 20 doors, 12 lights, ambient, 20 tokens) token
drag work p95 0.7 ms (RTX) / 0.8 ms (Iris Xe), editor light drag 0 dropped frames (p95 1.7 / 1.8 ms).
`playmap.perf`'s drop-commit bar (Konva 21.1 / 16.3 ms) fails on this PC at 60 Hz (Parsec display)
at 25-27 ms - HEAD before Phase 7 measured 24.8 ms on the same setup; recheck at native refresh
(ED7a 14).

## ✅ Phase 8 · Atlas mode  `L`  *(the first mode to ship)*

| Deliverable | Detail |
|---|---|
| ✅ Atlas page | Hero map big (your choice: an explicit "Set as world's hero map", else the newest top-level map), other top-level maps as cards, detail maps through outlines + breadcrumb; `/w/:w/atlas/:map`; light viewer (~49 kB, never the editor bundle) streaming the export's 512² WebP pyramid |
| ✅ Pins | `pins` vector collection on the Phase 5 machinery; links to articles, NPCs, factions, quests, maps, notes and detail maps (every campaign of the world, your choice), **live names**, "missing link" flag; pin tool **N** with picker, hover card (per-type preview), right-click; groups = `pins` layers per map, toggleable in the viewer's map key, place search |
| ✅ Player-visible pins (Q4) | Visible by default; GM-only per pin, per group and per layer; **one player filter** per side (client == server, shared test cases), every player read filtered server-side; "preview as players" in the viewer |
| ✅ Territories ↔ factions | `factions.color` (+ hashed heraldic fallback), click opens the faction; a secret faction (GM-only territory) hides its name and link and keeps its own colour |
| ✅ Publish | GM render + player render without GM-only layers; render key decides render vs stamp (pin edits never re-render); live over WS; auto-publish on leaving the editor |
| ✅ Detail maps | Crop -> child at 8K long edge / 2x / 4x, terrain resampled, paths + territories scaled, parent render as a trace, breadcrumb world -> region -> city, "re-pull terrain from parent" (your choice: both) |
| ✅ `.wonderdraft_map` import (Q6) | Server job; landmass, freshwater, ground colour, 24/24 symbols, territory, label, grid, frame, rhumb lines, theme from your backup map; **auto-substitute** missing parts (your choice) with a full report, nothing dropped |
| ✅ Asset bank | Your choice: 41 OFL fonts, 4,180 game-icons (CC BY), 22 CC0 textures, fetched once by a licence-checking script |
| ✅ World-level projects (Q5) | Atlas maps per world; world-level battlemaps (no campaign); name usage per world (ED6a 13) |
| ✅ Smoke routes | `/w/:w/atlas/:map` added |

**Tests:** ✅ player filter (vitest + pytest, shared cases), link resolver (live rename, missing link, player redaction, cross-world), detail-map rect maths + resample golden, WD import of the backup map, faction colour golden; flows `atlas-page`, `editor-pins`, `editor-publish`, `editor-detail-map`, `editor-wd-import`; perf `atlas.perf.spec.ts` (8K render, 500 pins: first frame 0.8 s, pan at display rate on the RTX). The full **player view** with its own login is a separate phase (checklist PV).

## ✅ Phase 9 · Polish, soak and performance  `L`

| Deliverable | Detail |
|---|---|
| ✅ Minimap | Bottom-right, a 256 px render refreshed on idle (never mid-gesture or while edits arrive), drag / click to move, View menu + `minimap.set` |
| ✅ Snapshots UI | Top-bar Snapshots: create / rename / delete / restore; automatic ones before a restore, a resize, a re-pull (10 kept); a restore is reversible through its automatic snapshot |
| ✅ Resize / crop | 9-way anchor, keep or scale content, crop by drag; one undo step, automatic snapshot first |
| ✅ Templates | Duplicate, save as template, start from template (your choice: global, + 4 built-ins Continent / Archipelago / Dungeon floor / Tavern); rename from the title |
| ✅ Theme manager | Partial apply over 8 groups, save as, `.wwtheme.json` import / export, Wonderdraft theme import |
| ✅ Export options | 1K-8K, 16K experimental (2x of 8K, disk / time estimate, refused under 3 GB), region, layer subsets, grid, floor, credit line; **print tiles** A4 / A3 / Letter PDF with overlap, crop marks, overview |
| ✅ Save as stamp · custom brushes | Selection -> trimmed PNG in the custom library; tip PNG + spacing / scatter / jitter on land, colour and texture brushes |
| ✅ Hotkeys · palette · tour | Remapping per mode with clash swap (the `?` sheet); the app's command palette with every tool, action and automation command; editor tour |
| ⏭ Hillshade (P2) | Out by your choice - ED9a |
| ✅ Soak (release gate) | `e2e/tests/soak`, HTML report per run; **desktop shell, RTX, 15 min per spec (your call)**: editor heap +3.9 MB / 0.77 MB/min, play map -5.5 MB, GPU / tiles / undo flat, frames +0-1 %, 5/5 + 5/5 context losses recovered, 0 errors. Browser RTX 10 min PASS |

**Found by the soak and fixed:** every editor ever opened stayed in memory (VectorIndex never left
the module-level font registry - ~100 MB per project switch, since Phase 6); a WebGPU land tile
bound to a destroyed sampler after an undo emptied it (editor-land-undo); the play map's
context-loss rebuild drew destroyed textures (EDPa X3); the stroke-end commit grew with the new
chrome and the minimap read back mid-drag (one dropped frame per light / label drag - memoised
top-bar children, minimap waits). **At native 240 Hz** the play-map drop commit is 7.7-8.7 ms (RTX)
/ 7.9 ms (Iris Xe) vs Konva's 21.1 / 16.3 (the 25-27 ms was 60 Hz frame-binding, ED7a 14).
Triaged ED*a follow-ups: fixed list in `checklist.txt` ED9, the rest ED9a.

**Tests:** ✅ unit (resize maths + goldens, minimap, templates, theme file, print tiling, keymap
conflicts, palette forms, art LRU, pressure, soak verdict 16), pytest (snapshots / templates /
themes / cascade / print / tile sweep), flows `editor-docops`, `editor-output`, `editor-ux`,
`editor-land-undo`, `playmap-rebuild`, send conflict, Alt+PgUp; perf RTX + Iris Xe; the soak.

---

## Milestones in build order

| # | After phases | You get |
|---|---|---|
| ✅ M1 | **0 → 1 → P** | **Smoother sessions right away**: the play map on Pixi with 8K backgrounds, faster token drag, fog in one shader pass, lights. Konva is retired after a real session. |
| ✅ M2 | + 1b | The **desktop app**, with the discrete GPU forced, higher memory limits, and the **automation bridge** so an AI can drive the app |
| ✅ M3 | + 0A (parallel) + 2 + 3 | Atlas basics: generate a continent, coastlines, ground colour, rivers and lakes, using Wonderdraft textures |
| ✅ M4 | + 4 + 5 + 6 | Atlas parity with Wonderdraft: forests, mountains, towns, roads, borders, labels, frames, compass, scale bar |
| ✅ M5 | + 8 | **The Atlas page goes live**: pins visible to players, nested detail maps, your Wonderdraft maps imported |
| ✅ M6 | + 7 | Battlemaps: floors, props, walls/doors, lights, send to the campaign map at 8K |
| ✅ M7 | + 9 | Polish, and the soak-test release gate |

Each phase updates `checklist.txt` (item `ED`, sub-items `ED0`…`ED9`, `EDP`) and the
relevant `CLAUDE.md` section.
