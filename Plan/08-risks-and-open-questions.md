# 08 · Risks and open questions

[← Plan index](README.md)

> The top priority across every risk: **the app runs smoothly, without crashes or lag.**
> When a feature and smoothness conflict, smoothness wins and the feature waits.

## Risks and the decisions made

| # | Risk | Your decision | What the plan does now |
|---|---|---|---|
| R1 | Wonderdraft EULA | Go ahead; in-house use | Extract and use all the art. Art is git-ignored only because of its size. No rule about the DB backup. |
| R2 | No battlemap-scale art in Wonderdraft | Use, in order: **1 community Wonderdraft-format packs → 2 your own PNG packs → 3 generated floor textures** | A priority resolver plus browser sort ([05 §4.3](05-data-model-and-integration.md#43-where-art-comes-from-in-your-priority-order-r2)) |
| R3 | GPU memory and power at 8K | **8K is the default.** Use the PC's GPU (ask the first time) and its hardware like a desktop app. | WebGPU-first, a consent dialog with hardware profiles, workers sized to the CPU, heavy jobs on the local backend, optional Electron shell ([04 §2](04-engine-and-architecture.md#2-using-the-pcs-hardware-r3)) |
| R4 | Undo and memory growth | Optimise so it never lags or crashes | Memory Governor with degrade steps, undo spill to disk (OPFS), crash journal, context-loss rebuild ([04 §4.2](04-engine-and-architecture.md#42-tile-cache-and-the-memory-governor), [§6](04-engine-and-architecture.md#6-stability-and-smoothness-charter)) |
| R5 | 8K on the Konva play map | **Upgrade from Konva** | The play map moves to the same Pixi engine with tiled 8K backgrounds; Konva is removed after parity ([04 §5](04-engine-and-architecture.md#5-the-play-map-moves-to-pixi-r5)) |
| R6 | Wonderdraft formats are harder than expected | Take the time to sort it out properly | Its own phase (0A): md5 verify, a decoder per format, quarantine + report, contact sheets for your review, a fallback ladder ([05 §4.1](05-data-model-and-integration.md#41-steps)) |
| R7 | Scope | Accepted | Phased roadmap with usable checkpoints |
| R8 | Two tabs editing one project | OK | `revision` + `If-Match`, 409 dialog |
| R9 | Many fonts (MSDF generation cost) | OK | On-demand MSDF atlases, cached in IndexedDB |

## Risks that remain, and how they're watched

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| N1 | **Play-map migration regresses a live-session feature** | Medium | A bad session | Konva stays selectable (`?renderer=konva`) until the parity list and e2e flows pass and you've run one real session on Pixi; only then is Konva deleted |
| N2 | WebGPU driver bugs on some GPUs | Low–Medium | Glitches or crashes | Automatic WebGL2 fallback; a "Force WebGL2" switch in Settings > Performance; `device.lost` → rebuild (S4) |
| N3 | Browser memory limits even with good hardware | Medium at 16K | Tab crash | Big bitmaps never live in the tab (backend stitching); the desktop shell raises limits; 16K stays experimental |
| N4 | The desktop shell drifts from the web build | Low | Two behaviours | The shell only wraps the same `dist/`; shell-only features are gated by a capability check and each has a browser fallback |
| N5 | Community packs vary in quality and format | Medium | Odd-looking assets | The importer validates (size, alpha, blank check) and quarantines like the WD pipeline; review before they appear in the browser |
| N6 | Phase sizes grow with the Pixi play-map work | High | Longer to the first editor release | Accepted on purpose: P comes first because it makes every session smoother (M1). The editor's first mode (atlas) follows. |
| N7 | The automation bridge is a way into the app | Low | Unwanted edits | Off by default, 127.0.0.1 only, per-session token, every command logged and undoable, no file access outside project and asset folders |
| N8 | `.wonderdraft_map` format is undocumented | Medium | Partial imports | Researched in 0A against your own backup map; the import report lists anything it couldn't map; the original file is kept |

## Open questions

| # | Question | Status |
|---|---|---|
| Q1 | Which track first? | ✅ **Atlas first**, then battlemap |
| Q2 | Battlemap art source | ✅ Community WD packs → your PNGs → generated |
| Q3 | Send-to-map resolution | ✅ **8K default** (the tile pyramid makes it cheap) |
| Q4 | Atlas pins visible to players? | ✅ **Yes, visible by default**, with a GM-only switch per pin and per group |
| Q5 | Editor reachable outside a campaign? | ✅ Yes: world-level projects and straight-to-library battlemaps |
| Q6 | Import existing `.wonderdraft_map` files? | ✅ Yes, in Phase 8 (atlas track); format researched in 0A |
| Q7 | Play-map migration (Phase P) right after Phase 1? | ✅ Yes: **0 → 1 → P** is the first milestone (smoother sessions first) |
| Q8 | Desktop shell early? | ✅ Yes, Phase 1b right after P, **with an AI automation bridge** so an AI can drive the app ([04 §2.3](04-engine-and-architecture.md#23-ai-automation-bridge)) |

No questions are open. New ones will be added here as phases reveal them.
