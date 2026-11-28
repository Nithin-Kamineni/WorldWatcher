# WorldWatcher Map Editor — Plan

A map **editor** built into WorldWatcher. It does two jobs with one engine:

| Mode | Makes | Feels like | Ends up in WorldWatcher as |
|---|---|---|---|
| **Atlas** | World, region and city maps | Wonderdraft | The world's **Atlas** page (it's an empty "Coming soon" page today). You can click into nested detail maps, and pins link to NPCs, factions and quests. |
| **Battlemap** | Encounter and interior maps on a 5 ft grid | Inkarnate | A campaign **map floor**. Walls and doors drawn in the editor become fog-of-war walls with nothing extra to do. |

Both modes have **every tool** from both apps: terrain and coastlines, texture painting,
stamps and scatter brushes, paths, regions, labels, lights and filters, grids, frames, and
8K export. A mode only changes the defaults: grid, scale, asset sets and starting layers.

---

## Reading order

| # | Document | What's in it |
|---|---|---|
| 1 | [01-research-wonderdraft.md](01-research-wonderdraft.md) | A tour of Wonderdraft 1.1.8.2 with 27 screenshots, and an inventory of every tool, setting and asset |
| 2 | [02-research-inkarnate.md](02-research-inkarnate.md) | Inkarnate's feature set from its public pages, its plan feature matrix and demo screenshots |
| 3 | [03-feature-spec.md](03-feature-spec.md) | **The combined feature list** we're building, by area, with which mode uses it and its priority |
| 4 | [04-engine-and-architecture.md](04-engine-and-architecture.md) | The engine choice (PixiJS v8 vs Godot, etc.), block diagrams, and how 8K maps and deep zoom are handled |
| 5 | [05-data-model-and-integration.md](05-data-model-and-integration.md) | The document format, DB tables, API, the Wonderdraft asset pipeline, and the hook-up to maps, fog and the Atlas page |
| 6 | [06-editor-ux.md](06-editor-ux.md) | Screen layout mock-ups, the panels and hotkeys, and the "refined and well usable" checklist |
| 7 | [07-roadmap.md](07-roadmap.md) | Ten phases, each with deliverables, tests and exit criteria |
| 8 | [08-risks-and-open-questions.md](08-risks-and-open-questions.md) | What could go wrong, and the decisions still needed from you |

---

## The big picture

```
 ┌───────────────────────────── WorldWatcher client (React 19 + MUI) ─────────────────────────────┐
 │                                                                                                │
 │   Atlas page ──┐                                         ┌── Campaign Maps page / Play pane    │
 │   (view, pins) │                                         │   (Konva MapCanvas, fog, tokens)    │
 │                ▼                                         ▲                                     │
 │   ┌─────────────────────────── Map Editor (/editor/:projectId) ───────────────────────────┐    │
 │   │  MUI chrome: toolbar · layer panel · tool options · asset browser · minimap           │    │
 │   │        │ commands                       ▲ state snapshots (throttled)                 │    │
 │   │        ▼                                │                                             │    │
 │   │  Editor Core (plain TS, no React): document · command bus · undo/redo · tools         │    │
 │   │        │ dirty regions                                                                │    │
 │   │        ▼                                                                              │    │
 │   │  Renderer (PixiJS v8, WebGL2): tiled masks · splat shaders · sprite batches · text    │    │
 │   │  Workers: noise / coastline SDF / river meander / polygon ops / export tiling         │    │
 │   └───────────────────────────────────────────────────────────────────────────────────────┘    │
 │                │ save (JSON + mask tiles)            │ export (PNG/WebP up to 8K, walls, doors)│
 └────────────────┼─────────────────────────────────────┼─────────────────────────────────────────┘
                  ▼                                     ▼
 ┌──────────────────────────── FastAPI server ─────────────────────────────────────────────┐
 │ /map-projects  /map-projects/{id}/tiles  /editor-assets  /assets (existing)  /maps      │
 └──────────────────────────────────┬──────────────────────────────────────────────────────┘
                                    ▼
          PostgreSQL (map_projects, map_project_tiles, map_project_snapshots, editor_assets)
          + disk (assets/, editor tiles, extracted Wonderdraft art — git-ignored)
```

## Decisions already made (from your answers)

| Question | Decision |
|---|---|
| Assets | Use **all** Wonderdraft art from `C:\Program Files\Wonderdraft\` (in-house use). See the EULA note in [08](08-risks-and-open-questions.md#r1-wonderdraft-eula). |
| Engine | You left it to me. **PixiJS v8 on WebGL2**, with the editor core kept outside React. Godot, which is what Wonderdraft is built on (we confirmed **Godot 3.0** from its `.pck` header), was considered and turned down. The reasons are in [04](04-engine-and-architecture.md#1-engine-choice). |
| Device | Desktop mouse and keyboard first. Pen pressure comes later, but the brush API takes a `pressure` value from day one. |
| Map size | **8192 px** on the long edge must work, and you must be able to zoom in close and keep detail. That shapes the whole renderer ([04 §4](04-engine-and-architecture.md#4-8k-maps-and-deep-zoom)). |
| Which mode first | Plan both. The roadmap builds the shared engine first, then battlemap and atlas features in parallel tracks. |

## Where the screenshots came from

- **Wonderdraft:** I launched the installed copy and drove every layer, tool, dialog and menu.
  Screenshots are in `screenshots/wonderdraft/`.
- **Inkarnate:** its editor needs a login, and you chose not to sign in. So the Inkarnate
  research uses its public homepage demos (5 screenshots in `screenshots/inkarnate/`), its
  pricing page's full feature matrix, and its FAQ. Anything in the Inkarnate list that wasn't
  visible on those pages is marked *(product knowledge)*. If you sign in later, real editor
  screenshots can be added.
