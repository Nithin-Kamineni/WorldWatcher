# 08 · Risks and open questions

[← Plan index](README.md)

## Risks

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R1 | Wonderdraft EULA (see below) | — | Legal/terms | Your call (in-house). Keep the art out of git, Docker and backups. |
| R2 | **No battlemap-scale art** in Wonderdraft | Certain | Battlemaps look empty | Decide a source (below); custom upload and WD-pack import ship in Phase 4 regardless |
| R3 | WebGL memory on integrated GPUs at 8K | Medium | Crashes or "context lost" | Sparse tiles, LRU VRAM budget with a low-memory mode, handle `webglcontextlost` (rebuild from the document), test on the weakest machine you use |
| R4 | Undo memory for big raster edits | Medium | Tab memory grows | Compressed before-tiles, 512 MB history cap, oldest steps dropped with a notice |
| R5 | 8K backgrounds on the play map | High at 8K | Konva map page slows | Send-to-map defaults to ≤ 4096 px; follow-up item `R-PLAY8K` to tile MapCanvas's background |
| R6 | The `.stex` / `.wonderdraft_image` formats differ from expectations | Low–Medium | Some assets don't extract | Phase 0 spike covers every category before anything depends on it; fall back to GDRE Tools for stragglers |
| R7 | Scope (two full apps' worth of features) | High | Long project | Phased plan with usable checkpoints; the "quickest route" table in [07](07-roadmap.md#quickest-route-to-something-useful) |
| R8 | Two tabs editing one project | Low | Lost work | `revision` + `If-Match`, 409 dialog (U7) |
| R9 | Text rendering of many fonts (MSDF generation cost) | Low | Slow label tool | Generate MSDF atlases on demand per font and size bucket, cache them in IndexedDB |

### R1. Wonderdraft EULA

You said licences aren't a concern because this is in-house. One clause is still worth
knowing about. Restriction 5 of Wonderdraft's EULA says you *"may not reverse engineer,
decompile, or disassemble the SOFTWARE"*. Extracting the art from `Wonderdraft.pck` is
arguably covered by that clause. The plan does **not** decompile code or shaders; it only
reads images out of the resource pack.

Practical safeguards, the same as the map library's:
- Extracted art goes to `Database/Maintainance/assets/editor/wonderdraft/` (git-ignored).
- It's never baked into Docker images or `WorldWatcher_DB_Backup_v1.sql`.
- Every `editor_assets` row keeps `source='wonderdraft'`, so the art can be removed in one
  query if that's ever needed.
- A lower-risk route with the same result: export art through Wonderdraft itself, or use
  community packs from `%APPDATA%\Wonderdraft\assets\`, which carry their own licences.

### R2. Battlemap art source

Wonderdraft's ~2,400 assets are world-map art: mountains, trees and town icons seen from
far away. Battlemaps need top-down floors, walls, furniture and props at about 140 px per
5 ft. Options:

| Option | Notes |
|---|---|
| Your own PNG packs (drag and drop) | Always supported (Phase 4) |
| Community Wonderdraft-format packs | Many include battlemap-style sets; the same importer handles them |
| Generated floor textures | Procedural stone, wood, grass and dirt materials in the splat shader (no art needed, decent results) |
| A purchased or free top-down asset library you already own | Imported as a custom pack |

## Open questions for you

| # | Question | Default if you don't say |
|---|---|---|
| Q1 | Which track first: **battlemap** (fog payoff every session) or **atlas** (fills the empty Atlas page)? | Battlemap |
| Q2 | Where should battlemap art come from (R2)? | Custom upload + generated floors |
| Q3 | Default resolution for "Send to map": 4096 px (fast play) or full 8K? | 4096 |
| Q4 | Should atlas pins be visible to players in a player view, or GM-only at first? | GM-only first |
| Q5 | Should the editor be reachable outside a campaign (world-level battlemaps for the library)? | Yes |
| Q6 | Import existing `.wonderdraft_map` files (you have a backup map in `%APPDATA%`)? | Phase 9, best effort |
