# WorldWatcher Map Editor — Plan

> **Priority #1, above every feature: the app runs smoothly, without crashes or lag.**
> The rules that enforce this are in the [stability and smoothness charter](04-engine-and-architecture.md#6-stability-and-smoothness-charter).

A map **editor** built into WorldWatcher. It does two jobs with one engine, and the **play
map moves onto the same engine** (Konva is retired):

| Mode | Makes | Feels like | Ends up in WorldWatcher as |
|---|---|---|---|
| **Atlas** | World, region and city maps | Wonderdraft | The world's **Atlas** page (empty today). You can click into nested detail maps, and pins link to NPCs, factions and quests. |
| **Battlemap** | Encounter and interior maps on a 5 ft grid | Inkarnate | A campaign **map floor** at 8K. Walls and doors drawn in the editor become fog-of-war walls with nothing extra to do. |

Both modes have **every tool** from both apps: terrain and coastlines, texture painting,
stamps and scatter brushes, paths, regions, labels, lights and filters, grids, frames, and
8K export (16K experimental). A mode only changes the defaults.

---

## Reading order

| # | Document | What's in it |
|---|---|---|
| 1 | [01-research-wonderdraft.md](01-research-wonderdraft.md) | A tour of Wonderdraft 1.1.8.2 with 27 screenshots, and its tool, setting and asset inventory |
| 2 | [02-research-inkarnate.md](02-research-inkarnate.md) | Inkarnate's features from its public pages, its feature matrix and demo screenshots |
| 3 | [03-feature-spec.md](03-feature-spec.md) | **The combined feature list**, by area, with mode, priority and phase |
| 4 | [04-engine-and-architecture.md](04-engine-and-architecture.md) | PixiJS v8 (WebGPU), using the PC's hardware, 8K/deep zoom, the play map on Pixi, the **stability charter** |
| 5 | [05-data-model-and-integration.md](05-data-model-and-integration.md) | Document format, DB, API, the Wonderdraft asset pipeline, art-source priority, maps/fog/Atlas integration |
| 6 | [06-editor-ux.md](06-editor-ux.md) | Layout mock-ups, hotkeys, the hardware consent and performance UI, usability standards |
| 7 | [07-roadmap.md](07-roadmap.md) | Build order 0 → 1 → P → 1b → atlas (2–6, 8) → battlemap (7) → 9, with 0A in parallel; milestones M1–M7 |
| 8 | [08-risks-and-open-questions.md](08-risks-and-open-questions.md) | Your decisions on R1–R9, remaining risks, open questions |
| 9 | [09-art-expansion.md](09-art-expansion.md) | Draft: expanding the placeable stamps / icons (style, sources, gap audit, procedural props) |
| 10 | [10-globe-and-blackout.md](10-globe-and-blackout.md) | After 09: the unexplored blackout on atlas maps, 2:1 globe maps, the 3D globe view with editing, the Atlas page globe. Mock-ups in `screenshots/globe/` |
| 11 | [11-ui-redesign.md](11-ui-redesign.md) | Planned 2026-11-30: a calm redesign of the atlas editor's chrome (top bar 15 → 8, inspector tabs, view cluster) and the Atlas page, plus the Map chat flagship design (coming-soon mock + live Activity log). Decisions D1-D19 answered 2026-11-30; map chat runs on local Claude Code. Prototype `mockups/11-ui-redesign.html` |

---

## The big picture

```
 ┌──────────────────────── WorldWatcher client (React 19 + MUI) — browser or Desktop shell ────────────────────────┐
 │  Atlas page (viewer, pins)        Map Editor (/editor/:projectId)          Maps page · Play pane · Player view │
 │        │                     MUI chrome: tools · layers · options · assets              │ (useMapSession logic │
 │        │                            │ commands      ▲ throttled snapshots              │  unchanged)          │
 │        │                     Editor Core (plain TS): document · undo · tools           │                      │
 │        ▼                            ▼                                                   ▼                      │
 │  ┌──────────────────────── Shared engine: PixiJS v8 · WebGPU → WebGL2 ──────────────────────────────────────┐  │
 │  │ PixiHost · Camera · TileCache · Memory Governor · shaders (splat, coast, recolour, fog, light, grade)    │  │
 │  │ editor renderers                                    play renderers (8K tiled bg, tokens, fog, lights)    │  │
 │  └──────────────────────────────────────────────────────────────────────────────────────────────────────────┘  │
 │  Workers (CPU cores) · GPU compute (distance field, scatter) · OPFS (crash journal, undo spill, asset cache)    │
 └──────────────┬──────────────────────────────────────────────┬──────────────────────────────────────────────────┘
                │ save (JSON + tiles)                          │ export chunks · send-to-map · pyramid tiles
                ▼                                              ▼
 ┌──────────────────────────── FastAPI on this PC (local backend) ────────────────────────────────────────────────┐
 │ /map-projects  /editor-assets  /assets (+ /pyramid tiles)  /maps  /jobs (export encode, WD import, pyramids)   │
 │ Python + NumPy/OpenCV, multiprocessing — the PC's CPU for heavy one-off jobs                                   │
 └──────────────────────────────────────┬─────────────────────────────────────────────────────────────────────────┘
                                        ▼
        PostgreSQL (map_projects, map_project_tiles, map_project_snapshots, editor_assets, asset_tile_pyramids)
        + disk (assets/, editor tiles, tile pyramids, extracted Wonderdraft art)
```

## Decisions

| Topic | Decision |
|---|---|
| Wonderdraft art (R1) | Use **all** of it from `C:\Program Files\Wonderdraft\`. Git-ignored only because of its size; no other storage rule. |
| Art for battlemaps (R2) | In priority order: **community Wonderdraft-format packs → your own PNG packs → generated floor textures** |
| Resolution (R3) | **8K is the default** for new maps and for send-to-map. 16K is experimental. |
| Hardware (R3) | Use the PC's **GPU** (WebGPU, discrete GPU preferred), **CPU cores** (workers + local backend jobs), **RAM** and **disk** (OPFS). Ask once on first run; profiles High / Balanced / Low. An optional **Electron desktop shell** lifts browser limits. |
| Memory and undo (R4) | Never lag, never crash: Memory Governor degrade steps, undo spills to disk, crash-recovery journal, context-loss rebuild |
| Play map (R5) | **Konva is replaced** by the same Pixi engine: 8K tiled backgrounds, fog shader, lights. A Konva fallback stays until parity is proven, then it's removed. |
| Asset extraction (R6) | Its own open-ended phase (0A) with verification, quarantine and contact sheets for your sign-off |
| Engine | **PixiJS v8**, WebGPU-first with WebGL2 fallback. Godot (Wonderdraft's engine, 3.0) was considered and turned down. |
| Device | Desktop mouse and keyboard first; the brush API takes `pressure` for pens later |
| **Build order** (Q1, Q7) | **0 → 1 → P** first (smoother sessions right away), then **1b** (desktop shell), then the **atlas track** (2 → 3 → 4 → 5 → 6 → 8), then the **battlemap track** (7), then **9**. 0A (asset extraction) runs in parallel and must be signed off before Phase 2. |
| Desktop shell (Q8) | Built early. It includes an **AI automation bridge** (localhost, token, off by default) over the editor's command bus, so an AI can use the app the way you do. |
| Atlas pins (Q4) | **Visible to players by default**; GM-only per pin or group |
| Outside campaigns (Q5) | Yes: world-level projects, and battlemaps straight into the map library |
| Wonderdraft maps (Q6) | Your `.wonderdraft_map` files import as atlas projects (Phase 8) |

## Where the screenshots came from

- **Wonderdraft:** I launched the installed copy and drove every layer, tool, dialog and
  menu (`screenshots/wonderdraft/`).
- **Inkarnate:** public homepage demos only (you chose not to sign in), plus its pricing
  feature matrix and FAQ (`screenshots/inkarnate/`). Items not visible there are marked
  *(product knowledge)*.
