# 11 · Atlas editor and Atlas page: calm UI redesign

[← Plan index](README.md) · checklist ID **UI** (sub-steps UI0-UI9) · planned 2026-11-30 · **decisions answered 2026-11-30 ([§8](#8-decisions))** · nothing built yet

> **The problem, in the DM's words:** "The whole screen is cluttered and overwhelming, mainly the
> editor's top bar." This plan regroups every control around what a DM actually does: build a world
> map between sessions, then show it at the table. The goal is a screen that is calm at rest,
> where everything is still easy to find, and that stays fast.

**This plan replaces [06 §1 "Screen layout"](06-editor-ux.md#1-screen-layout-desktop--1280-px-wide)**
for atlas maps. Battlemaps keep 06 §1 until their own pass; see [§3.12](#312-battlemaps-and-the-player-view-not-blocked).
06's U1-U12 interaction standards stay as they are, and this plan uses them as its acceptance tests.

**Clickable prototype:** [`Plan/mockups/11-ui-redesign.html`](mockups/11-ui-redesign.html), with
light and dark themes and static dummy data. It is published privately at
**https://claude.ai/artifact/3oVH7Cf4tvgYRUb74DgSQX**. This file is the single source of truth: if the
prototype and this file disagree, this file wins, and the prototype contains no decision that isn't
recorded here.

**Proposed screenshots:** `Plan/screenshots/ui-proposed/` has 26 WebP images of the prototype at 1600×900
and 0.6 (editor at rest, empty map, labels with a selection, Layers, Style, territory edit, asset
browser, globe, players preview, palette picker, every chat state, the Atlas page, and dark mode).
Re-render them with `node Plan/mockups/render-11.mjs`. Each prototype view also has its own link
anchor, for example `#chat-plan`, `#atlas` or `#style`.

**Before screenshots:** `Plan/screenshots/ui-before/` (1600×900, UI scale 0.6, WebP), made by
`e2e/tests/flows/ui-audit.spec.ts` (it writes PNGs; convert them with `node Plan/mockups/webp.mjs <dir>`). That spec is skipped unless `UI_AUDIT_DIR` is set; re-run it after
each phase to get the matching "after" shots.

**After screenshots:** `Plan/screenshots/ui-after/` is the same set as it stands now, re-made at
the end of each session, with `controls.json` and **`targets.json`** (the measured targets)
beside them:

```powershell
cd e2e
$env:UI_AUDIT_DIR='<repo>/Plan/screenshots/ui-after'; $env:UI_AUDIT_ASSERT='T1,T7'
npx playwright test --project=flows tests/flows/ui-audit.spec.ts
cd ..; node Plan/mockups/webp.mjs Plan/screenshots/ui-after
```

Assert only the targets whose phase has landed (`UI_AUDIT_ASSERT=1` once they all have).

---

## Sessions: read only this to know what to run next

**Not one session: 9 sessions, plus 1 only if needed.** Each takes roughly **3-7 hours** of
wall-clock time, mostly agents working and the gates running (the full e2e perf gate alone is about
25 minutes). Total: about **40-55 hours** of running time, spread over as many days as you like.

**Run them all with one command** (the user's call, 2026-11-30: unattended, no stops between sessions):

```powershell
./scripts/run-plan.ps1            # runs every unfinished row in order, each as a fresh Claude Code session
./scripts/run-plan.ps1 -DryRun    # shows what would run
```

- **Each row runs as a new session.** The runner starts each row as a fresh headless Claude Code
  session (`claude -p "Run Plan/11-ui-redesign.md Session N." --dangerously-skip-permissions`).
- **It moves on when the row says so.** It goes to the next row when the session sets its own Status
  to ✅. It waits out Claude usage limits on its own, and keeps the PC awake.
- **It stops and says why** (console, `logs/plan-runner/`) when:
  - a row says "needs you";
  - a session fails twice;
  - you create `logs/plan-runner/STOP`, or press Ctrl+C.
- **Session 10 runs only if an earlier row lists leftovers.** Session 9 runs too (you chose to run all
  nine).
- **Status cell format** (the runner reads it):
  - `✅ YYYY-MM-DD`, or `✅ YYYY-MM-DD (leftovers: …)`;
  - `🟡 needs you: <reason>`;
  - `⏭ skipped`.
- **By hand, if you prefer:** start a new session, paste the row's prompt, and wait for its ✅.

Status: ⬜ not started · 🟡 in progress · ✅ done · ⏭ skipped

| # | Status | Start when | Paste this | What it does | Time | Done when |
|---|---|---|---|---|---|---|
| **1** | ✅ 2026-11-30 (leftovers: the Publish menu's auto-publish-on-leave toggle, which needs a setting that does not exist yet; a clickable "Performance mode" warning with Restore quality) | done | *Run Plan/11-ui-redesign.md Session 1.* | **UI0 + UI1.** Theme tokens and layout constants. The calm top bar (8 controls: Map ▾ + View ▾, History popover, Publish split button). The view cluster on the map. The progress-card stack, so the publish card never covers the minimap. Trimmed status bar with Ctrl+K and ? buttons. Menu key hints read from the keymap. **Done:** 7 controls and no chips at rest (was 12 + 3), T4 closed too - the first-run card generates a continent in one click. Choices: a split button's ▾ counts with its button (§3.7's own rule, marked `data-split-of`); the title still renames on click, the ▾ is its menu; `view-menu-chat-layout` is a disabled placeholder until UI8. Measured in `Plan/screenshots/ui-after/targets.json`: T1 7/≤8 ✅, T1-chips 0 ✅, T7 and T7-publish 0 ✅; T2 53 and T3 83 are UI2's | 4-6 h | The top bar shows 8 controls at rest; zoom, grid, minimap, Flat/Globe and the players eye sit on the map; the flows that used the old buttons pass |
| **2** | ✅ 2026-11-30 | done | *Run Plan/11-ui-redesign.md Session 2.* | **UI2.** The right panel becomes tabs Tool · Layers · Style. Each tool shows ≤ 6 essentials plus More. The layer chip ("▣ Symbols ▾"). Selection cards. Look and Grid move into Style. Rail refinements: 12 groups, the Landmass wizard in the Land strip, Paint down to 6 tools. New maps open on Land. Store v3. **Done:** measured in `Plan/screenshots/ui-after/targets.json` - T2 53 → **7** (≤ 16) ✅ and T3 83 → **35** (≤ 46) ✅, with T1 7 and T7 0 still passing; every rail tool shows ≤ 6 controls (a new e2e walks all 34). Choices: essentials are a context so one "More" can span several components (extras open in place); the select tool's selection card keeps its own More; tabs unmount rather than hide; picking a tool brings the Tool tab forward; theme tiles stay swatches, not rendered thumbnails; grid *visibility* stayed in the view cluster (T8); "dock width" was not built - D6 chose fixed tabs. Fixed on the way: the v3 `merge` reached a `const` below the store, and the ReferenceError during persist's automatic hydration lost the whole record, consent included | 5-7 h | Every rail tool shows ≤ 6 controls at rest; the explore spec passes; perf is unchanged |
| **3** | ✅ 2026-11-30 | done | *Run Plan/11-ui-redesign.md Session 3.* | **UI3.** Layers: keyboard navigation (`role=tree`, roving tabindex), right-click menu, calm rows, and the active layer's details in a card under the list. The material list, with removing or moving a material from the middle - the painted weights go with it, in one undo step. **Sea depth bands**, controls and drawing, off the coast distance field (no new raster). ED9a 1 and 13, ED3a 4 and AU5 closed. Choices: a group's collapsed state is component state, not `doc.groups[].collapsed` (a view toggle must not be an undo step); `depthBands` is a 0..1 STRENGTH with 0 = off, so the switch is the on/off and the DM can still tune it; "Select everything on this layer" works on stamps layers and says why elsewhere (Session 5 owns cross-layer selection); "Duplicate layer" is present but disabled, as §3.11 says; the Tool tab keeps the compact material swatch grid (the row list would eat one of the brush's six essentials). New e2e `editor-layers-keyboard.spec.ts` (2 tests) plus depth-band pixels in `editor-look` and the slot renumber in `editor-phase3` | 3-5 h | Arrow keys, Space and F2 work in the Layers tab; the sea shows depth bands; you can remove a middle material |
| **4** | ✅ 2026-11-30 | done | *Run Plan/11-ui-redesign.md Session 4.* | **UI4, part 1.** Click inside a territory to edit it (live area). Double-click a label to edit it from any tool. Trace images get handles. A tip-shaped cursor for custom brushes and a density cursor for scatter. "Substituted" badges on Wonderdraft imports. **Done:** all five, closing ED5a 6, ED6a 5 + 7, ED9a 4, ED4a 8 and ED8a 4. The label rule is ONE pure function run by `CanvasInput` before the tool sees the press, and a tool mid-draft keeps its double-click through the new `Tool.midDraft`. Choices: a trace keeps ONE uniform `scale` (there is no rx / ry on the item), so every handle scales it evenly and the picture can never be squashed - W13's "Shift = keep aspect" is moot, and Shift stays free; a locked trace still selects with the trace tool (the Lock switch has to stay reachable) but draws no handles, which is what "you can draw over it" actually needs since no other tool picks traces; "Replace…" arms the asset browser's next pick rather than opening a second picker; the territory's live area re-renders one small component a frame, not the panel. New e2e `editor-cursors.spec.ts` plus assertions in editor-territory, editor-labels, editor-grid (trace) and editor-wd-import; new unit suites tipContour, scatterCursor, substitutes, labelDoubleClick and the trace handles (1,734 unit tests). Audit targets unchanged: T1 7, T2 7, T3 35, T7 0 | 4-6 h | Each item has a passing flow; goldens are unchanged |
| **5** | ✅ 2026-12-01 | done | *Run Plan/11-ui-redesign.md Session 5.* | **UI4, part 2.** Select across layers, and snap guides (Alt turns them off). **Re-edit a river** after placing it (`doc.rivers`). **Done:** all three, closing ED3a 5 and the multi-layer / guide half of ED4a 7. A selection keeps ids PER LAYER and every action applies per layer in ONE undo step (`Editor.editObjectsAcross` / `beginObjectStrokeOn`); guides are a pure, unit-tested module and the overlay draws every line at the winning delta. Choices: "All layers" defaults ON on atlas maps and OFF on battlemaps; a locked layer anywhere refuses the whole set rather than half-moving it; a group may span layers (one group id, `withGroups` scans the other stamps layers only when something picked is grouped); guide candidates come from two STRIPS across the map, not a box round the selection (sharing an x means the other town is elsewhere in y), capped at 600 a drag; a guide wins its axis over the grid. `doc.rivers` is a plain optional array, NOT a `VectorCollection` (rivers live on a raster layer and are never drawn as vectors), omitted when empty so older maps stay raster-only; a laid river is NOT auto-selected (the preview clearing is what says "that one is down"); the card's button is "Re-roll", since re-drawing with nothing changed would do nothing; a detail map does not inherit river records (its freshwater is a resample, not a re-run); a canvas resize / crop carries them. Known loss, stated in the card: freshwater painted by hand under a river's old course does not come back. Fixed on the way: `Editor.track()` - an action that opens its own history group must be inside `idle()` / `undo()`'s wait, or undo is simply refused while the group is open. New e2e `editor-guides.spec.ts` plus river re-edit in editor-river and the cross-layer card in editor-select; new unit suites guides, riverEdit and riverPick (1,786 unit tests). Audit targets unchanged: T1 7, T2 7, T3 35, T7 0 | 4-6 h | You can move trees and towns on two layers together with guides, and drag a river's mouth to re-draw it |
| **6** | ✅ 2026-12-01 | done | *Run Plan/11-ui-redesign.md Session 6.* | **UI5 + UI6.** Asset browser: a Filters popover, "Mine" with rename / anchor / category / delete, and pack (.zip) upload. Command palette pickers (layer / theme / floor / use selection / pick on map), confirms, keys for any command. The **tour rewritten** for the new layout, with its first-open e2e. **Done:** all of it, closing ED9a 2, ED9a 11's tour half and ED4a 9's upload half (over three attempts - the runner restarted twice; the last one added the e2e and ran the gates). `POST /editor-assets/upload-pack` unpacks a zip with the folder drop's category guess (shared `packUpload.cases.json`, vitest + pytest), refusing unsafe paths and zip bombs. Pickers are detected by argument name + schema and may hold sentinels (`$selection`, `$active`, `$floor`) resolved when the command runs; "Pick on the map…" is `core/tools/mapPick.ts`, consulted by CanvasInput before the tool. A command declares `confirm` in the registry and the palette asks inside its own dialog (layer delete, snapshot restore, reset all keys); the bridge never asks. Choices: a key is assigned with **Ctrl+Enter on a palette row** (or the form's "Assign a key") and stores FROZEN arguments as `cmd.<name>`, sentinels kept, so "the selection" means the selection when pressed; deleting an upload still placed on a map only hides it from the library and keeps its image; the tour's targets are constants in `tourTargets.ts` with a unit test that scans each named component, so a renamed testid fails a test instead of silently skipping a step. New e2e: `editor-tour.spec.ts` (4 tests), the zip + Mine test in editor-assets, the picker / confirm / command-key test in editor-ux (its old tour test now expects the 8 steps); new unit suites palettePickers, libraryActions, assetCommands, editorTour (1,840 unit tests, backend 251). catalogue.perf passes. Audit targets unchanged: T1 7, T2 7, T3 35, T7 0 | 4-6 h | Every document-changing command can be run from Ctrl+K; the new tour's 8 steps all point at real things |
| **7** | ✅ 2026-12-01 | done | *Run Plan/11-ui-redesign.md Session 7.* | **UI7 + UI8.** Atlas page: the full-width map, one GM/Players eye, Edit map ▾, the "New map" tile, card menus (Rename / Duplicate / Save as template / Delete), Present (fullscreen). **Map chat "coming soon"** in all three layouts, and the **Activity log**, which works. **Done** (over two attempts - the first was cut off with its work saved as WIP; the second verified, fixed and shipped it): the Atlas page is a full-bleed hero with the header overlaid (`AtlasHeroChrome`), one GM / Players eye, Edit map ▾, Present, and `AtlasMapCards` with a ⋮ menu, the "changed since publish" dot (`edited_since_publish` on `/atlas/worlds/{id}`) and the "New map" tile - closing ED9a 9; `ChatDock` opens in the panel (a Chat tab), beside the map or full screen (Ctrl+J, ✦ with a "soon" badge, View ▾, the chat's ⋯, the first-run card's chat line) with a working composer (attach + roles + scope, send disabled with a tooltip) and the static sample tagged Example; the Activity tab is real - a per-editor ring buffer written by `CommandRegistry.runBatch` - closing ED1ba 5. Choices: a batch that opens a map (`project.create`) is logged on that map, since the registry follows an editor opened mid-batch; keymap actions picked in the palette (e.g. Grid on / off) are not automation batches and are not logged; the palette's read-only picker queries pass `log: false`. Fixed on the way: the dock's tab indicator used `su(2)`, which rounds to 1 at the 0.6 scale and MUI read as 100 % (a solid orange block hid the selected tab's label); the chat-mock flow used a non-existent `editor-rail` testid, an ambiguous tooltip locator and the grid toggle (a keymap action) as its palette run. ui-audit gained shots 24-27 (chat panel / beside / full + Activity / card menu). Gates: 1,855 unit tests, tsc, oxlint 0 errors, build, pytest 251, smoke 34, the 88 editor + atlas flows (13 failed during a network-suspend window and all passed on re-run), perf 30/30, ui-audit with every target asserted (T1 8 of ≤ 8 - the ✦ Map chat joined the top bar as planned -, T2 7, T3 36, T7 0) | 4-6 h | The Atlas page matches W25-W27; the chat opens as a panel tab, beside the map and full screen; Activity lists real automation batches |
| **8** | ✅ 2026-12-01 | done | *Run Plan/11-ui-redesign.md Session 8.* | **UI9: the map chat goes live** (options 1 + 3). The backend drives your Claude Code through the Claude Agent SDK. Claude proposes plans; WorldWatcher tools do the heavy work (sketch → land, region outlines, names, stamps). Preview, take back step by step, Keep. **Done** (over two attempts - the first was cut off by a PC restart with its work saved as WIP; the second confirmed the SDK points live, fixed, verified and shipped it): `/ws/map-chat/{project}` runs one `claude -p` turn per message, restricted to WorldWatcher's six tools (`propose_plan`, `editor_query`, `sketch_to_land`, `reference_to_regions`, `place_names`, `pick_assets`) through a stdlib stdio MCP server; conversations resume per map (`map_chat_sessions`, alembic `e4c9a1f7b2d8`); the plan card previews step by step, and untick / re-roll / edit arguments / Keep up to here rewind and replay locally (no tokens); Keep is one undo step or one per step; Stop aborts `runBatch`; history source `chat`; Settings › Map chat shows the setup / sign-in / usage-limit states; new commands `land.fromImage`, `view.screenshot`, `doc.query`. **§5.10's three SDK points, confirmed live on this PC (2026-12-01, one Haiku turn):** a base64 image in the stream-json user message is read; `system/init` lists only the six `mcp__ww__*` tools; sign-in comes from `claude auth status` and limits from `rate_limit_event` (`allowed_warning` is not a limit). Choices: the backend speaks the CLI's stream-json protocol directly instead of importing the Python Agent SDK (that needs Python 3.10+, the backend venv is 3.9) - same protocol the SDK wraps; `ANTHROPIC_API_KEY` is stripped from the child so the DM's Claude account is used (D16). Fixed on the way: the plan-step tooltips were interactive and covered the re-roll confirm that opens under its button (the flow timed out on it; now `disableInteractive`). Gates: 1,895 unit tests, tsc, oxlint 0 errors, build, pytest 263, smoke 34, the 89 editor + atlas flows (4 asset-browser tests failed under parallel load and passed on re-run), `editor-chat.spec.ts` 3/3 repeats with the recorded plan, ui-audit with every target asserted (T1 8, T2 7, T3 36, T7 0); live chat shots in `Plan/screenshots/ui-chat-live/` | 5-7 h | You describe a map in the chat, see a plan, preview it, untick a step and keep the rest, and it's one undo step. CI tests use a recorded plan, so they spend no tokens |
| **9** | ✅ 2026-12-01 | done | *Run Plan/11-ui-redesign.md Session 9.* | **UI10: Claude writes its own generators** (opt-in per chat, every command asked first, scratch folder only). "Save as a generator". **Done:** the dock's ⋯ "Advanced: let Claude write generators" (off by default) stores `{generators, allowPython}` on the chat (`map_chat_sessions.options`, alembic `f2b7d4a9c1e6`; WS `set_options` / `options`); with it on Claude gets `write_file` + `run_script` (only in `--allowedTools` and the MCP list while on), and every run is asked in the chat first - Allow / Deny / "Allow python in this chat" (`permission` answered through `query_result`); a deny, 5 min of silence or Stop means the process never starts. Scripts run in the chat's `work/` folder under an audit-hook sandbox (`sandbox.py` + `sandbox_boot.py`: writes and reads in its folder only, no sockets / processes / ctypes, scrubbed env, timeout kills the tree); their PNGs are copied to `masks/` and come back as `land.fromImage` / new `elevation.fromImage` / new `colour.fromImage` plan steps you can untick or re-roll; run cards show status, output and thumbnails. "Save as a generator" keeps the script under `Server/data/map_generators/<slug>/` (REST, listed with delete in Settings › Map chat) and `run_generator` runs it without asking, in the same sandbox. Choices: only `python <file>.py` can run (no shell); writing a script file is not asked (it does nothing), running it is; saved generators are global (like templates) and run without asking since the DM kept them; numpy / cv2 / Pillow are imported before the hook (their imports need ctypes) and cv2's file functions are wrapped, because its C++ I/O raises no audit event; the sandbox is honestly in-process, not an OS jail - checklist UI10a records the hardening (Job Object / restricted token); "Saved as" on a run card is per tab. Also removed the first-run card's stale "coming soon" next to Map chat. Gates: 1,907 unit tests, tsc, oxlint 0 errors, build, pytest 287 (was 263; `test_map_chat_generators.py` - writes / reads outside, network, subprocess all blocked; a denied run never starts; replay `generator_turn.jsonl` end to end), smoke 34, the 93 editor + atlas flows (5 unrelated ones failed under parallel load and passed on re-run) incl. the new `editor-chat-generators.spec.ts`, ui-audit with every target asserted (T1 8, T2 7, T3 36, T7 0); shots in `Plan/screenshots/ui-generators/` | 3-4 h | A script's output arrives as a plan step you can untick; a denied command never runs |
| **10** | ✅ 2026-12-01 | done | *Run Plan/11-ui-redesign.md Session 10.* | Closes the leftovers the earlier sessions listed. Doesn't widen scope. **Done:** Session 1's two leftovers were the only ones (rows 2-9 list none). (1) Publish ▾ ends with a **"Publish when I leave"** switch on atlas maps (`output-publish-on-leave`, `useEditorUiStore.publishOnLeave`, store v3 additive, a record from before it loads as ON - the old behaviour); off, the leave blocker stands down and `usePublisher.leave` goes straight away. (2) The status bar's governor warning is a button (`status-governor`, `data-step`) opening the reason, what the step does to the map and **Restore quality** (`MemoryGovernor.restore`). Choices: the switch is ON by default (publishing on the way out was unconditional, so a DM who never opens the menu sees no change) and is a per-PC preference like the rest of the editor UI store, not a per-map setting; it is a switch inside the menu, so the menu stays open and shows the flip; Restore holds off steps 1-2 (slow frames, a full GPU cache) for one minute but never step 3 - a full heap or a failed allocation is the crash guard, and the popover says so; the popover is anchored by position because the warning disappears the moment quality is back. New automation `quality.restore` and `debug.allocationFailure` (how the e2e reaches step 3 without filling the GPU). Gates: 1,912 unit tests (new: `MemoryGovernor.restore` x5, the legacy-record check that an older store loads with publish-on-leave ON), tsc, oxlint 0 errors (11 warnings), build, smoke 34, the 92 editor + atlas flows (4 failed under parallel load - atlas-globe, editor-automation, editor-atlas-usability, editor-wd-import - and all 4 passed alone) incl. the new `editor-session-leftovers.spec.ts` (2 tests) and editor-publish's leave test with the switch at its default, ui-audit with every target asserted (T1 8, T2 7, T3 36, T7 0) plus a new shot 28 (the performance warning's popover; 12b shows the switch). No server change, so no pytest | 1-3 h | No leftovers remain |

**What every session does** (so the prompt can stay one line):
0. **Runs unattended:** asks nothing, picks sensible defaults and notes them in its row. It writes
   "🟡 needs you" only for something only the user can do.
1. Read this table, its session section below and the phase sections it names (§9 UIn). Then read
   CLAUDE.md.
2. Use parallel agents where the parts don't touch the same files.
3. Keep existing `data-testid`s; update the e2e flows that use the ones it moves (listed per phase).
4. Run the gates:
   - `cd Client; npm test`, `npx tsc -b`, `npx oxlint src`, `npm run build`;
   - backend pytest when the server changed;
   - `cd e2e; npm run smoke`, plus the editor and atlas `npm run flows` specs;
   - `npm run perf` in Sessions 1, 2 and 7.
5. Take "after" screenshots with `ui-audit.spec.ts` (`UI_AUDIT_DIR`), converted to WebP with
   `node Plan/mockups/webp.mjs`.
6. Update `checklist.txt` (✅ with a one-line DONE note on the items it closes), CLAUDE.md (an "Editor
   chrome (UI)" section, grown each session), Plan/07's UI row, and this table's row.
7. Commit and push to main.

**Session steps:**

- **Session 1:** [UI0](#ui0--groundwork-s), then [UI1](#ui1--calm-top-bar-view-cluster-status-bar-m).
- **Session 2:** [UI2](#ui2--inspector-with-tabs-l).
- **Session 3:** [UI3](#ui3--layers-materials-relief-and-depth-m).
- **Session 4:** [UI4](#ui4--canvas-interactions-xl):
  - territory editing;
  - label double-click from any tool;
  - trace handles;
  - tip and density cursors;
  - substitution badges.
- **Session 5:** [UI4](#ui4--canvas-interactions-xl): selection across layers + snap guides; river
  re-edit.
- **Session 6:** [UI5](#ui5--asset-browser-m), then [UI6](#ui6--palette-keys-tour-m).
- **Session 7:** [UI7](#ui7--atlas-page-m), then [UI8](#ui8--map-chat-coming-soon--activity-m).
- **Session 8:** [UI9](#ui9--map-chat-goes-live-1--3-l). It needs Claude Code installed and signed in.
  It first confirms the three SDK points in §5.10 (images, sign-in / usage-limit errors, restricting
  tools).
- **Session 9:** [UI10](#ui10--claudes-own-generators-opt-in-option-4-m-low-priority).
- **Session 10:** the leftovers listed in rows 1-9.

---

## Contents

0. [The plan in one table](#0-the-plan-in-one-table)
1. [Audit](#1-audit)
2. [Users, jobs and targets](#2-users-jobs-and-targets)
3. [Design](#3-design): information architecture, layout, top bar, inspector, rail, canvas, status bar, states, globe, publish, themes, keyboard
4. [Wireframes](#4-wireframes), screen by screen
5. [The map chat (flagship)](#5-the-map-chat-flagship)
6. [Component spec](#6-component-spec)
7. [Checklist coverage](#7-checklist-coverage)
8. [Decisions D1-D19](#8-decisions)
9. [Implementation phases](#9-implementation-phases)
10. [Risks](#10-risks)

---

## 0. The plan in one table

| Phase | What changes for the DM | Size | Needs |
|---|---|---|---|
| UI0 | Nothing visible. Adds tokens, layout constants, the before/after screenshot spec, and a testid map | S | – |
| UI1 | **Calm top bar**: 15 items at rest go down to 8. A Map menu and a View menu. Zoom, grid, minimap, globe and player preview move to a view cluster on the canvas. Status bar tidied | M | D1-D4 |
| UI2 | **Inspector with three tabs** (Tool · Layers · Style). Each tool's panel shows essentials first. Look and Grid move into Style | L | D5-D7 |
| UI3 | Layers: keyboard navigation, right-click menu, material list with removal. **Sea depth bands** (controls and drawing) in Style | M | D8 |
| UI4 | Canvas interactions: territory editing, double-click-to-edit labels from any tool, trace handles, tip and density cursors, substitution badges, **selection across layers + snap guides** (D11 a) | XL | D9-D11 |
| UI5 | Asset browser tidy-up, plus rename, anchor and pack upload for your own stamps | M | – |
| UI6 | Command palette pickers, keys for any command, a tour rewritten for the new layout plus its e2e | M | D12 |
| UI7 | **Atlas page**: full-bleed hero viewer, calmer header, card actions (Duplicate, Save as template, Rename, Delete) | M | D13-D14 |
| UI8 | **Map chat, the "coming soon" version**: the dock, a sample conversation, and a working **Activity** log (the automation log) | M | D15-D18 |
| UI9 | **Map chat goes live** (1 + 3): Claude Code on this PC proposes plans; WorldWatcher tools (sketch → land, names, stamps); step-by-step take-back | L | D16, D20 |
| UI10 | Opt-in: Claude writes its own generators (option 4), low priority | M | D21 |
| later | Painted sea depth; the battlemap pass | – | own plan |

Sizes follow [07](07-roadmap.md): S ≈ 1 session, M ≈ 2-3, L ≈ 4-6. Every phase keeps the gates in
[§9](#9-implementation-phases).

---

## 1. Audit

Measured on main at `77c0916`, on an atlas map at 1600×900 and UI scale 0.6 (so su(48) = 29 px),
light theme. The control inventory comes from the code: every component under
`components/editor/` that the chrome renders, cross-checked against the DOM dump in
`Plan/screenshots/ui-before/controls.json`.

### 1.1 Counts

| Region | At rest today | Notes |
|---|---|---|
| **Top bar** | **12 controls + 3 status chips = 15** | Back, Title, *Atlas* chip, Map ▾, View ▾, Undo, Redo, *Save* chip, Snapshots, Detail map ▾, *Publish* chip, Publish, Export, Export ▾, ?. A globe map adds Flat/Globe (+2), an Unexplored layer adds Preview as players (+1), a detail map adds a breadcrumb, and a Wonderdraft import adds a WD chip |
| Menus behind the top bar | **20** items (22 on a detail map) | Map 14 · View 3 · Export 2 · Detail 1-3. Snapshots is a separate popover |
| **Rail** | **15** buttons | 13 categories plus Asset browser plus Landmass wizard |
| **Right panel** | **53 visible + 3 clipped** (measured, mid-work map, Select tool) | Tool options ≈ 5, Look header 2, Grid header 1, Layers + 1, then **up to 6 icon buttons per layer row** (eye, lock, GM-only, up, down, delete) × 8 rows. A fresh map with the default brush is ≈ 25-30. The panel is 180 px wide at 0.6 |
| Status bar | 7 items, all display only | Size · cursor/zoom · governor · undo steps · crash recovery · layer · tool. In dark mode the text is very low contrast |
| Floating | minimap, first-run card, publish card, snackbar, globe panel | The publish card **overlaps the minimap** (bottom right) |
| Context menus | 9 | object, path, shape, light, territory, overlay, label, wall, pin. **There is no layer menu**, although the tour promises one |
| Dialogs | ≈ 25 | – |

**On-screen total at rest (measured, `controls.json`): 12 + 15 + 53 = 80 interactive controls,
plus 3 status chips.** The target is ≤ 45, see [§2.3](#23-targets).

### 1.2 Inventory

Frequency means how often a DM uses the control while building one map: **H** = every few
minutes, **M** = a few times per map, **L** = once per map or rarer.

| Control (today) | Where | Freq. | Duplicates | Verdict |
|---|---|---|---|---|
| Back | top bar | M | – | **stays** |
| Breadcrumb (detail maps) | top bar | L | Detail ▾ › Open parent | stays, merged into the title |
| Title / rename | top bar | L | – | **stays** (the rename moves into the title's menu) |
| "Atlas"/"Battlemap" chip | top bar | never (display) | – | **goes**; the mode shows as the title's subtitle |
| Map ▾ (14 items) | top bar | L | grid, measure, trace and unexplored also live elsewhere | **stays**, regrouped, takes in View, Export, Detail and Snapshots |
| View ▾ (3 items) | top bar | L | Tab, Ctrl+0, minimap ✕ | goes; merged into the Map menu and the view cluster |
| Flat / Globe | top bar | M | Alt+G, "Open flat view here" | moves to the view cluster |
| Preview as players | top bar | M | Map menu, unexplored tool switch | moves to the view cluster (one place) |
| Undo / Redo | top bar | H | keys, palette | **stay**, and gain a History popover |
| Save chip | top bar | glance | – | goes into the title line as text plus a dot |
| Snapshots | top bar | L | – | moves to the History popover and the Map menu |
| Lighting (battlemap) | top bar | M | layer row | moves to the view cluster on battlemaps |
| WD import chip | top bar | L | – | moves to the Map menu ("Import report") plus per-stamp badges |
| Detail map ▾ | top bar | L | – | moves to the Map menu plus the selection context |
| Publish chip | top bar | glance | – | goes into the Publish button (a dot) |
| Publish | top bar | M | Ctrl+Shift+E, leaving | **stays** (split button) |
| Export + Export ▾ | top bar | L | Ctrl+E, palette | moves into the Publish split menu |
| ? (help) | top bar | L | `?`, palette | moves to the status bar, next to Ctrl+K |
| 13 rail categories | rail | H | hotkeys | **stay**, refined to 12 ([§3.5](#35-rail-and-tool-strip-refine)) |
| Asset browser | rail | M | A, Choose stamps… | stays |
| Landmass wizard | rail | L | Ctrl+G, empty card | moves into the Land tool strip plus the empty card |
| Tool strip | panel | H | rail | stays, at the top of the Tool tab |
| Generic sliders | panel | H | `[` `]` | stay |
| "On layer: X" caption | panel | glance | – | becomes a **layer chip** with a picker |
| Look panel (collapsed, ~40 fields open) | panel | L | Theme manager | moves to the **Style** tab |
| Grid panel (collapsed, ~11 fields open) | panel | L | Map › Show grid, `#` | moves to the **Style** tab; visibility goes to the view cluster |
| Layers | panel | M | – | moves to the **Layers** tab |
| Status: size, cursor, zoom | status | glance | – | stay |
| Status: layer · tool | status | glance | the panel header | goes (shown in the inspector) |
| Status: undo steps | status | never | – | goes into the History popover |
| Minimap | canvas | M | View menu | stays, toggled from the view cluster |

### 1.3 The worst offenders

1. **The top bar mixes five jobs in one row**: navigation, file operations, history, view state and
   output. Fifteen items compete, and three of them are status chips that look like buttons.
   Export appears there twice (Export and its ▾) next to Publish, which is the action a DM actually
   wants.
2. **View state is split between the top bar, a View menu, the Map menu, keys and the canvas.** The
   grid can be toggled from five places, and "Preview as players" from three.
3. **The right panel stacks four blocks that scroll as one.** Look and Grid sit as collapsed headers
   between the tool options and the layers. When they are opened they push the layers off screen
   (Look is about 40 fields at 60% of the height).
4. **Tool panels show everything at once.** Labels have about 25 controls, cartography about 35
   across sub-modes, and a selection about 40. There are no "essentials first".
5. **Promises the UI doesn't keep.** The tour says "right-click a layer" (there is no layer menu)
   and "the Map menu has snapshots and themes" (it has neither). The menus hard-code key hints, so
   remapped keys show stale hints. The publish card covers the minimap.
6. **Duplicates without a home.** Measure lives in the Map menu, in the Pan & zoom category and on M.
   Trace lives in the Map menu twice and in Cartography. The unexplored actions are in the Map menu
   and in the tool panel.
7. **Small first-run mismatches.**
   - A new map opens on the Paint category with the land brush active (header "PAINT", "On layer:
     Land").
   - The Map menu offers "Make globe-ready… Already 2:1" on a flat 8192×4096 map.
   - The Select tool's help is a six-line paragraph in a 180 px column.
   - Layer-row icons make the panel a grid of 12 px glyphs. With the Symbols category open, the stamp
     options push the layer list below the fold.
8. **The Atlas page is a padded document with a map in it**, not a map with a frame. The viewer sits
   inside the shell's padded, scrolling main area. Card ⋮ menus have three items: no Duplicate,
   Template, Rename or Delete.

### 1.4 What already works (keep it)

- Typed layers, the rail by category with a tool strip (AU7), a category returning to its last tool,
  and tools that say why they did nothing (AU).
- The first-run "This map is all sea" card (AU4).
- Every chrome size goes through `su()`. The canvas is never scaled.
- Context menus on every item type, the command palette over the whole automation registry, and
  remappable keys with clash swapping.
- The Atlas viewer: the legend with place search, pin cards, Flat/Globe, and the players preview.

---

## 2. Users, jobs and targets

### 2.1 The user

One DM, on a 1600×900 laptop (sometimes with a second screen at the table), at UI scale 0.6, with a
mouse and keyboard. They know Wonderdraft and Inkarnate by reputation. They build between sessions in
bursts of 20-60 minutes and show the result at the table on the Atlas page. They are not a
cartographer: they want a **good map quickly** and then **specific places that link to their notes**.

### 2.2 Core journeys

| # | Journey | Today (clicks / steps) | After |
|---|---|---|---|
| J1 | **New continent from nothing to a labelled map**: new map → land → mountains and forests → rivers → kingdoms → names → compass → publish | 3 clicks to the first land (card → wizard → Generate); about 9 panel hunts | **1 click** to the first land (card "Generate a continent" with defaults; "Options…" is the second path). Every step is in the rail in journey order. Or one chat message ([§5](#5-the-map-chat-flagship)) |
| J2 | **Add a town and link its article**: stamp a town → label it → pin it → link the article | 4 tools, the pin picker | Same tools. The pin's link card works as a single "Place and link" ([§3.4](#34-inspector-three-tabs)). The label's Name button rolls a town name. Right-click on the stamp › "Pin and link here…" |
| J3 | **Publish and show the players**: publish → open the Atlas → preview as players → globe at the table | Publish button + chip; Atlas page; toggle | Publish split button with a dot. "View on the Atlas" in the publish toast. On the Atlas page the full-bleed viewer and a single "Players / GM" switch |
| J4 | **Reveal what the party explored after a session** | Map menu or the rail → Unexplored tool → brush → preview | Rail › Unexplored. Preview from the view cluster's eye. "Reveal territory…" from the territory's right-click |
| J5 | **Restyle the map**: theme, coast, sea depth | Look panel, collapsed between the tool options and the layers | **Style** tab: theme tiles first, then one section per subject (Coast · Water and depth · Land and relief · Finish · Grid) |
| J6 | **Describe the map I want** (flagship) | – | ✦ Map chat, [§5](#5-the-map-chat-flagship) |

### 2.3 Targets

Each target is measured by `ui-audit.spec.ts` (DOM counts) and the flows unless the row says
otherwise.

| # | Target | Today | Goal |
|---|---|---|---|
| T1 | Interactive top-bar controls at rest (atlas, flat, top level) | 12 + 3 chips | **≤ 8, no chips** (D1 b) — **✅ 7 and 0 after UI1** |
| T2 | Inspector controls at rest (the mid-work map from `ui-audit.spec.ts`, any tab) | 53 (+3 clipped) | **≤ 16** — **✅ 7 after UI2**: the tabs mean one panel's controls are on screen, not four (3 tabs + the tool strip + the layer chip + Box/Lasso). The calm layer rows are UI3's and will matter on the Layers tab |
| T3 | Total on-screen controls at rest | 80 + 3 chips | **≤ 46** (top 8 + rail 13 + inspector 16 + view cluster 7 + status 2) — 83 after UI1 (the total went *up* first, because view state moved onto the canvas and the status bar gained Ctrl+K and `?`); **✅ 35 after UI2** (top 7 + rail 13 + inspector 7 + status 2 + cluster 6) |
| T4 | Clicks from a new map to the first land | 3 | **1** — **✅ after UI1** ("Generate a continent" on the first-run card) |
| T5 | Every action reachable in ≤ 2 clicks from rest, **or** by name in Ctrl+K | palette hides ≈ 60 id-taking commands | **100%** of document-changing commands in the palette (pickers, [§3.11](#311-keyboard-and-the-command-palette)) |
| T6 | Every control shows its current key; remapped keys show everywhere | menus hard-code hints | **0 hard-coded hints** (unit test over the keymap) — **✅ after UI1** (`components/editor/menuKeys.test.ts`) |
| T7 | Floating chrome never overlaps | publish card × minimap | **0 overlaps** (the e2e checks bounding boxes) — **✅ after UI1**, by construction: one flex column (`EditorCanvasChrome`) |
| T8 | One home per view state (grid, globe, players preview, minimap, lighting) | 2-5 places each | **1 visible control each** (plus key and palette) — **✅ after UI1**: the view cluster, with the View menu as the by-name copy |
| T9 | Tour steps all present on atlas maps; first-open auto start tested | 12 steps, 3 stale, no e2e | **8 steps, all real, e2e** |
| T10 | No perf regression | – | `npm run perf` budgets unchanged; editor open time ±5%; chrome renders at most once per frame (CLAUDE.md "Writes inside a stroke don't emit") |
| T11 | Contrast | – | Chrome text ≥ 4.5:1 and icons ≥ 3:1 in both themes |

---

## 3. Design

### 3.1 Principles

1. **Map first.** The canvas is the product. Chrome recedes: quiet surfaces, one accent colour
   (amber) used only for the active thing and the one primary action on screen.
2. **One home per thing.** Each control has exactly one visible place. Keys and Ctrl+K are the
   alternate routes, never a second button.
3. **Where it acts, it lives.** View state goes on the canvas (view cluster). Item properties go in
   the inspector. File and map operations go in the Map menu. Output goes in the Publish button.
4. **Essentials first.** Every panel shows the 3-6 controls a DM touches most. The rest sit behind
   one remembered "More" disclosure.
5. **The order of the journey is the order on screen.** The rail goes land → relief → water → paint →
   symbols → paths → regions → labels → cartography → pins → unexplored, which is how a map gets built.
6. **Nothing silent, nothing lying.** Tools say why (AU). Hints come from the keymap. The tour
   points only at things that exist.
7. **Same speed.** No new per-frame React writes. Panels that mount heavy content (Style, Chat)
   lazy-load.

### 3.2 Information architecture

```
Editor
├─ Top bar ........ where am I · map operations · history · AI · output
│   ├─ ← Back
│   ├─ Title  (breadcrumb ▸ map name · "Atlas map · Saved")  ▾ title menu: Rename, Open parent
│   ├─ Map ▾  Map · Detail maps · Unexplored · Reference · Import/Export
│   ├─ View ▾ Side panels · Minimap · Fit · Grid · Flat/Globe · Preview as players · Map chat layout
│   ├─ ↶ ↷ (▾ History: steps + snapshots)
│   ├─ ✦ Map chat
│   └─ Publish ▾ (Publish · View on the Atlas · Export image… · Export options… · Print tiles…)
├─ Rail ........... 12 tool categories in journey order + Asset browser
├─ Canvas
│   ├─ first-run card / notices
│   ├─ view cluster (bottom right): zoom − % + · fit · grid · minimap · Flat|Globe · 👁 GM|Players
│   ├─ minimap (above the cluster)
│   └─ progress cards (publish/export) stack above the minimap, never over it
├─ Map chat .... one of three layouts (D15): inspector tab (default) · column su(420) · full screen
├─ Inspector (su(320)) — tabs
│   ├─ Tool   — tool strip · tool name · layer chip · essentials · More ▸ · selection properties
│   ├─ Layers — groups · rows · active-layer details · + Add
│   ├─ Style  — theme tiles · Coast · Water & depth · Land · Freshwater · Finish · Grid · Theme manager…
│   └─ Chat   — the map chat, when its layout is "In the panel" (the panel widens to su(420))
└─ Status bar ..... size/scale · cursor · zoom ··· warnings ··· Ctrl+K Search · ? Keys
```

**The Map menu, regrouped** (every non-view item lives here once; `Export ▾` is gone; view items have their own View menu, D1 b):

| Section | Items |
|---|---|
| Map | Rename… · Duplicate… · Save as template… · Snapshots… · Canvas size… · Crop… · Make globe-ready… |
| Detail maps | Detail map from selection… · Re-pull terrain from parent · Open parent map |
| Unexplored | Hide everything · Reveal everything · Reveal selection (the tool and the preview are on the rail and the view cluster) |
| Reference | Trace image… (opens the Trace tool with a picker) |
| Import / export | Import report (Wonderdraft maps only) · Export image… · Print tiles… |

Items that can't apply are **hidden, not disabled**, when the reason is permanent for this map. For example, "Make globe-ready" is hidden on a map that is already 2:1, and the detail-map parent items are hidden on top-level maps. Items that could apply after an action stay **disabled with the reason** (U6), such as "Reveal selection (draw a lasso first)".

**The View menu** (D1 = b keeps it; D3 = a still holds for everything else, which stays in the one Map menu):

| Section | Items |
|---|---|
| Panels | Side panels (Tab) · Minimap |
| Map | Fit to window (Ctrl+0) · Show grid (#) · Flat / Globe (Alt+G, globe maps only) · Preview as players |
| Map chat | Show chat as: In the panel (default) · Beside the map · Full screen |

Each map item also has its button in the view cluster or a key. The menu is where they can be found
by name, and where the chat layout is chosen.

Measure moves to the **Cartography** category (it was in Pan & zoom and the Map menu).
"Trace image options" goes away because selecting a trace shows its options.

### 3.3 Layout

```
┌ top bar  su(48) ─────────────────────────────────────────────────────────────────────────────────┐
├rail┬──────────────────────────── canvas ─────────────────────────────┬ chat? ┬ inspector su(320) ┤
│su52│                                                                 │su(420)│ Tool|Layers|Style │
│    │                                              minimap su(240)    │       │                   │
│    │                                     view cluster  su(36) high   │       │                   │
├────┴─────────────────────────────────────────────────────────────────┴───────┴───────────────────┤
└ status bar su(28) ───────────────────────────────────────────────────────────────────────────────┘
```

At 1600×900 and 0.6: top bar 29 px, rail 31 px, inspector 192 px, status 17 px. **The canvas is
1377 × 854 px**. With the map chat open it is 1317 px wide in the default "In the panel" layout (the panel widens by su(100)) and 1125 px with the chat beside the map. Today the canvas is 1389 × 854. The inspector grows
from su(300) to su(320) so a 7-tool strip fits on one row (D6).

`Tab` hides the rail, inspector and map chat. The top bar, status bar and view cluster stay, so
there is always a way back (AU's rule: every panel that can close can reopen from the screen).

### 3.4 Inspector: three tabs

The current stacked panel is replaced by `EditorInspector`: a tab row at su(36) and three tabs, plus a fourth, **Chat**, while the map chat is open in its default "In the panel" layout (D15). Each
tab scrolls on its own. The choice of tab is remembered per mode (`useEditorUiStore`, persist
version 3; version-2 records load with `tab: 'tool'`).

**Tool tab: contextual properties**

1. **Tool strip** (as AU7 built it): the active category's tools, su(36) buttons, one row with up to
   7 tools.
2. **Header line**: the tool name and key (`Texture brush  B`), and on the right the **layer chip**
   `▣ Ground colour ▾`. The chip names the layer the tool will write to and opens a picker of layers
   the tool can write to, plus "New … layer". This replaces both the generic caption "On layer: X" and
   the "Layer: …" item in the status bar (fixes **ED5a 8**: the path tool says "On: Roads ▾").
3. **Essentials**: at most 6 controls per tool, chosen per tool in a new
   `editor/core/tools/toolEssentials.ts` (pure data, unit test: every tool has an entry with ≤ 6
   ids). Size, Strength, Hardness are essentials for brushes; Text, Preset, Font, Size, Colour and
   Curve for labels. [§6](#6-component-spec) lists them all.
4. **More ▸**: one disclosure with the rest, opened or closed per tool (remembered).
5. **Selection** (when there is one): when the select tool, or a tool that selects its own kind
   (label, path, territory, pin, shape, trace), has a selection, a **Selection** card opens *above*
   the essentials. It shows the count (`3 labels`), the common properties, and an action row (order,
   duplicate, delete). This is the old ObjectPropertiesPanel, restructured with the same
   essentials/More rule: Position, Rotation, Scale and Colour are visible; HSV, outline and shadow
   are under More.
6. **Tool actions** at the bottom of the card. Destructive ones are text buttons, never filled:
   lasso Fill/Erase/Cut/Copy/Paste/Mirror become one compact icon row plus a ⋯ menu.

**Layers tab**

The groups and rows are as today, but **calmer**:

- At rest a row shows only the eye, the name and the count. Lock, GM-only, up/down and delete
  appear on hover or keyboard focus, and are always in the right-click menu.
- A locked or GM-only layer keeps a small permanent badge (🔒 / GM), so state is never hidden.

New:

- the active layer's details (opacity, blend, materials, pin group colour/glyph) open in a card under
  the list instead of inside the row;
- keyboard navigation and a right-click menu (ED9a 13, [§3.11](#311-keyboard-and-the-command-palette));
- `+ Add layer` stays in the header. Pin groups move into the same menu's "Pin group" submenu.

**Style tab** (the old Look and Grid panels)

1. **Theme tiles**: the 9 themes as thumbnails (2 columns), the current one ringed. "Theme manager…"
   is a text button under them.
2. **Sections** (accordions, one open at a time, remembered):
   - **Coast**: style, distance, colour, glow, outline.
   - **Water & depth**: water texture, hue/saturation/value, stain, plus **Depth bands (AU5)**.
   - **Land**: ground texture/colour/scale. The **elevation display** (contours, interval, index
     lines, hill shade, height tint) stays in the Elevation tool (D8 = b), under its More.
   - **Freshwater**: colours, width, glow.
   - **Finish**: vignette, grade, paper.
   - **Grid**: type, size, line, colour, opacity, offset, above objects, include in exports.
     Visibility is the view cluster's `#`.
3. "Reset to <theme>" is at the bottom.

**Depth bands (AU5, sea side)**, in Water & depth:

```
 Depth bands        [● on ]
 Bands      ▭▭▭▭▭▭▭▭  4          (1-8)
 Spacing    ▭▭▭▭▭▭▭  120 px      (distance between band edges, from the coast)
 Style      (● Soft steps) (○ Lines) (○ Both)
 Colours    [shallow ■]→[deep ■]   from theme ↺
 Follow painted depth   [○ off]   (greyed: "needs depth painting - later")
```

The bands are derived from the **distance field the coast already uses** (signed world px, + = sea),
so v1 needs **no new raster**: a shader pass in `terrain.ts` steps the sea colour at multiples of
Spacing. Painted depth (negative elevation in the same R8 `elevation` layer, or its own layer) is a
later data change, flagged in [§7](#7-checklist-coverage). The Elevation tool's strip gains no new
tool in v1.

### 3.5 Rail and tool strip (refine)

AU7's design stays. Refinements:

| Change | Why |
|---|---|
| **The Pan & zoom category goes.** Pan = Space or the middle button (unchanged); zoom = wheel and the view cluster; the **zoom tool (Z)** and **Measure (M)** move to Cartography (measure) and the palette (zoom). The keys are unchanged | It was a category of things nobody picks from a rail |
| The order follows the journey, with thin dividers into three bands: **Shape the world** (Land · Elevation · Water) · **Dress it** (Paint · Symbols · Paths · Regions) · **Name and share it** (Labels · Cartography · Pins · Unexplored). Select stays first | Principle 5 |
| **The Landmass wizard leaves the rail.** It is the first item of the Land strip (as a ✦ action button, not a tool), on the first-run card, under Ctrl+G and in the palette | It is an action, not a mode |
| **Paint hides the legacy R8 brush/eraser on atlas maps** (they stay reachable by B/E on an old R8 layer, and on battlemaps). Paint goes from 8 tools to 6 | Fits one row. D7 |
| The Asset browser stays at the bottom of the rail and is highlighted while open | AU2 |
| Rail tooltips: name, key, one line, and the category's tools with keys (unchanged) | – |

That makes **12 categories + 1 = 13 rail buttons** (was 15). Rail labels stay as tooltips only (D5).

### 3.6 Canvas chrome

**View cluster** (`EditorViewCluster`, bottom right, inset su(12), glass surface): one row of su(32)
buttons in groups:

```
 ╭─────────────────────────────────────────────────────────────────────────╮
 │  −  125%  +  │ ⤢ │  #  ▣  │ ◐ Flat ◑ Globe │ 👁 GM ▾                   │
 ╰─────────────────────────────────────────────────────────────────────────╯
   zoom          fit  grid minimap  globe maps only  eye: GM / Players
```

- Clicking `125%` opens fit / 50% / 100% / 200%.
- `#` toggles the grid; right-click (or long-press) opens Style › Grid.
- `▣` toggles the minimap.
- Flat/Globe appears on globe maps only (Alt+G).
- The **eye** shows "GM" or "Players". It sets the players preview (unexplored blackout, GM-only
  layers hidden). While it is on, it turns amber and a thin amber frame goes around the canvas, so
  the preview can't be forgotten.
- On battlemaps the cluster adds a **Lighting** toggle ([§3.12](#312-battlemaps-and-the-player-view-not-blocked)).

**Minimap**: su(240) long edge (was su(320)), directly above the cluster. **Progress cards**
(publish, export, print, chat apply) stack above the minimap in one column (`EditorToasts`), so
they never overlap it (T7).

**First-run card** (AU4, refined), atlas:

```
 ╭────────────────────────────────────────────────────────────────────╮
 │  This map is all sea. Start with land:                             │
 │  [✦ Generate a continent]   [Options…]   [Paint land by hand  B]   │
 │  ─────────────────────────────── or ────────────────────────────── │
 │  ✦ Describe your world…                         Map chat · soon    │
 │  Space+drag pans · wheel zooms · ? shows every key                 │
 ╰────────────────────────────────────────────────────────────────────╯
```

- "Generate a continent" runs `landmass.generate` with a fresh seed and the defaults, as **one
  click** (T4).
- "Options…" opens the wizard.
- The chat line opens the map chat (disabled with "soon" until UI-later).

**Notices** (`editor.notify`) keep the snackbar, but it moves to the **bottom centre of the canvas**
instead of the window, so it never sits over the inspector.

### 3.7 Top bar

```
┌───────────────────────────────────────────────────────────────────────────────────────────────────┐
│ ←  Eboron ▸ Northern Reaches ▾      Map ▾  View ▾              ↶ ↷ ▾    ✦ Map chat    ● Publish ▾ │
│    Atlas map · Saved 4 s ago                                                                      │
└───────────────────────────────────────────────────────────────────────────────────────────────────┘
  1   2                                  3      3b                 4         5              6
```

1. **Back** ("Back to the Atlas"), publishing first if needed (unchanged behaviour).
2. **Title block**:
   - Line 1 is the breadcrumb (detail maps only) and the map name. The name opens a small menu:
     Rename… · Open parent map · Copy link.
   - Line 2 is a quiet subtitle: mode · save state. "Unsaved changes", "Saving…" and "Changed in
     another tab" turn amber or red with a tooltip. Line 2 uses su(11) text, so the bar's height is
     unchanged.
   - `data-testid="save-status"` moves here, with the same `data-status`.
3. **Map ▾**: every map operation ([§3.2](#32-information-architecture)). **3b. View ▾**: view items and the chat layout (D1 = b).
4. **Undo / Redo** plus a small ▾ that opens **History**: the last 30 named steps (click one to
   rewind to it), then Snapshots (Take snapshot · the list · "All snapshots…"), then
   "N steps · k on disk". Snapshots moves here because a snapshot is history the DM names.
5. **✦ Map chat**: opens or closes the map chat in its current layout (Ctrl+J). Until the chat is wired it carries a small
   "soon" badge and opens the sample conversation ([§5.9](#59-coming-soon-treatment-this-phase)).
6. **Publish** split button:
   - The main part publishes (Ctrl+Shift+E). A coloured dot shows the state: grey "not published",
     amber "changed since publish", green "published". The tooltip spells it out, and while
     publishing the label becomes "Publishing 3/5".
   - ▾ opens: View on the Atlas · Export image (Ctrl+E) · Export options… · Print tiles… ·
     Publish settings (the auto-publish on leave toggle).
   - On a battlemap the main part is **Send to map** and the menu adds "Save to library".

**Eight controls at rest** (Back, Title, Map, View, Undo, Redo, Map chat, Publish; the two ▾ are part
of their buttons; D1 = b). That meets T1. The `?` and the palette go to the status bar ([§3.8](#38-status-bar)).

### 3.8 Status bar

```
 8192 × 4096 · 1 px = 0.21 mi   x 2210  y 980 · zoom 125%          ⚠ Performance mode      ⌕ Ctrl+K   ? Keys
```

- Left (display): size and scale, then cursor and zoom (the rAF readout, unchanged).
- Middle: warnings **only when they happen**: "Performance mode" (the governor, clickable for the
  reason and "Restore quality"), "Crash recovery off".
- Right: **⌕ Search commands Ctrl+K** (opens the palette) and **? Keys** (the shortcut sheet; `data-testid="editor-help"` moves here).
- Goes away: "Layer · tool" (now the inspector header) and "N undo steps" (now the History popover).

### 3.9 Empty, loading and error states

| State | Today | After |
|---|---|---|
| Opening a project | spinner | Skeleton chrome (rail, inspector tabs and top bar in place, disabled), the canvas as the theme's sea colour, and "Opening Northern Reaches…" with progress for 8K tile loads (U8) |
| Graphics not ready | Export disabled with a tooltip | The same in the Publish menu items |
| All sea (atlas) | card | card as [§3.6](#36-canvas-chrome) |
| Empty layer list group | hidden | hidden (unchanged) |
| Empty Style section | – | n/a |
| Tool needs land / a layer | notice (AU) | the notice also names the action, e.g. "Freshwater only shows on land. **Generate a continent**" (as a button in the toast) |
| Save failing | chip "Not saved - retrying" | the title subtitle turns red, with the same text, plus a toast once |
| Conflict | dialog | dialog (unchanged) |
| Context lost | toast | toast (unchanged) |
| Chat offline / not configured | – | [§5.8](#58-states) |

### 3.10 Globe vs flat, and publish

- **Globe**: the Flat|Globe switch moves to the view cluster. `GlobeControls` (compass, zoom, home,
  graticule, lighting, readouts) merges into the same cluster area while the globe shows: the globe
  options appear as a second row above the cluster, and the readouts move to the status bar's cursor
  slot ("Centred 12°N 40°E · cursor 3°S 51°E"). That makes one control area instead of two floating
  panels. Rail categories that don't work on the globe are dimmed (unchanged), with the reason in the
  tooltip.
- **Publish**: the split button with its state dot ([§3.7](#37-top-bar)). Progress is a card in the
  toast stack with the steps (GM render · player render · upload · pyramid), Cancel, and "View on the
  Atlas" when done. Auto-publish on leave is unchanged, with its toggle under Publish ▾.

### 3.11 Keyboard and the command palette

**Unchanged:** every hotkey (D9 changes none). The rules are the same: one resolver, per mode, and
clashes offer a swap.

**Layer panel keyboard (ED9a 13, U12).** The Layers tab is a `role=tree`:

| Key | Action |
|---|---|
| ↑ / ↓ | move focus between rows (group headers included) |
| ← / → | collapse / expand a group, or go to its parent |
| Enter | make the focused layer active |
| Space | show / hide |
| L | lock / unlock |
| G | GM-only toggle (atlas) |
| F2 | rename |
| Alt+↑ / Alt+↓ | move the layer within its group |
| Del | delete (with confirm; land and freshwater refuse) |
| Shift+F10 or the Menu key | open the context menu |
| Alt+1…8 | jump to group 1…8 (06 §2) |

**Layer context menu (U10)**: Rename (F2) · Show only this layer (Alt+click on the eye) · Show all ·
Lock (L) · GM-only (G) · Move up / Move down · Select everything on this layer (stamps, labels and
vector layers) · Duplicate layer (paint layers; later) · Delete (Del).

**Command palette (ED9a 2).** The palette gains **picker fields**, so the ≈ 60 id-taking commands
show:

| Arg kind (detected by name + schema) | Picker |
|---|---|
| `layerId`, `layer`, `group` | Layer picker: the layers whose kind the command accepts, the active one first |
| `themeId` (`theme.set` enum) | Theme tiles |
| `floorId` | Floor picker |
| `id` / `ids` of a vector or object kind (`label.*`, `path.*`, `territory.*`, `pin.*`, `shape.*`, `overlay.*`, `trace.*`, `light.*`, `wall.*`) | **"Use the selection"** (the default when one is selected) or **"Pick on the map…"** (the palette hides, the cursor becomes a picker for that kind, Esc returns) |
| snapshot `id` | Snapshot list |
| `factionId`, `link` | The existing `EntityPicker` |

Commands whose arguments are geometry (`points`, `polygon`) stay hidden: they are drawing, not
commands. This takes the palette to **100% of document-changing commands except geometry**, which is
T5's definition.

**Reset all keys** from the palette (`hotkey.reset` with no `command`) becomes a two-step palette
row: "Reset all hotkeys" → "This resets N custom keys. Reset / Cancel" inside the palette (the same
confirm as the `?` sheet). Implemented by a `confirm` field on the registry command
(`{ confirm: (args, ed) => string | null }`). Generic, so `layer.delete` and `snapshot.restore` use it
too.

**Keys for any command (ED9a 2).** Every palette row that runs directly or through a form gets
"Assign key…" (right-click, or Ctrl+Enter on the row). The binding id is `cmd.<name>` and its args
are frozen from the form. They are listed in the `?` sheet under "Commands" with the same clash
rules. Needs `editorBindings` to accept `cmd.*` ids plus a persisted args map (`useEditorUiStore`
v3).

### 3.12 Battlemaps and the player view (not blocked)

Nothing here is atlas-only by construction:

- **Top bar on battlemaps**: Publish ▾ becomes **Send to map ▾** (Send · Save to library · Export
  image… · Universal VTT export/import…). The title subtitle says "Battlemap · Floor 2 of 3".
- **View cluster on battlemaps** adds 💡 Lighting and drops Globe. The eye becomes "GM / Players"
  using `playerFloor` (secret doors as walls, GM lights hidden).
- **Floors**: the floor switcher stays atop the Layers tab.
- **Rail on battlemaps**: Select | Floor (Paint · Symbols · Paths · Regions) | Walls & doors ·
  Lights & filters | Labels · Cartography, using the same band rule.
- **Player view (PV)**: the Atlas page's "Players / GM" switch and the viewer's toolbar slot are
  designed so a logged-in player sees the same viewer *without* the switch, Edit or card menus
  (role-gated), with nothing moved.

### 3.13 Light, dark and tokens

The design uses the existing theme. These are the proposed token **additions** (D4). There are no
new hues; they only consolidate values that are hard-coded today:

| Token | Light | Dark | Replaces |
|---|---|---|---|
| `editor.chrome` (top bar, rail, inspector, status) | `#fbf8f2` | `#1c1a23` | `background.paper` in the editor (a step off the canvas so the map reads as the brightest or darkest thing) |
| `editor.chromeBorder` | `rgba(60,58,74,.14)` | `rgba(255,255,255,.08)` | divider |
| `editor.glass` (view cluster, first-run card, globe options) | `rgba(251,248,242,.86)` + blur 8 | `rgba(28,26,35,.82)` + blur 8 | the ad-hoc dark pills |
| `atlas.desk` / `atlas.deskGlow` | `#cbc1ad` / `#ddd4c2` | `#15120e` / `#2a241c` | hard-coded in AtlasPage + AtlasViewer. **The editor's canvas surround uses the same desk** (today it is a dark navy in both themes, which makes the light theme look like two apps) |
| `atlas.parchment` (placeholders) | `#e6dcc6` | `#221c14` | hard-coded in AtlasCard / EmptyAtlas |
| `typography.display` | Palatino Linotype, Book Antiqua, Palatino, Georgia, serif | same | `ATLAS_DISPLAY_FONT` in PinPreviewCard |

Sizes are all `su()`; the constants are in [§6](#6-component-spec). Amber stays the only accent:
selected tool, active tab underline, primary button, the preview frame and the chat's ✦. The chat
uses no second hue (avoiding the stock purple "AI" look).

---

## 4. Wireframes

Numbered callouts are explained under each frame. Sizes are at UI scale 0.6, 1600×900.

### W1 · Editor at rest (after)

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────┐
│ ←  Northern Reaches ▾        Map ▾  View ▾                        ↶ ↷ ▾   ✦ Map chat   ● Publish ▾ │①
│    Atlas map · Saved 4 s ago                                                                       │
├──┬───────────────────────────────────────────────────────────────────────────┬─────────────────────┤
│↖ │                                                                           │ Tool  Layers  Style │②
│──│                                                                           │─────────────────────│
│⛰ │                       ~ ~ the Sundering Sea ~ ~                           │ SYMBOLS             │
│◭ │            .-~~~-.                                                        │ [S][T][⬚][⌫]        │③
│💧│        .-~~       ~-._    ▲▲ the Greyspine ▲▲                             │ Stamp  S  ▣ Symbols▾│④
│──│       (   ♣♣♣  ●Harrowmere    ~-.                                         │ Choose stamps…      │
│🖌│        \  ♣♣♣♣        ▲▲▲        )                                        │ Size     ▭▭▭▭  1.0  │⑤
│🌲│         `-._   KINGDOM OF ALDER  /                                        │ Rotation ▭▭▭   rand │
│〰│             ~-.____.-~~~-.__.-~                                           │ Scatter  ○ off      │
│⬠ │                                                                           │ More ▸              │⑥
│──│                                                       ┌──────────┐        │                     │
│T │                                                       │ minimap  │        │                     │
│🧭│                                                       └──────────┘        │                     │
│📍│                                  ╭ − 125% + │⤢│ # ▣ │ 👁 GM ▾ ╮           │                     │⑦
│▒ │                                  ╰──────────────────────────────╯         │                     │
│──│                                                                           │                     │
│▦ │                                                                           │                     │
├──┴───────────────────────────────────────────────────────────────────────────┴─────────────────────┤
│ 8192 × 4096 · 1 px = 0.21 mi   x 2210 y 980 · 125%                           ⌕ Ctrl+K    ? Keys    │⑧
└────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

1. Top bar, 8 controls ([§3.7](#37-top-bar)). The save state is a subtitle, not a chip.
2. Inspector tabs. Tool is active (amber underline).
3. Tool strip for the active category (Symbols: stamp, scatter, area fill, object eraser).
4. Tool name + key, and the layer chip (`▣ Symbols ▾`) with a layer picker.
5. Essentials (≤ 6).
6. "More ▸", remembered per tool.
7. View cluster: zoom, fit, grid, minimap, eye (and Flat/Globe on globe maps).
8. Status bar: size, cursor, zoom; palette and keys on the right.

Rail (left, top to bottom): Select │ Land · Elevation · Water │ Paint · Symbols · Paths · Regions │
Labels · Cartography · Pins · Unexplored │ Asset browser.

### W2 · Top bar, before → after

```
BEFORE (15 items, 1600 px, 0.6)
┌────────────────────────────────────────────────────────────────────────────────────────────────────┐
│← Northern Reaches✎ [Atlas] Map▾ View▾       [Flat|Globe] [👁 Preview as players] ↶ ↷ (Saved 4 s ago)│
│   [Snapshots] [Detail map▾] (Unpublished changes) [Publish] [⤓ Export][▾] (?)                      │
└────────────────────────────────────────────────────────────────────────────────────────────────────┘
 (at 1600 px it fits on one row only because the chips truncate; shown wrapped here for legibility)

AFTER (8, D1 b)
┌────────────────────────────────────────────────────────────────────────────────────────────────────┐
│ ←  Northern Reaches ▾        Map ▾  View ▾                        ↶ ↷ ▾   ✦ Map chat   ● Publish ▾ │
│    Atlas map · Saved 4 s ago                                                                       │
└────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

| Before | After |
|---|---|
| Atlas chip | title subtitle |
| View ▾ | stays (D1 b); gains Flat/Globe, Preview as players and the chat layout |
| Flat/Globe | view cluster |
| Preview as players | view cluster eye |
| Save chip | title subtitle |
| Snapshots | History ▾ + Map menu |
| Detail map ▾ | Map menu › Detail maps |
| Publish chip | dot on Publish |
| Export + ▾ | Publish ▾ |
| ? | status bar |

### W3 · Map menu

```
 Map ▾
 ┌──────────────────────────────────────────┐
 │ MAP                                      │
 │   Rename…                                │
 │   Duplicate…                             │
 │   Save as template…                      │
 │   Snapshots…                    Ctrl+Alt+S│
 │   Canvas size…           8192 × 4096 px  │
 │   Crop…                                  │
 │   Make globe-ready…                      │
 │ DETAIL MAPS                              │
 │   Detail map from selection…             │
 │   Open parent map   (detail maps only)   │
 │   Re-pull terrain from parent (〃)       │
 │ UNEXPLORED                               │
 │   Hide everything                        │
 │   Reveal everything                      │
 │   Reveal selection        (needs lasso)  │
 │ REFERENCE                                │
 │   Trace image…                           │
 │ IMPORT / EXPORT                          │
 │   Export image…                  Ctrl+E  │
 │   Print tiles…                           │
 │   Import report       (WD imports only)  │
 └──────────────────────────────────────────┘
```

```
 View ▾ (D1 b)
 ┌──────────────────────────────────────────┐
 │ PANELS                                   │
 │   Side panels                       Tab  │
 │   Minimap                          ✓     │
 │ MAP                                      │
 │   Fit to window                  Ctrl+0  │
 │   Show grid                          #   │
 │   Flat / Globe                   Alt+G   │
 │   Preview as players                     │
 │ MAP CHAT                                 │
 │   Show chat as  ● In the panel           │
 │                 ○ Beside the map         │
 │                 ○ Full screen            │
 └──────────────────────────────────────────┘
```

The key hints come from the keymap (T6). Section headings are su(11) overline text. The menu is
long, but it is the *only* menu, and every item is also in Ctrl+K. The "Snapshots…" key is new (D9:
the only new default key).

### W4 · Tool tab: Labels tool with a label selected

```
┌ Tool  Layers  Style ─────────────┐
│ LABELS                           │
│ [X][⬚]                           │ ①
│ Label  X           ▣ Places ▾    │
│ ╭ SELECTION · 1 label ─────────╮ │ ②
│ │ Text   [Harrowmere         ] │ │
│ │ Preset [City            ▾] ↺ │ │
│ │ ↶ order ▾  ⧉  🗑             │ │
│ ╰──────────────────────────────╯ │
│ Font    [IM Fell English    ▾]   │ ③
│ Size    ▭▭▭▭▭▭▭  42 px           │
│ Colour  ■ #2b2118                │
│ Curve   ▭▭▭▭|▭▭▭  0.15           │
│ [🎲 Name: town ▾]                │ ④
│ More ▸  (spacing, outline, glow, │ ⑤
│          shadow, align, rotation,│
│          fit to path, presets…)  │
└──────────────────────────────────┘
```

1. Strip: Label, Box.
2. Selection card: present only while something is selected; the label text edits in place.
3. Essentials: Font, Size, Colour, Curve (Text and Preset are in the selection card while one is
   selected, otherwise in the essentials).
4. The name generator, kind from the preset.
5. More.

### W5 · Layers tab with the context menu

```
┌ Tool  Layers  Style ─────────────┐
│ LAYERS                     [+ ▾] │
│ ▾ OVERLAY                        │
│   👁 🔓    Pins · Cities   (12)  │
│   👁 🔓 GM Pins · Secrets   (3)  │
│ ▾ LABELS                         │
│ ▶ 👁 🔓    Places          (41)  │ ← focused row (focus ring), active (amber bar)
│ ▾ OBJECTS                        │  ┌──────────────────────────────┐
│   👁 🔓    Symbols        (812)  │  │ Rename                    F2 │
│ ▾ REGIONS                        │  │ Show only this layer         │
│   👁 🔓    Kingdoms         (4)  │  │ Show all layers              │
│ ▾ TERRAIN                        │  │ Lock                       L │
│   👁 🔒    Land                  │  │ GM-only                    G │
│   👁 🔓    Ground colour         │  │ Move up               Alt+↑ │
│ ▾ WATER                          │  │ Move down             Alt+↓ │
│   👁 🔓    Freshwater            │  │ Select all on this layer     │
│ ─────────────────────────────────│  │ ──────────────────────────── │
│ PLACES (labels layer)            │  │ Delete layer             Del │
│  Opacity ▭▭▭▭▭▭▭▭ 100%           │  └──────────────────────────────┘
│  Blend   [Normal ▾]              │
└──────────────────────────────────┘
```

The active layer's details are in a card under the list. For a texture layer, that card is the
**material list**:

```
│ GRASS & ROCK (texture layer)       │
│  ≡ ■ Meadow grass        ⋯         │  ⋯ → Replace… · Remove material · Move up/down
│  ≡ ■ Scree               ⋯         │
│  ≡ ■ Basalt              ⋯         │
│  + Add material (3 of 16)          │
```

"Remove material" from the middle of the list is **ED3a 4**. The UI is here, but it needs the data
change in [§7](#7-checklist-coverage).

### W6 · Style tab

```
┌ Tool  Layers  Style ─────────────┐
│ THEME                            │
│ ┌──────┐┌──────┐                 │
│ │Advent││Paper │  … 9 tiles      │ ①
│ └──────┘└──────┘                 │
│ Theme manager…   Reset to Paper  │
│ ▸ Coast                          │ ②
│ ▾ Water & depth                  │
│   Texture [Inked waves ▾]        │
│   Hue/Sat/Val ▭▭ ▭▭ ▭▭           │
│   Depth bands  [● on]            │ ③
│   Bands ▭▭▭▭ 4   Spacing ▭▭ 120  │
│   Style (Soft steps)(Lines)(Both)│
│   Shallow ■ → Deep ■   ↺ theme   │
│ ▸ Land                           │ ④
│ ▸ Freshwater                     │
│ ▸ Finish                         │
│ ▸ Grid                           │ ⑤
└──────────────────────────────────┘
```

1. Theme thumbnails, rendered once per theme (a 160 px `renderRegion` of the current map with that
   theme's look, cached by look hash). If it isn't cached, show the swatch tile until idle.
2. Accordions, one open at a time.
3. Sea depth bands (AU5). v1 uses the distance field.
4. Land holds the ground look only. Contours, hill shade and height tint stay in the Elevation tool (D8 b).
5. Grid; visibility is in the view cluster.

### W7 · Asset browser (drawer)

```
                                       ┌ Assets ─────────────────────── 3 picked ✕ ┐┌ inspector
                                       │ ⌕ Search stamps…              [Filters ▾] ││
                                       │ Style: (● Ink · house) (Painted) (All)    ││
                                       │ Suggested: forest · mountain · town · ruin││
                                       │ [All] [★] [Recent] [Mine]      ▫ ▫▫ ▫▫▫   ││
                                       │ ┌───┐┌───┐┌───┐┌───┐┌───┐┌───┐            ││
                                       │ │ ▲ ││ ♣ ││ ⌂ ││ ♜ ││ ✶ ││ ⛫ │            ││
                                       │ └───┘└───┘└───┘└───┘└───┘└───┘            ││
                                       │  …                                        ││
                                       │ Upload ▾ (files · folder · pack .zip)     ││
                                       └───────────────────────────────────────────┘│
```

- The drawer slides out from the inspector's left edge (it was free-floating over the canvas at
  su(540); the width stays su(540)).
- Source / Category / Pack / Set / Tags collapse into **Filters ▾** (a popover with the same facets
  and counts), so the header goes from 6 rows to 4.
- **Mine** = your uploads. A tile's ⋯ there offers **Rename… · Set anchor… · Category… · Delete**
  (ED4a 9). "Set anchor…" opens a small dialog: the image on a checkerboard, a 9-point grid, and
  click-to-place.
- **Upload ▾ › Pack (.zip)** (ED4a 9) unpacks server-side with the same category guess as a folder
  upload.

### W8 · View cluster, globe on

```
                                   ╭ ↺ N │ Graticule 15° ● │ Lighting ○ │ Open flat view here ╮
                                   ╰─────────────────────────────────────────────────────────────╯
                                   ╭ − 80% + │ ⌂ │ # ▣ │ ◐ Flat ◑ Globe │ 👁 GM ▾ ╮
                                   ╰──────────────────────────────────────────────╯
 status:  Centred 12°N 40°E · cursor 3°S 51°E
```

### W9 · Players preview on

```
 ┌──────────────────────────────── amber 2 px frame around the canvas ───────────────────────────────┐
 │  ╭ Previewing as players · GM-only layers and pins hidden · unexplored blacked out   Back to GM ╮│
 │  ╰─────────────────────────────────────────────────────────────────────────────────────────────╯ │
 │                                                                     ╭ … │ 👁 Players ▾ ╮ (amber) │
 └───────────────────────────────────────────────────────────────────────────────────────────────────┘
```

### W10 · First run (empty sea)

See [§3.6](#36-canvas-chrome). The card sits at the top centre of the canvas, on the glass surface.

### W11 · History popover

```
 ↶ ↷ ▾
 ┌ History ────────────────────────────────┐
 │ ● Place 46 trees            just now    │ ← current
 │   Label "Harrowmere"        1 min       │
 │   Paint Ground colour       2 min       │
 │   Map chat: Volcanic north  6 min  ✦    │
 │   Generate landmass         9 min       │
 │   … 24 more                             │
 │ SNAPSHOTS                               │
 │ [ name… ] [Take snapshot]               │
 │   Before kingdoms           today 14:02 │ Restore · ⋯
 │   Auto · before resize      today 13:40 │
 │ All snapshots…     38 steps · 12 on disk│
 └─────────────────────────────────────────┘
```

Clicking a step rewinds to it (undo/redo N, which is a barrier; still one entry per step). ✦ marks
steps from the map chat, and "(via automation)" steps get a small plug icon.

### W12 · Tool tab: Territory, editing (ED5a 6)

```
 canvas:                                        inspector:
   ●──────●                                     REGIONS
  ╱  ALDER ╲    ← selected: vertex handles      Territory  Y        ▣ Kingdoms ▾
 ●   1,240  ●      + midpoint "+" handles       ╭ SELECTION · Kingdom of Alder ─╮
  ╲  mi²   ╱      area updates while dragging   │ Name  [Kingdom of Alder     ] │
   ●──────●                                     │ Faction [⚑ House Alder   ✕]   │
                                                │ Area  1,240 mi² (live)        │
                                                │ ↶ order ▾  ⧉  🗑   Done (Esc) │
                                                ╰───────────────────────────────╯
                                                [+ New territory]   (or click empty land)
```

**New rule:**

- Clicking **inside** an existing territory selects it (it no longer starts a new one).
- With a territory selected, its vertices and midpoints are handles: drag a vertex to move it, drag a
  midpoint to insert, Del or right-click deletes the hovered vertex.
- Clicking empty space (outside every territory) starts a new one.
- To start a new territory *inside* another, use the **+ New territory** button or hold **Ctrl** while
  clicking.
- The draft area updates **per pointer move** (it was per click). That means a live area for the
  draft polygon, computed in the existing measure maths and throttled to once per frame.
- This retires "Ctrl+click select / Alt+click points". Alt keeps its "snapping off" meaning (U11).

### W13 · Trace image with on-canvas handles (ED6a 7)

```
 ┌ ◻───────────────◻───────────────◻ ┐   ← selected trace: 8 scale handles, rotate knob above
 │                                    │     drag inside = move; Shift = keep aspect
 ◻        (reference sketch)          ◻
 │                                    │   floating mini-bar under it:
 └ ◻───────────────◻───────────────◻ ┘   [Opacity ▭▭▭ 40%] [Blend ▾] [🔒] [Above map ○] [✕]
                  ○ rotate
```

Selecting a trace (click it with the select tool or the trace tool) shows the handles. A locked trace
can't be picked, so you can draw over it.

### W14 · Cursors (ED9a 4, ED4a 8)

```
 custom tip brush:        scatter brush:
     ╭─╮ ╭╮                  ·   ·  ·
    ╭╯ ╰─╯╰╮  ← the tip's    · ( ·  · ) ·   ← ring at size + the next dabs' candidate points
    ╰╮    ╭╯    alpha contour   ·  ·  ·        (hashed, exactly where trees WOULD go,
     ╰────╯     at true size       ·            density shown as dot count)
```

- **Tip cursor**: the outline (marching squares at the 50% alpha level) of the custom tip at the true
  size and current rotation. It is cached per tip and size bucket and drawn as one Graphics path.
- **Density cursor**: the scatter candidates under the ring, computed with the scatter's own hash
  (`core/scatter/`), drawn as dots. It is recomputed only when the cursor moves by a cell, and capped
  at 200 dots.

### W15 · Substituted stamps (ED8a 4)

When an imported map has substitutes, **Map › Import report** shows the report with a new
**"Highlight substitutes on the map"** switch. While it is on, every substituted object gets a small
amber ⇄ badge at its anchor (an overlay, never exported). Selecting one shows, in its Selection card,
`⇄ Substituted for "Mountains_Snow_03" (Wonderdraft) · Replace… · Keep`. Data is already there:
`document.raw.wonderdraft` lists substitutions by object id. If it doesn't, the import job must add
the ids (non-UI work, [§7](#7-checklist-coverage)).

### W16 · Command palette with a picker form (ED9a 2)

```
 ┌ ⌕ hide label ─────────────────────────────────────────────┐
 │ ▸ Delete label                         label.delete       │
 │   Set layer visibility                 layer.set          │
 ├───────────────────────────────────────────────────────────┤
 │ Delete label                                              │
 │ Label   (● Use the selection: "Harrowmere")               │
 │         (○ Pick on the map…)                              │
 │                                       [Cancel]  [Run ⏎]   │
 └───────────────────────────────────────────────────────────┘
```

### W17-W24 · The map chat

See [§5.7](#57-wireframes): W17 empty · W18 composing with an image · W19 plan card · W20 applying ·
W21 done · W22 error · W23 offline / coming soon · W24 Activity log.

### W25 · Atlas page, overview (after)

```
┌ app top bar (unchanged: world, campaign, search, create, theme, account) ──────────────────────────┐
├rail┬───────────────────────────────────────────────────────────────────────────────────────────────┤
│    │ ┌ full-bleed viewer (no page padding; height = viewport − top bar − cards peek) ────────────────┐│
│    │ │ ATLAS OF EBORON                        ◐ Flat ◑ Globe   👁 GM ▾   ✎ Edit map ▾            ││①
│    │ │ The Known World                                                                         ││②
│    │ │  ╭ Map key ╮                                                                           ││③
│    │ │  │⌕ places │                 (the hero map, pyramid-streamed)                          ││
│    │ │  │● Cities │                                                                           ││
│    │ │  │● Ruins  │                                                       ╭ −  +  ⤢ ╮       ││④
│    │ │  ╰─────────╯                                                       ╰─────────╯       ││
│    │ └──────────────────────────────────────────────────────────────────────────────────────────┘│
│    │  MAPS OF THIS WORLD                                                    [Import Wonderdraft map] │⑤
│    │  ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐                                                │
│    │  │ image  │ │ image  │ │ image  │ │ +      │                                                │
│    │  │Northern│ │Southern│ │The Deep│ │New map │                                                │
│    │  │Reaches⋮│ │Isles  ⋮│ │       ⋮│ │        │                                                │
│    │  └────────┘ └────────┘ └────────┘ └────────┘                                                │
│    │  WORLD BATTLEMAPS                                                       [+ New battlemap]   │
└────┴───────────────────────────────────────────────────────────────────────────────────────────────┘
```

1. The header is **overlaid on the viewer** (glass, top left). The eyebrow "Atlas of Eboron" is
   followed by the map name in the display font. Breadcrumbs live in the eyebrow on detail maps
   ("Atlas › The Known World › **Northern Reaches**").
2. The toolbar (top right) is Flat|Globe (globe maps), the eye **GM / Players** (one control that
   replaces the "Preview as players" toggle; the banner's "Back to GM" does the same thing), and **Edit map ▾**. Edit
   map's menu has Open in the editor · Set as hero map · Open full size · Publish now (when stale).
3. The legend is unchanged.
4. Zoom stays bottom right.
5. The cards ([W27](#w27--map-card-menu)). The "New map" card is the last tile, so creation sits where
   the maps are.

- The status banner (players preview / hidden content / edited since publish) stays top centre, at
  one line each.
- The viewer is **full-bleed**: the page uses `disableContentPadding` for the hero and pads only the
  card sections.
- The hero's height is `calc(100vh - topbar - su(120))`, so the first row of cards peeks and tells the
  DM there is more below.

### W26 · Atlas page, single map at the table

```
┌ app top bar ────────────────────────────────────────────────────────────────────────────────────────┐
├rail┬───────────────────────────────────────────────────────────────────────────────────────────────┤
│    │ Atlas › The Known World › Northern Reaches       ◐ Flat ◑ Globe   👁 Players ▾   ⛶   ✎ Edit ▾  │
│    │ ┌───────────────────────────────────── viewer fills the rest ────────────────────────────────┐ │
│    │ │  Previewing as players · 2 pins under unexplored land are hidden          Back to GM      │ │
│    │ │                                                                                           │ │
│    │ │        ╭ Harrowmere ───────────────╮                                                      │ │
│    │ │        │ [banner image]            │  ← pin card (unchanged)                              │ │
│    │ │        │ City · pop. 12,000        │                                                      │ │
│    │ │        ╰───────────────────────────╯                                                      │ │
│    │ └───────────────────────────────────────────────────────────────────────────────────────────┘ │
└────┴───────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **⛶ Present** (new) puts the viewer into browser fullscreen with every chrome hidden except zoom and
  the legend. This is "show it at the table" in one click, and Esc leaves.
- Second-screen use stays the player view's job (PV5 spectator mode).

### W27 · Map card menu (ED9a 9)

```
 ⋮
 ┌──────────────────────────────┐
 │ Open in the Atlas            │
 │ Edit                         │
 │ Set as world's hero map      │
 │ ──────────────────────────── │
 │ Rename…                      │
 │ Duplicate…                   │  → POST /map-projects/{id}/duplicate (exists)
 │ Save as template…            │  → POST /map-projects/{id}/template (exists)
 │ ──────────────────────────── │
 │ Delete…                      │  → confirm naming detail maps that go too
 └──────────────────────────────┘
```

The server endpoints exist (ED9). The client calls the same resource functions the editor's Map menu
uses. The card also shows a "Changed since publish" dot (the render key compare that the editor
already does) so the DM sees stale maps without opening them.

---

## 5. The map chat (flagship)

### 5.1 What it is

A chat in the editor where the DM writes what they want, attaches pictures (a hand sketch, a
reference map, a mood image), and the map is built **with the editor's own tools**. That means the
same automation commands the palette and the desktop bridge run, so every result can be edited,
undone and re-rolled like hand-made work. It is not a picture generator.

**This phase builds a static, non-working mock**: the dock, the composer and a sample conversation,
all clearly marked as a preview with sending disabled. The **Activity** tab (the automation log) is
real, because it needs no AI ([§5.6](#56-history-and-the-activity-log-ed1ba-5)).

### 5.2 Where it lives (D15: answered a + b + d, with b as the default)

The chat has **three layouts**. The DM switches between them, and the choice is remembered
(`useEditorUiStore.chatLayout`, persist v3):

| Layout | What it looks like | Suits |
|---|---|---|
| **In the panel** (default, was option b) | a fourth inspector tab, **Chat**, next to Tool · Layers · Style. While it is open the panel widens from su(320) to su(420) (resizable su(360)-su(560), remembered), so plan cards are not cramped | quick requests while the map keeps nearly its full width |
| **Beside the map** (was a) | its own column between the map and the inspector, su(420) | watching a long plan apply while still tweaking tool options |
| **Full screen** (was d) | the chat fills the left of the editor; the live map stays on the right at ≥ 40% of the width; rail and inspector hide | long conversations, comparing reference images, reviewing big plans |

- **Switching:** from the chat header's ⋯ › **Show chat as**, from **View ▾ › Map chat**, or by name in
  Ctrl+K (`chat.layout`, registered as a page action so it can take a key, D12).
- **Ctrl+J** and the top bar's ✦ open and close the chat in the current layout. In "In the panel",
  opening selects the Chat tab, and closing returns to the tab that was open before.
- **Tab** hides the chat with the other panels in every layout. In Full screen, Esc returns to the
  editor's last layout.
- **The conversation, the composer draft and a running plan are one piece of state** (one
  `ChatSession` per map, outside React), so switching layout mid-plan loses nothing: the same
  component mounts in a different slot.
- The floating window (option c) is not built.

### 5.3 Anatomy

```
┌ ✦ Map chat ───────────────── Chat │ Activity ── ⋯ ✕ ┐  ① header: tabs, ⋯ = Show chat as…, New chat, Chat history, Settings
│  Northern Reaches · chat 2 of 3            ▾       │  ② which conversation (per map)
├────────────────────────────────────────────────────┤
│                                                    │
│   conversation (user bubbles right, replies left,  │  ③
│   plan cards full width)                           │
│                                                    │
├────────────────────────────────────────────────────┤
│ [🖼 sketch.png  Sketch ▾ ✕]                        │  ④ attachments, each with a role
│ ╭────────────────────────────────────────────────╮ │
│ │ Describe the map, or what to change…           │ │  ⑤ composer (Enter sends, Shift+Enter new line)
│ ╰────────────────────────────────────────────────╯ │
│ 📎  Scope: Whole map ▾       Preview first ●   ➤   │  ⑥ attach · scope · preview switch · send
└────────────────────────────────────────────────────┘
```

**The composer:**

- **Text**: a multi-line field that grows to 8 lines.
- **Images**: 📎 attach, **paste** (Ctrl+V into the composer) or **drop** onto the dock *or the
  canvas* (a drop on the canvas while the dock is open shows "Drop to attach to the chat"). Up to 4
  images, each with a **role** chip:
  - **Sketch** means the land shape: the coastline is taken from the drawing.
  - **Reference** means the layout: follow where things are.
  - **Mood** means the palette and feel: theme and colours only.
- **Scope**: Whole map · Visible area · Selection (lasso or selected items). The commands are
  constrained to the area (`scatter.fill` `polygon`, `unexplored.reveal` `rect`, …).
- **Preview first** (on by default): the plan is shown before anything changes.
- **Suggestion chips** (empty state and after a reply), short and concrete: "Archipelago with a
  volcanic north" · "Add three kingdoms with borders" · "Rivers from the mountains to the sea" ·
  "Name everything in a Norse style" · "Make it look like an old sea chart". After a reply the chips
  are refinements: "More islands", "Bigger mountains", "Different names", "Undo that".

### 5.4 The plan card

Every AI reply that would change the map carries one **plan card**. The card is the contract: it
lists exactly the commands that will run.

```
╭ PLAN · Volcanic archipelago · 11 steps · about 20 s ──────────────────────────╮
│ ☑ 1  Theme: Eastward, with darker water            theme.set · look.set      │
│ ☑ 2  Raise an archipelago, rough coast   seed 4417 landmass.generate     ▸   │
│ ☑ 3  Heighten the north into volcanoes             elevation.generate     ▸   │
│ ☑ 4  Lava-dark ground on the north island          colour.fill            ▸   │
│ ☑ 5  Three rivers from the peaks to the sea        river.add ×3           ▸   │
│ ☑ 6  Volcano symbols on the highest ground         asset.pick · scatter.fill ▸│
│ ☑ 7  Forests on the southern islands               scatter.fill           ▸   │
│ ☐ 8  Roads between the ports        (unticked)     path.add ×2            ▸   │
│ ☑ 9  Name the islands (Norse)                      name.generate · label.add ▸│
│ ☑ 10 Compass rose and scale bar                    compass.add · scaleBar.add │
│ ☑ 11 Fit the view                                  camera.fit                 │
│                                                                               │
│ Applies as ONE undo step: "Map chat: Volcanic archipelago"                    │
│                           [Edit plan]   [Preview]   [Apply ⏎]                 │
╰───────────────────────────────────────────────────────────────────────────────╯
```

- Each row has: a tick box (include/exclude), a plain-language label, the command name(s) in small
  mono text (honest and learnable), and ▸ to expand the arguments. The arguments use **the same
  schema forms as the palette** (`paletteForms.ts`, plus the pickers from [§3.11](#311-keyboard-and-the-command-palette)), so the DM can
  change a seed, a density or a name before applying.
- **Edit plan** sends "edit" mode: drag to reorder, delete, or "Add a step…" (opens the palette in
  pick mode, and the chosen command becomes a row).
- **Preview** applies the batch as one history group, shows the result with a bar
  "Previewing · Keep / Discard / Change…", and on Discard undoes the group and calls
  `History.discardRedo()`. No ghost rendering is needed, so the preview is exact. Where a command has
  a real preview command (`landmass.preview`, `scatter.preview`, `river.preview`), its row shows a
  small thumbnail or count first ("~1,240 trees").
- **Apply** runs the batch through `registry.runBatch`, which already wraps non-barrier commands in
  one `History` group and rolls back on failure. The label is set to
  `Map chat: <plan title>` with source `'chat'` (a new source value next to `automation`,
  `palette` and `template`, shown with ✦ in History).
- **Barrier commands** (`project.*`, `canvas.resize`, `canvas.makeGlobeReady`, `snapshot.create`,
  `history.*`) **are never inside a plan's group**. If a plan needs one, it shows as a separate,
  pre-step row with a ⚑ "separate step" tag. Before any plan of more than 5 steps, the chat takes an
  automatic snapshot ("Before map chat: …"), so even a barrier plan is one click to reverse.

### 5.5 Running, stopping, refining

- **Progress**: the card's rows tick live: ○ pending → ◌ running (with elapsed time) → ✓ done (ms) →
  ✕ failed. An overall bar runs at the top of the card, and the canvas updates as each step lands
  (commands already write live). Long steps that emit progress (`export.progress`, worker jobs) show
  a percentage on their row.
- **Stop**: finishes the current command, then **rolls the whole group back** (undo + discardRedo),
  so nothing half-built remains. "Keep what's done" is a second button that closes the group as is.
  Needs a cancellation hook in `runBatch` (non-UI, [§7](#7-checklist-coverage)).
- **Retry**: re-runs from the failed step with its arguments editable. **Skip and continue** runs the
  rest.
- **Refine**: after "Applied", the refinement chips and the composer target the *last plan*: "More
  islands" produces a plan that undoes the previous group and re-runs with new arguments, or adds
  steps. It shows as a diff card ("Changing 2 steps: seed 4417 → 9120, density 0.6 → 0.9").

### 5.5b Taking back part of a preview (D20)

You don't have to keep or drop a whole plan. While it is previewing, each step can be taken back on
its own, and **none of this calls Claude, so it costs no tokens**:

- **Untick a step** (e.g. "Roads between the ports") and the map updates without it.
- **Change a step's arguments** in the card (density, seed, a name) and only that step and the ones
  after it re-run.
- **Re-roll** a step with a new seed ("another coastline", "different names"): this is local too.
- **"Keep up to here"** on any step keeps steps 1…k and drops the rest.

How it works: the preview is the base state plus the ticked steps. A change rewinds to just before the
first changed step (`History` undo inside the preview group) and replays the ticked steps after it.
Every command is deterministic (integer-hash noise, fixed seeds, the journal replays exactly), so a
replay gives the same result each time and takes seconds, not a model call.

Some steps depend on earlier ones: forests are scattered on the land that step 2 raised. Unticking
or re-rolling an early step says so first: "Steps 3-9 use this land; they will be re-run on the new
land."

**When you Keep:**
- by default the kept steps become **one undo step** ("Map chat: Volcanic archipelago");
- or, with **"Keep as separate steps"**, one undo step each, so a later Ctrl+Z can peel back the
  roads but keep the rivers.

### 5.6 History and the Activity log (ED1ba 5)

The dock's header has two tabs:

- **Chat**: conversations, saved per map, listed in ⋯ › Chat history (title, date, number of applied
  plans).
- **Activity**: the **automation log**. Every automated batch on this map, from any source: map chat,
  palette, desktop bridge (AI agents), templates. Each row shows time · source icon · label · step
  count · ✓/✕ · "Undo" (only when it is the latest step) · ▸ the command list as JSON (copyable).
  It is filterable by source. The rows come from the History groups' labels and sources, plus a small
  ring buffer of `{name,args,ok,ms}` per batch kept by `rendererHost` (the bridge already logs to
  `automation.log`, so the dock shows the same thing in-app). **This tab works in this phase**: it
  closes ED1ba 5.

### 5.7 Wireframes

**W17 · Empty**

```
┌ ✦ Map chat ─────────────────── Chat │ Activity ── ⋯ ✕ ┐
│                                                      │
│              ✦                                       │
│     Describe the map you want.                       │
│     I build it with your editor's tools, so          │
│     everything stays editable and one Ctrl+Z         │
│     undoes it.                                       │
│                                                      │
│  [Archipelago with a volcanic north]                 │
│  [A continent with three kingdoms]                   │
│  [Rivers from the mountains to the sea]              │
│  [Make it look like an old sea chart]                │
│                                                      │
│  Tip: paste or drop a sketch to set the coastline.   │
├──────────────────────────────────────────────────────┤
│ ╭──────────────────────────────────────────────────╮ │
│ │ Describe the map, or what to change…             │ │
│ ╰──────────────────────────────────────────────────╯ │
│ 📎  Scope: Whole map ▾        Preview first ●     ➤  │
└──────────────────────────────────────────────────────┘
```

**W18 · Composing with an image**

```
│ ┌─────────┐                                          │
│ │ ░▒▓ ✎   │ sketch.png   Role: (● Sketch) (Reference)│  thumbnail, role chips,
│ │  ▓▒░    │ 1.2 MB       (Mood)                   ✕  │  remove
│ └─────────┘                                          │
│ ╭──────────────────────────────────────────────────╮ │
│ │ Use my sketch for the coast. Volcanic north,     │ │
│ │ jungle south, and a pirate port on the west▌     │ │
│ ╰──────────────────────────────────────────────────╯ │
│ 📎  Scope: Whole map ▾        Preview first ●     ➤  │
```

**W19 · The reply with a plan card**: [§5.4](#54-the-plan-card), preceded by a short reply:
"Here's the plan. I traced your sketch for the coast (step 2 uses the lasso, so the edge stays
hand-drawn), and the port is a town stamp plus a pin you can link." with the plan card under it.

**W20 · Applying**

```
╭ APPLYING · step 6 of 11 ▓▓▓▓▓▓▓▓▓▓░░░░░░░░ 54% ────────────── [Stop] ╮
│ ✓ 1  Theme: Eastward                                       12 ms     │
│ ✓ 2  Raise an archipelago                                 480 ms     │
│ ✓ 3  Heighten the north                                   910 ms     │
│ ✓ 4  Lava-dark ground                                     140 ms     │
│ ✓ 5  Three rivers                                         620 ms     │
│ ◌ 6  Volcano symbols …                     placing 412 / ~700        │
│ ○ 7  Forests on the southern islands                                 │
│ …                                                                    │
╰──────────────────────────────────────────────────────────────────────╯
```

**W21 · Done**

```
╭ APPLIED · Volcanic archipelago · 11 steps · 3.4 s ───────────────────╮
│ One undo step: "Map chat: Volcanic archipelago"     [Undo]  [▸ steps]│
╰──────────────────────────────────────────────────────────────────────╯
 Want changes?  [More islands] [Bigger volcanoes] [Different names] [Add roads]
```

**W22 · Error**

```
╭ STOPPED AT STEP 5 · nothing was changed ─────────────────────────────╮
│ ✕ 5  Three rivers                                                    │
│      river.add: the source point (6120, 880) is in the sea.          │
│      Rivers start on land - move the source or re-roll the landmass. │
│ The 4 steps before it were rolled back.                              │
│              [Edit step 5]   [Skip it and apply the rest]   [Retry]  │
╰──────────────────────────────────────────────────────────────────────╯
```

The error text is the command's own error message (they are already written for people, AU) plus
one line of what to do.

**W23 · Offline / not set up / coming soon**

```
┌ ✦ Map chat  [PREVIEW] ──────── Chat │ Activity ── ⋯ ✕ ┐
│ ╭──────────────────────────────────────────────────╮ │
│ │ Map chat is coming. This is a sample             │ │  ← coming soon (this phase)
│ │ conversation that shows how it will work.        │ │
│ │ Nothing here changes your map.                   │ │
│ │ The Activity tab already works.                  │ │
│ ╰──────────────────────────────────────────────────╯ │
│  (sample conversation, every bubble tagged Example)  │
├──────────────────────────────────────────────────────┤
│ ╭ Describe the map… ────────────────────────(disabled)╮│
│ 📎(disabled)   Scope ▾ (disabled)       ➤ (disabled)  │  tooltip: "Map chat isn't connected yet"
└──────────────────────────────────────────────────────┘

 later states (same slot as the notice):
   not installed : "Map chat uses Claude Code on this PC. Install it, run `claude` once and sign in,
                    then press Retry."  [Retry]  [How to set it up]
   not signed in : "Claude Code isn't signed in. Run `claude` and log in with your Claude account." [Retry]
   usage limit   : "Your Claude usage limit is reached. It resets at 18:00." (time shown when Claude
                    Code reports it)  [OK]
   stopped       : "Claude Code stopped unexpectedly. Your map is fine." [Retry]  [Show log]
   offline       : "Claude Code can't reach Claude. Your map is fine; try again when you're online." [Retry]
```

**W24 · Activity**

```
┌ ✦ Map chat ─────────────────── Chat │ Activity ── ⋯ ✕ ┐
│ Filter: (All) (✦ Chat) (⌕ Palette) (🔌 Bridge) (Templates)│
│ 14:22 🔌 Place 46 trees (via automation)   3 cmds ✓   │
│        ▸ scatter.fill {region:"polygon",…}            │
│ 14:18 ⌕  Generate elevation               1 cmd  ✓    │
│ 14:02 ✦  Map chat: Volcanic archipelago  11 cmds ✓ Undo│
│ 13:55 🔌 Add label ×12 (via automation)  12 cmds ✕    │
│        failed at 7: label.add font "Foo" unknown      │
└──────────────────────────────────────────────────────┘
```

### 5.8 States

| State | What the DM sees |
|---|---|
| Coming soon (this phase) | W23, a "Preview" badge on the header and on the top bar's ✦, the send button disabled with a tooltip, the sample conversation tagged *Example* |
| Empty | W17 |
| Composing | W18; the send button is enabled when there is text or an image |
| Thinking | A reply bubble with a shimmer line "Reading your sketch…" / "Planning…" and [Stop] |
| Plan ready | W19 |
| Previewing | an amber bar on the canvas, "Previewing map chat · Keep / Discard", and the canvas frame (like the players preview) |
| Applying | W20; the editor stays usable for **view** actions, but drawing tools are refused with a notice ("Map chat is applying a plan - Stop it or wait"), because a stroke would join the group |
| Done | W21 |
| Error | W22 |
| Claude Code not installed / not signed in / usage limit / stopped / offline | W23 lower box |
| Images too big / wrong type | inline under the attachment: "Use PNG, JPEG or WebP up to 10 MB" |

### 5.9 Coming-soon treatment (this phase)

- The ✦ Map chat button is in the top bar with a small "soon" badge (D18).
- The dock opens with the sample conversation (static data in
  `components/editor/chat/sampleConversation.ts`). The composer accepts typing but sending is disabled.
  Attaching shows the thumbnail, so the composer can be judged by feel.
- The **Activity** tab is live.
- There is no fake progress, no fake "thinking", and no claims ([CLAUDE.md "Real, not faked"]).
  The sample shows the *states* as static cards labelled *Example*.

### 5.10 How it will work later (so nothing needs a redesign)

**Where the AI runs (D16, answered 2026-11-30): Claude Code on this PC, signed in with your Claude
account.** There is no API key and no per-message API bill: usage counts against your Claude plan, the
same way as in your other apps. You type in the chat inside WorldWatcher, so there is no window
switching.

```
 Editor (browser tab or desktop shell)
   │ text + images + scope + map summary          ▲ streamed reply · questions · plan
   ▼ WS /ws/map-chat                              │
 WorldWatcher backend (FastAPI, on this PC)
   │ Claude Agent SDK (Python `claude-agent-sdk`) starts and drives the local Claude Code
   ▼
 Claude Code, signed in with your Claude account ──────► Claude (your plan's usage)
   │ may call ONLY WorldWatcher's own tools:
   ├─ editor_query(name, args) → relayed over the WS to the open editor; read-only registry commands
   ├─ asset_search · name_tables → read straight from Postgres
   └─ propose_plan(title, steps) → sent to the editor as a plan card; it changes NOTHING by itself
```

- **The backend hosts it**, not the page. A browser page can't start programs, and the backend
  already runs on this PC in both browser and desktop-shell use. There is one Claude Code session per
  chat conversation, resumed for "Refine" so it remembers the plan it made.
- **Claude never edits the map directly.** Its only "write" tool is `propose_plan`. The editor checks
  the steps with `registry.check()` and shows the plan card. Preview and Apply run the steps with
  `runBatch` as ONE undo step. So the plan card, Keep/Discard and the Activity log work the same
  whatever produced the plan.
- **Locked down.** The session may use only those tools: no shell, no file edits, no web
  (`allowed_tools` holds only WorldWatcher's). It runs in a scratch working folder, never the repo.
- **What Claude gets:** the DM's text, the attached images, the scope, and a compact map summary
  (`query.ts`: canvas, layers, theme, counts). It also gets the automation schema
  (`GET /automation/schema`: every command's name, description and arguments) as the vocabulary for
  `propose_plan`. It can ask the editor for more with `editor_query` (e.g. `label.list`,
  `territory.list`).
- **Model:** whatever your Claude Code uses. Settings › Map chat can pass a model name instead.
- **Personal use.** This runs on your own Claude login on your own PC. If WorldWatcher ever gets other
  users (checklist R11), each would need their own Claude Code sign-in, or it switches to an API key.
  The chat UI doesn't change either way.
- **The desktop bridge stays** for outside agents (Claude Code in a terminal can still drive the editor
  through it). Their batches show in the same Activity tab.
- **Verification loop:** after applying, Claude may ask for one screenshot of the result
  (`editor_query('view.screenshot')`). That needs a new `view.screenshot` command (non-UI; the bridge
  has `/automation/screenshot` but the registry only has `globe.screenshot`).
- **To confirm when building** (docs: code.claude.com/docs/en/agent-sdk):
  - how the SDK passes images in its streaming input;
  - how it reports "not signed in" and usage-limit errors;
  - how it restricts the built-in tools.

### 5.10b How the chat changes the map, and keeping token use low (D20, D21)

**Answered 2026-11-30:**
- The chat **only proposes**: Claude sends one plan, and the editor previews and applies it (§5.4,
  §5.5b).
- It gets a few **WorldWatcher tools** for work that would otherwise cost tokens (below).
- **Rejected:**
  - Claude building the map live and checking screenshots after every step: slow and token-heavy;
    you've seen that elsewhere.
  - Clicking through the UI.
- **D21 (answered 2026-11-30): Claude's own scripts are an opt-in, low priority, built after 1 + 3.**
  It uses more tokens: Claude writes the script, runs it, reads the output and sometimes fixes and
  re-runs it. See "Claude's own generators" below.

**Where the tokens go, and how each is kept small:**

| Cost | How it is kept small |
|---|---|
| The command vocabulary Claude plans with | Not all ~240 commands: a curated **map-chat vocabulary** of ~40 generation commands with short descriptions (`chatVocabulary.ts`, unit test: every entry exists in the registry). Sent once per conversation; Claude Code caches it for the rest of the chat |
| The map summary | Compact text from `query.ts` (canvas, layers, theme, counts, the names of places), not a picture |
| Pictures of the map | **None by default.** A **"Let Claude look"** button sends one small (512 px) render only when you press it |
| Your attached images | Shrunk to at most 1024 px on the long edge before sending |
| Long coordinate lists (coastlines, borders, paths) | Done by **WorldWatcher tools** in our code, not written out by Claude (below) |
| Changes to a preview | Local, no model call (§5.5b) |
| Refining ("more islands") | The same Claude Code session continues, so earlier context is cached; the reply is a small diff of the plan, not a new plan |
| Model | Your Claude Code model; Settings › Map chat can pick a smaller one for refinements |

**WorldWatcher tools for Claude** (each is our code, run on this PC, so nothing open-ended runs):

| Tool | Does | Instead of |
|---|---|---|
| `sketch_to_land(image, fit)` | Traces the attached sketch's coastline with OpenCV (already used by `wall_detect.py`) and returns a land mask the plan step loads (`land.fromImage`, new command) | Claude tracing hundreds of coastline points by eye |
| `reference_to_regions(image)` | Finds coloured regions in a reference map and returns outlines for `territory.add` | Claude listing border points |
| `place_names(kind, count, style)` | Rolls names from the name tables (`name.generate`) | Claude inventing names in its reply |
| `pick_assets(terms, style)` | Ranked stamp ids for "volcano", "jungle" (`asset.search`) | Claude reading long asset lists |
| `editor_query(name, args)` | Read-only registry queries (e.g. `territory.list`) | Sending the whole document |

**Claude's own generators (option 4, D21, opt-in, phase UI10):** for maps the built-in generators
can't make, such as tectonic continents, rivers following water flow, erosion, climate and biome
zones, Voronoi kingdoms, or importing a real elevation file.

- **Off by default.** Turned on per chat ("Advanced: let Claude write generators"), with a note that it
  uses more of your Claude plan.
- **Every command is asked first** in the chat: "Claude wants to run: `python gen_rivers.py` ·
  Allow / Deny", with "Allow python in this chat" as a shortcut.
- **Only in a scratch folder** (`Server/data/map_chat/<chat id>/`, git-ignored, deleted with the
  chat), never the repo, no network access.
- **Results come back as a plan step**, an image loaded with `land.fromImage` / `elevation.fromImage` /
  `colour.fromImage` (new import commands, mostly shared with `sketch_to_land`), so you can untick or
  re-roll it like any other step (§5.5b).
- **"Save as a generator"** keeps a script you like as a named WorldWatcher tool. After that it costs no
  tokens to run, because it becomes part of option 3.


### 5.11 Plan-card step → automation command mapping

Every step kind the chat can propose maps to commands that **exist today** (✓), or is flagged.

| Step (what the DM reads) | Commands | Notes |
|---|---|---|
| Pick a theme / restyle | `theme.set` · `theme.apply` · `look.set` · `look.reset` | ✓ |
| Raise land (continent, archipelago, pangaea, island) | `landmass.preview` → `landmass.generate` | ✓ preview thumbnail from `landmass.preview` |
| Coastline from a sketch | `trace.add` (shows the sketch) → `sketch_to_land` tool → `land.fromImage` → `coast.raise` / `coast.lower` to touch up | **new** `land.fromImage` + the OpenCV tool (D20 3); without them, `lasso.select` + `lasso.fill` from a polygon Claude writes (more tokens, rougher) |
| Rough up or smooth the coast | `coast.raise` · `coast.lower` · `land.erase` | ✓ (points) |
| Mountains and relief | `elevation.generate` · `elevation.raise` / `elevation.lower` · `elevation.display` | ✓ |
| Sea depth bands | `look.set` (new depth keys) | **flagged**: depth-band look keys arrive with AU5 depth |
| Lakes | `lake.add` | ✓ |
| Rivers | `river.preview` → `river.add` | ✓ (needs land at the source: W22's example) |
| Freshwater by hand | `freshwater.paint` | ✓ |
| Ground colour, biomes | `colour.addLayer` · `colour.fill` (region/land/selection) · `colour.paint` | ✓ |
| Textured ground | `layer.add {kind:'texturePaint'}` · `splat.setLayerMaterials` · `splat.paint` · `material.list` | ✓ |
| Forests, mountains, symbols | `asset.suggest` / `asset.search` → `asset.pick` → `scatter.preview` → `scatter.fill` (region land/polygon/selection) · `objects.layer.add` | ✓ |
| A town, castle or landmark | `stamp.place` · `prop.place` | ✓ |
| Roads, borders drawn as paths | `path.styles` · `path.add` | ✓ |
| Kingdoms / territories | `territory.add` (`landOnly`, `coastSnap`) · `territory.linkFaction` | ✓ factions are found by name through the existing link resolver search |
| Names | `name.generate` → `label.add` · `label.fitToPath` · `label.presets` | ✓ |
| Compass, wind rose, scale bar, frame, cartouche | `compass.add` · `windrose.add` · `scaleBar.add` · `frame.set` · `box.add` | ✓ |
| Grid | `grid.set` | ✓ |
| Pins and links | `pinGroup.add` · `pin.add {link}` · `link.resolve` | ✓ |
| Hide unexplored / reveal | `unexplored.hideAll` · `unexplored.reveal {territory|rect|polygon}` · `unexplored.setStyle` | ✓ |
| Make a globe | `canvas.makeGlobeReady` | ✓ **barrier**: a separate step |
| Tag the map (for asset suggestions) | `project.setMapTags` · `project.setArtStyle` | ✓ |
| Safety snapshot | `snapshot.create` | ✓ **barrier**: a pre-step, automatic over 5 steps |
| Frame the result | `camera.fit` · `globe.lookAt` | ✓ |
| Publish | `project.publish` | ✓ **barrier**; never auto, always its own button after "Applied" |
| Check its work | `view.screenshot` | **flagged**: new command |
| Read the map | `query.ts` keys · `layer`/`label.list`/`territory.list`/`pin.list`/`objects.list` | ✓ read-only |

**Gaps the live chat needs (none blocks this phase):**

- `runBatch` cancellation (Stop);
- the source `'chat'` in History;
- `view.screenshot`;
- `land.fromImage` (a land mask from an image; needed by `sketch_to_land`, D20) and the WorldWatcher tools in §5.10b;
- local step replay for partial take-back (§5.5b): undo to a step and re-run the ticked ones;
- the curated `chatVocabulary.ts`;
- depth-band look keys;
- the `/ws/map-chat` backend session (Claude Agent SDK driving local Claude Code, the three WorldWatcher
  tools) and Settings › Map chat (status, model, "what is sent").

---

## 6. Component spec

| Component | Purpose | States | Sizes (su) |
|---|---|---|---|
| `EditorTopBar` (rewritten) | where · map ops · history · chat · output | rest · saving · unsaved · conflict · offline · publishing | h 48; buttons h 32; gap 8; title 15/600 + subtitle 11 |
| `EditorTitleBlock` | breadcrumb + name + subtitle + title menu | rest · hover (✎) · editing · detail-map crumb | name max-w 360, ellipsis |
| `EditorMapMenu` (merged) | the one menu | items disabled with reason (U6) | w 280; overline 11; row h 32 |
| `HistoryPopover` | steps + snapshots | empty · list · restoring | w 360; max-h 70vh |
| `PublishSplitButton` | publish / send + output menu | not published · stale · published · publishing n/m · error | h 32; dot 8 |
| `EditorViewCluster` | zoom, fit, grid, minimap, globe, eye, lighting | flat · globe (2nd row) · players preview (amber) | h 36; buttons 32; radius 10; glass |
| `EditorToasts` | progress + notices stack (bottom right) | publish · export · print · chat apply | w 360; gap 8 |
| `EditorInspector` | tab host | tool · layers · style | w 320; tab row h 36 |
| `ToolHeader` | name + key + layer chip | layer chip: ok · "will create" · none possible | h 32; chip max-w 150 |
| `ToolEssentials` / `MoreDisclosure` | ≤ 6 controls, then the rest | collapsed · open (remembered per tool) | slider row h 28 |
| `SelectionCard` | contextual selection properties | 1 item · N items · mixed kinds | radius 8; padding 12 |
| `LayerTree` | keyboard tree + context menu | focus · active · hidden · locked · GM | row h 30; indent 12 |
| `LayerDetailsCard` | active layer's opacity, blend, materials, pin group | per kind | – |
| `MaterialList` | texture slots, reorder, replace, remove | n/16 · remove disabled until the data change | row h 32 |
| `StylePanel` | theme tiles + accordions | one open | tile 136×88 |
| `DepthBandsSection` | AU5 depth | off · on · painted-depth (later, disabled) | – |
| `EditorStatusBar` (trimmed) | readouts + warnings + palette/keys | warning chips only when active | h 28 |
| `FirstRunCard` | empty-sea start | atlas · battlemap | max-w 640; glass |
| `ChatDock` | map chat, mounted in one of three slots: inspector tab (default) · column · full screen (D15) | coming soon · empty · composing · thinking · plan · preview · applying · done · error · offline | w 420 (360-560); header h 44 |
| `ChatComposer` | text + images + scope + send | empty · typing · attachments (≤ 4) · disabled | min-h 44, max 8 lines; thumb 56 |
| `PlanCard` | the step list contract | draft · editing · previewing · applying · done · failed · stopped | row h 30; mono 11 |
| `ActivityLog` | automation log | empty · rows · filtered · failed row | row h 36 |
| `PaletteField` pickers | layer/theme/floor/item pickers | use selection · pick on map | as palette |
| `AnchorDialog` | upload anchor | – | 9-grid 120 |
| `AtlasHero` | full-bleed viewer + overlay header | loading · error · unpublished · ready · players | h = 100vh − top − 120 |
| `AtlasCard` (+ menu) | map tile | published · unpublished · stale dot · hero | min 260 |
| `PresentButton` | fullscreen viewer | – | 32 |

**Essentials per tool** (`toolEssentials.ts`; everything else is under More):

| Tool | Essentials |
|---|---|
| land brush / eraser | Size · Strength · Roughness · Tip |
| raise / lower coast | Size · Strength |
| lasso | (actions row) Fill · Erase · Cut · Copy · Paste · ⋯ |
| elevation raise / lower | Size · Strength · Generate from land · Contours (More: interval, index lines, hill shade, height tint; D8 b) |
| freshwater brush / eraser | Size · Strength |
| lake | Size · Roughness · Detail |
| river | Width · Meander · Taper · Commit / Cancel |
| texture brush / eraser | Material slots · Size · Opacity · Flow |
| colour brush / eraser | Colour · Tip · Size · Opacity |
| bucket fill | Mode · Colour · Tolerance |
| stamp | Choose stamps… · Size · Rotation · Scatter |
| scatter | Choose stamps… · Size · Density · Spacing · Only on |
| area fill | Choose stamps… · Region · Density · Keep clear of |
| path | Style · Colour · Width · Roughness |
| path edit | (actions) Split · Join · Reverse · Delete point |
| shape | Kind · Fill · Border |
| territory | Name · Colour · Border style · Faction |
| label | Preset · Text · Font · Size · Colour · Curve |
| box | Texture · Tint |
| cartography | Mode (Compass/Rhumb/Scale/Frame) + that mode's top 4 |
| measure (M, now in the Cartography strip) | Show intervals · Interval · Clear |
| pin | Group · Link · Glyph · GM-only |
| unexplored reveal / hide | Size · Players see · Preview |
| trace | Image · Opacity · Lock |

---

## 7. Checklist coverage

"Planned" means the design is here; the item stays ❌ / ⚠️ until it is built. Non-UI work is called
out so the phases can schedule it.

| Item | Where solved | Non-UI work it needs | Phase |
|---|---|---|---|
| **ED9a (1)** hillshade | **Closed by AU5** (elevation layer: Sobel hill shading). Mark ✅ in UI3 (D8 b keeps its controls in the Elevation tool) | – | UI3 |
| **ED9a (2)** palette pickers; reset-all confirm; keys for more than tools/actions | [§3.11](#311-keyboard-and-the-command-palette), W16 | registry `confirm` field; `cmd.*` bindings + args map (store v3) | UI6 |
| **ED9a (4)** custom brush: no tip-shaped cursor | W14 | tip contour cache | UI4 |
| **ED9a (9)** Atlas cards: no Duplicate / Save as template | W27 | – (endpoints exist) | UI7 |
| **ED9a (11)** tour first-open auto start has no e2e; tour rewrite | [§9 UI6 tour](#ui6--palette-keys-tour-m) | – | UI6 |
| **ED9a (13)** layer panel keyboard + right-click | [§3.11](#311-keyboard-and-the-command-palette), W5 | – | UI3 |
| **AU5** sea depth bands | [§3.4](#34-inspector-three-tabs) Style › Water & depth, W6 | shader pass on the distance field in `terrain.ts`; look keys `depthBands`, `depthSpacing`, `depthStyle`, `depthShallow`, `depthDeep` (theme defaults); painted depth later | UI3 (controls and shader) |
| **ED5a (6)** territory editing | W12 | live draft area | UI4 |
| **ED5a (8)** path panel's generic "On layer" caption | ✅ **built in UI2**: `ToolHeader`'s layer chip | – | UI2 |
| **ED6a (5)** double-click a label edits it only from select / pan / label | Rule: **double-click on a label edits it from any tool** unless that tool is mid-draft (path / territory / river / wall / shape drafts use double-click to finish). Implemented once in `CanvasInput` before tool dispatch | – | UI4 |
| **ED6a (7)** trace images have no on-canvas handles | W13 | – | UI4 |
| **ED4a (7)** one-layer selection, no guide snapping | **D11 = a (answered):** select across layers (the Selection card reads "N items on K layers"; the select tool's "All layers" becomes the default on atlas maps) and smart guides (object edges, centres, the canvas middle, as 1 px magenta lines; Alt turns snapping off, U11), both in UI4 | `objectSelection.ts` keeps ids per layer; transforms apply per layer inside one undo group; snap maths in a pure module with unit tests | UI4 |
| **ED4a (8)** scatter density not drawn on the cursor | W14 | candidate preview from the scatter hash | UI4 |
| **ED4a (9)** no rename / anchor UI for uploads; no pack-zip upload | W7 (Mine ⋯, Anchor dialog, Upload › Pack) | server: zip upload endpoint (unzip + same category guess) | UI5 |
| **ED3a (4)** no "remove material from the middle" | W5 material list | renumber slot stores `${layer}~m${i}` in one undo step (a `multiRaster` command); the journal record exists | UI3 (UI and data) |
| **ED3a (5)** rivers can't be re-edited | Design: a placed river is a **selectable item** (click with select or the river tool): source/mouth handles + control points, the panel shows Width, Meander, Taper, Fade, Seed; "Re-draw" re-rasterises in one step. Until the data lands, the river tool's panel says "Rivers can't be edited after placing yet - undo, or erase with the freshwater eraser" | `doc.rivers` (params + points per river), re-rasterise = erase the old footprint + `river.add`; migrate keeps old maps raster-only | UI4 (data and UI); the "can't edit yet" copy in UI2 until then |
| **ED8a (4)** substituted stamps: no per-stamp badge | W15 | the import report must list substituted object ids (check `document.raw.wonderdraft`; add if missing) | UI4 |
| **ED1ba (5)** in-app automation log | [§5.6](#56-history-and-the-activity-log-ed1ba-5), W24 | `rendererHost` ring buffer of `{name,args,ok,ms}` per batch | UI8 |
| AU6 (tool-by-tool pass) | re-run `editor-atlas-explore.spec.ts` after UI2 and UI4 — ✅ re-run after UI2: 68 tool visits over the sea and land maps, 0 console errors | – | UI2, UI4 |
| 06 U2 (density cursor), U10 (layer right-click), U12 (keyboard-complete) | as above | – | UI3, UI4 |

**Out of scope here, and why:**

- ED7a (battlemap) items: battlemaps get their own pass. [§3.12](#312-battlemaps-and-the-player-view-not-blocked) only guarantees nothing blocks them.
- PV1-PV25: the player view phase. W25/W26 keep the viewer role-gateable.
- ED6a (1-3, 6, 8, 10-11), ED5a (1-5, 7, 9-11), ED4a (1-6, 10), ED3a (1-3, 6-12), ED8a (1-3, 5-10),
  ED9a (3, 5-8, 10, 12, 14-15): rendering, data, perf or flake items with no UI design question.

---

## 8. Decisions

**Answered 2026-11-30:** `D1 b, D2 a, D3 a, D4 a, D5 a, D6 a, D7 a, D8 b, D9 a, D10 a, D11 a, D12 a, D13 a, D14 a, D15 a+b+d (b default), D16 d (new), D17 c, D18 a, D19 a`. The "Chosen" column is the answer; ★ is what was recommended. [§8.1](#81-what-the-answers-changed) lists what changed in the plan because of them.

**See them first:** every decision is drawn as side-by-side pictures of its options, with "you get /
you give up" under each, on one page: **https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ** (source `mockups/11-decisions.html`). Pick an option
there per decision, then "Copy my answers" gives a line like `D1 a, D2 a, …` to paste back. Each row
below links to its own picture (`screenshots/ui-decisions/dNN.webp`, re-render with
`node Plan/mockups/render-11-decisions.mjs`) and to its section of that page. In the pictures, a blue
outline marks the part of the screen the decision changes.

| # | Decision | Options | ★ | Chosen | See it |
|---|---|---|---|---|---|
| **D1** | Top bar contents | (a) ★ 7 controls: Back · Title · Map ▾ · Undo/Redo ▾ · ✦ Map chat · Publish ▾ (b) keep View ▾ as a second menu (8) (c) also drop Undo/Redo (keys + History only) (6) | a | **b** | [picture](screenshots/ui-decisions/d01.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d1) |
| **D2** | Where view state lives | (a) ★ canvas view cluster (bottom right) (b) a second row under the top bar (c) the status bar | a | **a** | [picture](screenshots/ui-decisions/d02.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d2) |
| **D3** | One Map menu vs Map + View | (a) ★ one Map menu with sections (b) keep both | a | **a** | [picture](screenshots/ui-decisions/d03.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d3) |
| **D4** | Token additions ([§3.13](#313-light-dark-and-tokens)) | (a) ★ add the editor chrome/glass/atlas desk tokens + display font, no new hues (b) keep `background.paper` | a | **a** | [picture](screenshots/ui-decisions/d04.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d4) |
| **D5** | Rail labels | (a) ★ icons + rich tooltips (unchanged) (b) icon + tiny label (needs su(64)) | a | **a** | [picture](screenshots/ui-decisions/d05.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d5) |
| **D6** | Inspector | (a) ★ tabs Tool · Layers · Style, su(320) (b) stacked with a resizable splitter (Tool over Layers) and Style as a dialog (c) tabs at su(300) | a | **a** | [picture](screenshots/ui-decisions/d06.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d6) |
| **D7** | Hide the legacy R8 brush/eraser on atlas maps (Paint 8 → 6 tools) | (a) ★ yes (B/E still reach them on an old R8 layer) (b) no | a | **a** | [picture](screenshots/ui-decisions/d07.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d7) |
| **D8** | Elevation display controls | (a) ★ move to Style › Land & relief, link from the tool (b) keep them in the Elevation tool | a | **b** | [picture](screenshots/ui-decisions/d08.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d8) |
| **D9** | Remove the Pan & zoom category; Measure → Cartography; zoom tool → palette only (keys unchanged; the only new key is Ctrl+Alt+S Snapshots) | (a) ★ yes (b) keep the category | a | **a** | [picture](screenshots/ui-decisions/d09.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d9) |
| **D10** | Territory click rule (W12) | (a) ★ click inside = select, Ctrl+click or "+ New" = new inside (b) keep: click always starts new, Ctrl+click selects | a | **a** | [picture](screenshots/ui-decisions/d10.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d10) |
| **D11** | Multi-layer selection + smart guides in this redesign | (a) show "N items on K layers" now, build guides in UI4 (b) ★ show the count now, guides **later** (keeps UI4 to its size) (c) neither | b | **a** | [picture](screenshots/ui-decisions/d11.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d11) |
| **D12** | Keys for any palette command (`cmd.*`) | (a) ★ yes, with frozen args (b) tools + actions only | a | **a** | [picture](screenshots/ui-decisions/d12.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d12) |
| **D13** | Atlas page hero | (a) ★ full-bleed viewer with an overlaid header (b) the current padded page, just tidied | a | **a** | [picture](screenshots/ui-decisions/d13.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d13) |
| **D14** | "Present" (fullscreen at the table) on the Atlas page | (a) ★ yes (b) no, use the browser's F11 | a | **a** | [picture](screenshots/ui-decisions/d14.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d14) |
| **D15** | Map chat placement | (a) ★ docked column (b) inspector tab (c) floating overlay (d) own mode | a | **a + b + d** as three layouts, **b** default | [picture](screenshots/ui-decisions/d15.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d15) |
| **D16** | AI provider when it goes live | (a) ★ Claude API through a FastAPI route (key server-side; `claude-opus-5-5` to plan, `claude-haiku-5-5` for chips) (b) a local model (c) bridge only: external agents, the dock shows Activity (d, added in your answer) Claude Code on this PC, signed in with your Claude account, driven by the backend through the Claude Agent SDK; chat stays in the app, no API key | a | **d** (new): Claude Code on this PC with your Claude account | [picture](screenshots/ui-decisions/d16.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d16) |
| **D17** | Preview semantics | (a) ★ apply as a group, then Keep / Discard (exact) (b) ghost previews only where a `*.preview` command exists (c) both: thumbnails from `*.preview` in the card, plus (a) | c | **c** | [picture](screenshots/ui-decisions/d17.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d17) |
| **D18** | Show the chat before it works | (a) ★ ✦ button with a "soon" badge + sample conversation + live Activity (b) hide it until it works (c) only on the first-run card | a | **a** | [picture](screenshots/ui-decisions/d18.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d18) |
| **D19** | Which tool a new atlas map opens with | (a) ★ the Land category with the land brush (matches the first-run card) (b) the last tool used (today: Paint + land brush, a mismatch) | a | **a** | [picture](screenshots/ui-decisions/d19.webp) · [live](https://claude.ai/artifact/VhcQGamxs6NPJZCG6poBXJ#d19) |
| **D20** | How the chat changes the map | (1) only proposes a plan; you preview/apply (2) Claude builds live and checks screenshots each step (3) plus WorldWatcher tools for coordinate-heavy work (4) plus Claude's own scripts (5) clicking the UI | 1 + 3 | **1 + 3**; 2 and 5 rejected (slow, token-heavy); 4 → D21 | – |
| **D21** | Let Claude write and run its own scripts (option 4) | (a) no (b) opt-in per chat, every command asked first, scratch folder only; results come back as a plan step | b | **b**, low priority: built after 1 + 3 (UI10) | – |

### 8.1 What the answers changed

| Answer | Change in this plan |
|---|---|
| D1 b + D3 a | The top bar keeps a **View ▾** next to Map ▾ (8 controls, T1 ≤ 8). One Map menu still holds every map operation; View ▾ holds the view items plus Flat/Globe, Preview as players and the map chat layout ([§3.2](#32-information-architecture), [§3.7](#37-top-bar), W2, W3). Confirmed 2026-11-30 |
| D8 b | Contours, hill shade and height tint stay in the Elevation tool (under More). Style's "Land & relief" becomes "Land" (ground only). Sea depth bands stay in Style › Water & depth ([§3.4](#34-inspector-three-tabs), W6) |
| D11 a | Selection across layers and smart snap guides are built in UI4, which grows from L to XL ([§7](#7-checklist-coverage) ED4a 7, [§9](#9-implementation-phases) UI4) |
| D15 a + b + d | Three chat layouts the DM switches between: **In the panel** (a 4th inspector tab, default), **Beside the map** (column), **Full screen**. Switch from the chat's ⋯, View ▾ or Ctrl+K; the conversation survives a switch ([§5.2](#52-where-it-lives-d15-answered-a--b--d-with-b-as-the-default)) |
| D16 d | The chat runs on **Claude Code on this PC with your Claude account**, started and driven by the backend through the Claude Agent SDK. No API key; it uses your Claude plan. Claude may only read the map and propose a plan; the editor applies it as one undo step ([§5.10](#510-how-it-will-work-later-so-nothing-needs-a-redesign), W23 states) |
| D2, D4-D7, D9, D10, D12-D14, D17-D19 | As recommended; no change |
| Follow-ups (2026-11-30) | The sea depth-band drawing is built in UI3 (AU5 closes there). Material removal from the middle of a texture layer is built in UI3. River re-editing (`doc.rivers`) is built in UI4. The phase order stays as written |
| D21 b | Claude's own scripts: opt-in per chat, asked per command, scratch folder, results as plan steps; phase UI10 after the live chat (§5.10b) |
| D20 1 + 3 | The chat only proposes; WorldWatcher tools do the coordinate-heavy work; previews can be taken back step by step at no token cost ([§5.5b](#55b-taking-back-part-of-a-preview-d20), [§5.10b](#510b-how-the-chat-changes-the-map-and-keeping-token-use-low-d20-d21)) |

---

## 9. Implementation phases

**Gates for every phase:** `cd Client; npm test` · `npx tsc -b` · `npx oxlint src` (no new warnings)
· `npm run build` · `cd e2e; npm run smoke` · the flows listed · `npm run flows` for the editor and
atlas specs · the "after" shots with `UI_AUDIT_DIR=… ui-audit.spec.ts` compared to `ui-before/` ·
`npm run perf` (editor + atlas) at the end of UI1, UI2 and UI7. Commit after each phase, add
"UIn ✅" to `checklist.txt`, update this file's progress table, and update `CLAUDE.md` (a short
"Editor chrome (UI)" section replacing the parts of "Atlas usability pass" it supersedes).

**Testids**: kept unless listed. A moved control keeps its testid at the new place. A removed menu's
items keep their item testids inside the Map menu. Flows that use changed ids are listed per phase
(counts from `grep` over `e2e/tests` on 2026-11-30).

### UI0 · Groundwork `S` — ✅ built 2026-11-30 (session 1)

- Theme tokens ([§3.13](#313-light-dark-and-tokens)), new layout constants (`EDITOR_INSPECTOR_WIDTH`
  su(320), `EDITOR_CHAT_WIDTH` su(420), `EDITOR_VIEW_CLUSTER_HEIGHT` su(36),
  `EDITOR_MINIMAP_SIZE` su(240)).
- Move the hard-coded Atlas desk/parchment colours and `ATLAS_DISPLAY_FONT` onto the tokens (visually
  identical).
- `ui-audit.spec.ts` gains region counts as assertions behind `UI_AUDIT_ASSERT=1` (T1-T3, T7).
- **Proves it:** tsc, oxlint, npm test, smoke; screenshots unchanged.

**As built.** `Client/src/theme/editorTokens.ts` holds them and augments the MUI palette, so
`sx={{ bgcolor: 'editor.chrome' }}` works like `background.paper` did: `editor.chrome` /
`chromeBorder` / `glass` / `glassBorder` / `glassBlur` / `glassShadow`, and `atlas.desk` /
`deskGlow` / `deskEdge` / `parchment` / `displayFont`. Three deviations, all deliberate:

- the display serif is the exported constant `DISPLAY_FONT` (and `palette.atlas.displayFont`),
  **not** `theme.typography.display`: MUI v9's `Variant` union is closed, so a `display` entry
  there could never be used as `<Typography variant="display">` anyway. A fourth byte-identical
  copy of the stack turned up in `AtlasScene.ts` and went onto the token too;
- `deskBackground(mode)` reproduces the Atlas viewer's radial gradient exactly (checked character
  for character) because a token can hold a colour but not a gradient;
- `EDITOR_INSPECTOR_WIDTH` is declared but unused until UI2 moves the panel onto it.

The audit writes **`targets.json`** beside `controls.json` - one row per target with `measured`,
`goal` and `pass` - and `UI_AUDIT_ASSERT` takes `1` / `all` **or a comma list of ids**
(`UI_AUDIT_ASSERT=T1,T7`), because nine sessions land these targets one at a time and a bare `=1`
would fail for seven of them. An id names its family, so `T7` covers `T7-publish`. Assertions run
after the last screenshot, so a missed target never costs the run its output.

### UI1 · Calm top bar, view cluster, status bar `M` — ✅ built 2026-11-30 (session 1)

- `EditorTopBar` with 8 controls (D1 b), `EditorTitleBlock` (save state → subtitle), the merged
  `EditorMapMenu`, `HistoryPopover` (steps + snapshots), `PublishSplitButton`.
- `EditorViewCluster` (zoom, fit, grid, minimap, Flat/Globe, eye; globe options as its 2nd row) and
  the `EditorToasts` stack (publish card above the minimap).
- Status bar trimmed + Ctrl+K and ? buttons.
- Key hints read from the keymap (T6, plus a unit test that no menu hard-codes a key).
- **Testids:**
  - `view-menu` stays (D1 b); its `view-menu-*` items keep their ids, and it gains `view-menu-globe`, `view-menu-players`, `view-menu-chat-layout`.
  - `export-options` moves into the Publish menu (2).
  - `snapshots-button` becomes `history-button` + `history-snapshots` (2).
  - `publish-chip` becomes the `data-need` attribute on `publish-button` (2).
  - `globe-switch*` (2), `unexplored-preview` (1), `editor-help` (1) and `save-status` (3) keep
    their ids at the new places.
  - `detail-menu` moves into the Map menu (1).
  - Update: editor-ux, editor-docops, editor-publish, editor-globe-ui, editor-unexplored,
    editor-detail-map, editor-output, atlas-page.
- **Proves it:** the gates; the flows above; `editor-atlas-explore` (AU6 rerun); perf.

**As built.** `EditorTopBar` is Back · `EditorTitleBlock` · `EditorMapMenu` · `EditorViewMenu` ·
`HistoryControls` (undo, redo, ▾ History) · the output split button
(`PublishControls` + `OutputMenuButton`, or `BattlemapSendControls` + the same menu). The canvas's
bottom-right corner is one flex column, `EditorCanvasChrome` (`EditorToasts` → minimap →
`GlobeOptionsRow` → `EditorViewCluster`), which is what makes T7 true by construction rather than
by two components agreeing on insets. Choices this session made, in the plan's own spirit:

- **Seven controls at rest, not eight** - ✦ Map chat is UI8's. A split button's ▾ counts with its
  button, which is §3.7's own rule ("the two ▾ are part of their buttons"); the DOM marks each one
  `data-split-of="<its button>"` so `targets.json` can count it that way and still record the raw
  number. Raw DOM count at rest: 10.
- **Clicking the map name still renames in place**, as it has since ED1a - the ▾ beside it is the
  menu (Rename · Open parent map · Copy link, also on right-click). A menu in front of a rename
  would be a click for nothing, and it keeps `editor-title-button` → `editor-title-input` working.
- **"Publish settings (auto-publish on leave)" is not in the Publish menu**: there is no such
  setting today - publishing on the way out is unconditional - so adding the item would mean
  adding the behaviour. Deferred, not forgotten (it is a one-line store flag when someone wants it).
  **Built in Session 10:** the last item of the ▾ on atlas maps is a "Publish when I leave" switch
  (`output-publish-on-leave`, `useEditorUiStore.publishOnLeave`, on by default so nothing changes
  for a DM who never touches it; off = Back / a link / closing the tab never renders).
- **`view-menu-chat-layout` exists but is disabled** ("Coming soon") so the View menu's shape is
  final before UI8 fills it in.
- The status bar's governor warning stays display-only; "clickable for the reason and Restore
  quality" (§3.8) is not in UI1's bullet list and waits for a session that owns it.
  **Built in Session 10:** `status-governor` is a button; its popover gives the reason, what the
  step does (`STEP_EFFECTS`) and **Restore quality** (`MemoryGovernor.restore`: step 0 at once,
  slow frames and a full GPU cache held off for `RESTORE_HOLD_MS` = 1 min, a full heap or a failed
  allocation still steps down - that is the crash guard). The popover is anchored by position, so
  it stays to say "Full quality is back" after the warning itself goes.
- On battlemaps, "Save to library" and both Universal VTT items moved into the output ▾ (they were
  a second top-bar button and two Map-menu items), keeping `save-to-library`,
  `map-menu-vtt-export` and `map-menu-vtt-import`.
- `History.snapshot()` gained `times`, so the popover can say when a step happened; rewinding is
  repeated `editor.undo()` / `redo()`, never a new mechanism.
- **The first-run card is §3.6's** and came with the rest of the canvas chrome, which closes
  **T4**: "✦ Generate a continent" runs `applyLandmass` with a fresh seed and the defaults in ONE
  click (`empty-generate-continent`), "Options…" is the wizard (`empty-generate-land` keeps its
  id), and the card sits on the glass surface instead of a black pill. The "✦ Describe your
  world…" line waits for the chat.
- Testids: `snapshots-button` → `history-button` (+ `history-popover`, `history-snapshots`,
  `history-steps`, `history-step`, `history-cost`); `publish-chip` → `data-need` on
  `publish-button`; `detail-menu` gone, its items unchanged inside the Map menu; `export-options`
  moved onto the output ▾ so `editor-output.spec.ts` needed no change at all. Updated:
  `editor-docops`, `editor-publish`, `editor-detail-map`, `ui-audit`, and the tour's publish step.

### UI2 · Inspector with tabs `L` — ✅ built 2026-11-30 (session 2)

- `EditorInspector` (Tool · Layers · Style), `ToolHeader` + layer chip (ED5a 8), `toolEssentials.ts`
  + `MoreDisclosure` for every options component, `SelectionCard` (ObjectPropertiesPanel and the
  label, path, territory, pin and shape selections).
- Look + Grid → `StylePanel`.
- Rail refinements (D7, D9).
- `useEditorUiStore` persist v3 (tab, More state per tool, dock width), with a legacy v2 record test.
- The river panel's honest "can't edit yet" line (ED3a 5).
- **Testids:** `look-toggle` (1), `grid-toggle-panel` (1), `grid-panel` (1) become tab + accordion
  ids (`inspector-tab-style`, `style-section-grid`). `tool-options`, `tool-strip` and `tool-*` are
  kept. `layer-panel` stays as the Layers tab body (3 files). Update: editor-look, editor-grid,
  editor-elevation, plus every flow that opens Look or Grid.
- **Proves it:** the gates; editor-* flows; explore spec; perf (panel mount cost on tool switch: no
  new per-frame writes).

**As built.** `EditorInspector` is the `<aside>` now (`EDITOR_INSPECTOR_WIDTH` su(320);
`EDITOR_PANEL_WIDTH` is gone), with three tabs over `EditorToolOptions` / `EditorLayerPanel` /
`StylePanel`. The Tool tab reads: strip → `ToolHeader` (name + key, and the layer chip on the
right) → the selection card → the essentials → `More ▸`. Choices this session made:

- **Essentials are a context, not child inspection.** `editor/core/tools/toolEssentials.ts` is the
  table (pure data, unit-tested: every tool in `TOOL_ORDER` has an entry of ≤ 6 unique ids) and
  `components/editor/ToolFields.tsx` is `<ToolField id="…">`. A tool's controls are spread over
  `EditorToolOptions`' generic sliders *and* its own panel, and both must share ONE disclosure, so
  a field asks the host whether its id is essential rather than the host sorting its children.
  The cost is that an opened "More" reveals the extras **in place** rather than gathered at the
  bottom; the benefit is that the rule holds across component boundaries, which is what the
  acceptance test measures. `editor-atlas-usability.spec.ts` walks every rail tool and fails if
  one shows more than six `[data-tool-field]`s, or shows a `[data-more]` one before More is open.
- **The selection card keeps its own More** on the select tool (`select.selection` in the same
  `toolMoreOpen` map): the tool's essentials are only Box/Lasso and All layers, so Position /
  Rotation / Scale / Colour would otherwise have been buried under the tool's disclosure, which
  is the opposite of §3.4 (5).
- **Tabs unmount rather than staying hidden** (§10's risk row guessed the other way). Everything
  worth keeping - the tab, the open Style accordion, each tool's More - is in the store, so a
  switch costs a cheap re-mount of chrome and never leaves a heavy panel subscribed in the dark.
- **Style's theme tiles are the existing swatch tiles, 2 columns, not W6's rendered thumbnails.**
  A 160 px `renderRegion` per theme is GPU work for a decoration; it is cheap to add later behind
  the same markup if the DM asks for it.
- **Grid visibility did not move into Style.** §3.4 note ⑤ gives it one home, the view cluster's
  `#` (and the View menu by name), so Style › Grid is what the grid *looks like*: type, size, line,
  colour, opacity, offsets, above objects, include in exports.
- **"Dock width" in the bullet list above was not built**: D6 chose fixed tabs at su(320), not the
  resizable splitter of option (b), so there is no dock to size. Store v3 is the tab per mode,
  More per tool and the open Style section.
- **River re-editing stays UI4's**; what landed here is the honest line (`river-no-edit`).
- §6's table named two controls that do not exist: the river's **Taper** (a switch, not a slider -
  `roughness` took the slot) and the elevation **index lines** (there is no such control; contour
  strength sits under More instead). Both are recorded in `toolEssentials.ts`'s comments.
- Testids: `look-toggle`, `grid-toggle-panel`, `look-panel`, `grid-panel` are gone, replaced by
  `inspector-tab-{tool,layers,style}` and `style-section-{coast,water,land,freshwater,finish,grid}`;
  new: `tool-header`, `tool-layer-chip`, `tool-more`, `selection-card`, `selection-more`,
  `style-panel`, `river-no-edit`. Everything else kept its id at its new place. e2e opens a tab
  through `e2e/tests/flows/editorUi.ts`. Updated: editor-look, editor-grid, editor-output,
  editor-floors, editor, editor-atlas-usability, ui-audit (two new shots) and landmass.perf.

### UI3 · Layers, materials, relief and depth `M` — ✅ built 2026-11-30 (session 3)

- `LayerTree` keyboard + context menu (ED9a 13).
- `MaterialList` (reorder/replace live; remove disabled with "coming" until the data change).
- Mark ED9a 1 ✅ here (hill shading exists; D8 b keeps the display controls in the Elevation tool).
- Depth bands, **controls and drawing** (answered 2026-11-30):
  - a shader pass in `terrain.ts` that steps the sea colour by distance from the coast, from the
    existing distance field (flat and globe; `wrapX` respected);
  - look keys `depthBands`, `depthCount`, `depthSpacing`, `depthStyle`, `depthShallow`, `depthDeep`
    (theme defaults; `look.set` automation);
  - a golden pixel test.
  AU5 closes here (painted depth stays later).
- Material removal from the middle of a texture layer (ED3a 4): renumber the slot stores
  `${layer}~m${i}` in one `multiRaster` undo step; the Remove item in the material list becomes live.
- **Proves it:** a new flow `editor-layers-keyboard.spec.ts`; editor-elevation; editor-phase3.

**As built.** `EditorLayerPanel` is a `role=tree` over the pure `editor/core/document/layerTree.ts`
(row order, focus movement, per-layer item counts, what may move or be deleted — unit-tested in
node), with `LayerContextMenu` and `LayerDetailsCard` beside it. Choices this session made:

- **A group's collapsed state is component state**, not the `collapsed` field that already exists on
  `doc.groups[]`. Writing the document would make showing a group an undo step, which is the
  opposite of U4. The document field stays unused.
- **Every key the tree handles stops propagating.** The editor's hotkeys listen on `window` and
  `editorKeyBlocked()` does not block a focused `div`, so without that, Space would hide the layer
  *and* switch tools.
- **"Select everything on this layer" is real on stamps layers and says why elsewhere** (the item is
  disabled with "stamps layers"): labels, paths and territories get their selection in Session 5, and
  a menu item that silently does nothing is exactly what the AU pass was about. "Duplicate layer" is
  disabled with "coming later", as §3.11 says.
- **`depthBands` is a 0..1 strength, and 0 is off.** `LookField` has no boolean kind; rather than add
  one for a single key, the Style switch flips the strength between 0 and 0.45, and the six keys the
  plan names stay six — with the bonus that the DM can tune how strongly the bands tint. Each
  theme's shallow / deep pair comes from its own WD water palette (lightest and darkest), so the
  bands belong to the theme.
- **The band maths live in three mirrored places**: `editor/core/theme/depthBands.ts` is the
  reference (unit-tested, the way `paint/splat.ts` is for the splat shader), and the GLSL and WGSL in
  `engine/shaders/terrain.ts` follow it. Adding the uniforms meant touching all four copies of the
  shared `LookUniforms` struct (terrain WGSL + GLSL, `coastEdge.ts`, `freshwater.ts`) — worth knowing
  before adding the next look key.
- **The Tool tab keeps the swatch grid**; W5's row list (replace / move / remove per row) is the
  Layers tab's. The grid is one of the texture brush's six essentials and a list of rows would fill
  the panel.
- **Material removal renumbers stores, and refuses rather than half-applying.** A locked or hidden
  layer blocks raster edits, so `removeMaterialSlot` / `moveMaterialSlot` check first and notify.
- AU5's other half — painting where the sea is deep — is now `AU9` in `checklist.txt`, together with
  elevation brushes on the globe. The Style panel shows the row, disabled, with the reason.

### UI4 · Canvas interactions `XL`

**Part 1 landed in session 4 (2026-11-30)**: the first five bullets below. **Part 2 landed in
session 5 (2026-12-01)**: selection across layers + smart guides, and river re-edit.

- Territory select/edit rule + live area (ED5a 6, D10).
- Label double-click from any tool (ED6a 5).
- Trace handles + mini-bar (ED6a 7).
- Tip cursor (ED9a 4) and density cursor (ED4a 8).
- Substitution badges (ED8a 4).
- River re-edit (ED3a 5, answered 2026-11-30): `doc.rivers` stores each new river's points and
  settings (migrate keeps old maps raster-only). A placed river becomes selectable, with source/mouth
  handles and its settings in the Selection card. "Re-draw" erases its old footprint and re-runs
  `river.add` in one undo step. Goldens for the river raster are unchanged.
- Selection across layers + smart guides (D11 = a): `objectSelection.ts` per-layer id sets, one undo group
  for a cross-layer transform, guide snapping in a pure, unit-tested module, Alt off. Proves it: editor-select
  flow + a new `editor-guides.spec.ts`; select-drag perf with 50k stamps unchanged.
  - **Built:** every action applies per layer inside one step (`Editor.editObjectsAcross`,
    `beginObjectStrokeOn`); a locked layer anywhere refuses the whole set rather than half-moving it;
    "All layers" defaults ON on atlas maps; a group may span layers. Guide candidates come from two
    STRIPS across the map, not a box round the selection (sharing an x means the other town is
    elsewhere in y), capped at 600 a drag; every line at the winning delta is drawn, so a box that
    lines up three ways shows three; a guide wins its axis over the grid.
  - **River re-edit as built:** `doc.rivers` is a plain optional array (NOT a `VectorCollection` -
    rivers live on a raster layer and are never drawn as vectors), omitted when empty.
    `procgen/riverEdit.ts` subtracts the old river's own coverage, lays the new one and re-lays every
    other river through those tiles, in one `editRasterAsync` + doc patch; `riverEdit.test.ts` pins
    that it lands byte-for-byte where a fresh lay would. Freshwater painted by hand under the old
    course does not come back - the card says so. `core/tools/riverPick.ts` is run by BOTH the river
    tool and V. `Editor.track()` was added: an action that opens its own history group must be inside
    `idle()` / `undo()`'s wait, or undo is simply refused while the group is open.
- **Proves it:** editor-territory, editor-labels, editor-overlays, editor-wd-import + new assertions;
  unit tests for the tip contour and the candidate preview (goldens unchanged: the cursor never
  writes); perf: scatter cursor ≤ 1 ms per move on Iris Xe.

### UI5 · Asset browser `M`

- Drawer anchored to the inspector, Filters popover, **Mine** with Rename / Anchor / Category /
  Delete, Upload › Pack (.zip) (ED4a 9; server zip route + pytest).
- **Proves it:** editor-assets, editor-art, editor-props; catalogue.perf.

### UI6 · Palette, keys, tour `M`

- Palette pickers (layer / theme / floor / use selection / pick on map), the `confirm` field
  (reset-all keys, layer delete, snapshot restore), `cmd.*` key bindings (ED9a 2).
- **Tour rewrite** (`editorTour.ts`), 8 steps, every target present on atlas:

  | # | Target | Title | Text |
  |---|---|---|---|
  | 1 | `editor-canvas` | Your map | Space+drag pans, the wheel zooms, Ctrl+0 fits. |
  | 2 | `editor-rail` | Tools, in the order you build | Shape the world, dress it, then name and share it. Pick a group; its tools appear on the right. *(advances on click)* |
  | 3 | `inspector-tab-tool` | Tool options | The essentials first; More holds the rest. The chip shows which layer you're drawing on. |
  | 4 | `inspector-tab-layers` | Layers | Arrow keys move, Space hides, right-click for more. |
  | 5 | `inspector-tab-style` | Style | Themes, coast, water depth, relief and the grid. |
  | 6 | `view-cluster` | View | Zoom, grid, minimap, globe, and the eye: see what players see. |
  | 7 | `publish-button` | Publish | Sends the map to the Atlas page. The dot tells you when it's out of date. |
  | 8 | `status-palette` | Find anything | Ctrl+K runs any command by name; ? lists every key. |

  (Battlemap: 6 = view cluster with Lighting, 7 = `send-to-map`.) Each step's target must exist, and
  a unit test resolves every target against a testid list exported by the components.
- **e2e for the first-open auto start (ED9a 11):** a flow opens a fresh project with
  `navigator.webdriver` overridden (the tour skips under webdriver) and asserts step 1 shows, Esc ends
  it, and a reopen does not show it again.
- **Proves it:** editor-ux (+ the new tour flow); paletteForms unit tests for the pickers.

### UI7 · Atlas page `M`

- Full-bleed hero with overlaid header (D13), one GM/Players eye, Edit map ▾, the "New map" tile,
  card menu with Rename / Duplicate / Save as template / Delete and the stale dot (ED9a 9),
  Present (D14).
- **Testids:** `atlas-view-switch` kept; the player-preview toggle keeps its id.
- **Proves it:** atlas-page, atlas-globe flows (+ the card actions); `atlas.perf.spec.ts` unchanged.

### UI8 · Map chat (coming soon) + Activity `M`

- `ChatDock` in its three layouts (In the panel = default, Beside the map, Full screen; D15) with the header tabs, `ChatComposer` (typing, paste/drop/attach with roles, scope, the
  preview switch; send disabled), the static sample conversation with every card state, the ✦ button
  with its "soon" badge (D18), the first-run card's chat line.
- **Activity log live** (ED1ba 5): the `rendererHost` ring buffer + History group sources.
- **Proves it:** a new flow `editor-chat-mock.spec.ts` (dock opens, sample renders, send disabled,
  Activity lists a palette run and an automation batch); the gates; perf (dock closed = zero cost; dock
  open adds no per-frame work).

### UI9 · Map chat goes live: 1 + 3 `L`

- Backend `/ws/map-chat`: the Claude Agent SDK drives the local Claude Code (D16). Each conversation is
  one resumable session, and its id plus the messages are stored per map (new table
  `map_chat_sessions`, alembic). Only WorldWatcher's tools are allowed.
- The tools (§5.10b): `propose_plan`, `editor_query` (relayed to the open editor), `sketch_to_land`
  (OpenCV), `reference_to_regions`, `place_names`, `pick_assets`.
- New commands: `land.fromImage` (and `elevation.fromImage` / `colour.fromImage` if cheap);
  `view.screenshot` for "Let Claude look".
- Editor work:
  - `chatVocabulary.ts`;
  - plan validation with `registry.check()`;
  - Preview / Keep / Discard;
  - step-by-step take-back by local replay (§5.5b);
  - `runBatch` cancellation (Stop);
  - the `'chat'` history source;
  - the W23 setup and error states;
  - Settings › Map chat.
- **Proves it:**
  - a pytest for the tool layer (no model call: tools run directly);
  - `editor-chat.spec.ts` driving the WS with a **recorded** plan, so no tokens are spent in CI, for
    preview, untick, re-roll, keep-as-one-step and keep-as-separate-steps;
  - a manual check with your Claude Code.

### UI10 · Claude's own generators (opt-in, option 4) `M`, low priority

- The per-chat switch, Allow / Deny prompts in the chat, the scratch folder, and results as plan
  steps (§5.10b).
- **"Save as a generator":** turns a script into a named WorldWatcher tool.
- **Proves it:** a pytest that a script can't write outside its folder and that a denied command
  never runs; a flow with a recorded plan.

### Later (own plan)

Painted sea depth (negative elevation), and the battlemap pass of this redesign.

### Progress

| Phase | Status |
|---|---|
| UI0-UI10 | Tracked per session in [Sessions](#sessions-read-only-this-to-know-what-to-run-next) at the top of this file |

---

## 10. Risks

| Risk | Mitigation |
|---|---|
| Moving controls breaks many e2e flows at once | One phase per area. Each phase lists its testid moves, and ids are kept wherever the control survives |
| The Map menu becomes a junk drawer | Sections with headings; every item is also in Ctrl+K; the menu is audited against T5 |
| Hidden "More" makes options harder to find | Essentials chosen from usage (the explore spec + this audit); More is remembered open per tool; search in Ctrl+K reaches every option command |
| The view cluster covers map content bottom right | It is small (su(36) high) and glass; Tab hides the panels but keeps the cluster; it can be dragged to another corner (remembered) |
| The chat mock reads as broken | "Preview" badge, an explicit banner, and *Example* tags; the Activity tab is real so the dock has a job today |
| The tab switch costs a mount per switch | Tabs stay mounted after first open (hidden), so state survives and the switch costs a style change |
| Theme thumbnails cost GPU time | 160 px `renderRegion` on idle, cached by look hash, never during a stroke |

---

## Appendix · Running the sessions unattended

**Start (one command, in PowerShell, from the repo folder):**

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\run-plan.ps1           # -DryRun shows what would run
```

**Before you start:**
- PostgreSQL is running (the runner checks).
- The repo is clean and on `main`.
- Nothing else is editing the repo or using the GPU.
- The PC is plugged in. The runner keeps it awake.

**What it does:**
- Backs up the DB first (`-NoBackup` skips).
- Runs every unfinished row of the Sessions table in order, each as a fresh
  `claude -p … --dangerously-skip-permissions` session.
- Each session builds its part, runs the gates, commits and pushes to `main`, then marks its row ✅.
- Waits out Claude usage limits (up to 12 h) and continues.
- Retries a failed session once, telling it to continue the earlier work.
- Session 10 runs only if a row lists leftovers.

**Watch it:**
- the Sessions table's Status column;
- `git log`;
- the console;
- `logs\plan-runner\` (one log per session plus a run log, git-ignored).

**Stop it:**
- create `logs\plan-runner\STOP` to stop after the current session;
- or press Ctrl+C to stop now.

The same command resumes at the first unfinished row.

**Time and usage:** about 40-55 h of running, spread over days by usage-limit waits. Each session
starts by reading the large CLAUDE.md, about 78k tokens before any work.

### When it stops: what to do (flow + commands)

Every command below is typed in **PowerShell, in the repo folder**. If you opened a new window,
type this first:

```powershell
cd "C:\personal\Dungenons and Dragons books\WorldWatcher"
```

**Step 1: find out why it stopped.** The runner beeps when it stops. Read the **last coloured lines**
in its window, then follow the matching branch:

```
                    ┌──────────────────────────────────────────────┐
                    │  The runner stopped (beep).                  │
                    │  Read the LAST red / yellow lines it printed.│
                    │  Window gone? See "Window closed" in T2.     │
                    └──────────────────────┬───────────────────────┘
                                           │
     ┌───────────────────┬─────────────────┼──────────────────┬──────────────────────┐
     ▼                   ▼                 ▼                  ▼                      ▼
┌──────────┐   ┌──────────────────┐ ┌──────────────┐ ┌─────────────────┐ ┌────────────────────┐
│ "Nothing │   │ "Session N needs │ │ "Session N   │ │ "Usage limit    │ │ Anything else      │
│  to run. │   │  you: <reason>"  │ │  failed 2    │ │  still hit"     │ │ (PostgreSQL, git,  │
│  All     │   │                  │ │  times"      │ │                 │ │  STOP file, closed │
│  done."  │   │                  │ │              │ │                 │ │  window...)        │
└────┬─────┘   └────────┬─────────┘ └──────┬───────┘ └────────┬────────┘ └─────────┬──────────┘
     ▼                  ▼                  ▼                  ▼                     ▼
  FINISHED.          Go to [A]          Go to [B]       Wait a few hours,      Find the message
  Nothing to do.                                        then run C1 again.     in table T2.
```

**[A] "Session N needs you"**: the session hit something only you can do.

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ A1. Read the reason: the red line in the runner's window, or row N's Status at the   │
│     top of this file. Note N, the session number.                                    │
└───────────────┬───────────────────────────────┬──────────────────────────┬────────────┘
                ▼                               ▼                          ▼
┌──────────────────────────────┐ ┌──────────────────────────────┐ ┌─────────────────────┐
│ Can YOU fix it yourself?     │ │ Does the session need an     │ │ Don't want this     │
│ e.g. start a service, free   │ │ ANSWER from you? e.g. a      │ │ session at all?     │
│ disk space, sign in, install │ │ question, a design choice    │ │                     │
└──────────────┬───────────────┘ └──────────────┬───────────────┘ └──────────┬──────────┘
               ▼                                ▼                           ▼
┌──────────────────────────────┐ ┌──────────────────────────────┐ ┌─────────────────────┐
│ A2. Fix it.                  │ │ A2. Type C4 (-Talk N).       │ │ A2. Skip it:   C3   │
│ A3. Run on:            C2    │ │     The session's chat opens │ │                     │
│    (resets row N, commits,   │ │     IN THE SAME WINDOW (see  │ │ (row N becomes ⏭,   │
│     continues the work)      │ │     the picture below).      │ │  the runner moves   │
│                              │ │ A3. Type your answer at the  │ │  to the next row)   │
│                              │ │     > prompt, press Enter.   │ │                     │
│                              │ │ A4. Optional: type C5 so it  │ │                     │
│                              │ │     finishes the session now.│ │                     │
│                              │ │ A5. Type  /exit  and press   │ │                     │
│                              │ │     Enter. The runner then   │ │                     │
│                              │ │     carries on by itself.    │ │                     │
└──────────────┬───────────────┘ └──────────────┬───────────────┘ └──────────┬──────────┘
               └────────────────────────────────┼────────────────────────────┘
                                                ▼
                       The runner carries on with the next unfinished session.
```

**What C4 looks like: where you type.** C4 turns the PowerShell window into Claude Code's normal
chat for that session. Everything is in this one window:

```
 PowerShell window after typing:  ...
un-plan.ps1 -Talk 4
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ Opening session 4 in this window. Scroll up to read its last message (its question). │
│                                                                                       │
│  ● (earlier work of session 4 scrolls past here: files it edited, tests it ran)       │
│                                                                                       │
│  ● Session 4 is blocked. The territory editing flow needs a decision:                 │ ◄─ ITS QUESTION
│    should Ctrl+click start a new territory inside another one, or select it?          │    (its last
│    I set the row to "needs you" and stopped.                                          │     message)
│                                                                                       │
│ ╭───────────────────────────────────────────────────────────────────────────────────╮ │
│ │ > Ctrl+click starts a new one. Carry on.▌                                         │ │ ◄─ YOU TYPE HERE,
│ ╰───────────────────────────────────────────────────────────────────────────────────╯ │    then press Enter
│   ? for shortcuts                                                                     │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

- It answers and keeps working in the same window. You can type more messages the same way, at
  the same `>` box.
- When you're done, type `/exit` in that box and press Enter. Claude Code closes, and the runner
  commits anything unsaved and moves on.
  - If the session finished (row ✅), the runner goes to the next session.
  - If it didn't finish, the runner starts a fresh session that continues the work.
- Can't scroll? The question is also in the row's Status (top of this file) and in the runner's last
  red line.

**[B] "Session N failed 2 times"**: it stopped twice without finishing and without saying why.

```
┌────────────────────────────────────────────────────────────────────────────────┐
│ B1. Type C4 (-Talk N). At the > prompt type:                                   │
│     Why did you stop? What is left in this session?                            │
└───────────────────────┬──────────────────────────────────────┬─────────────────┘
                        ▼                                      ▼
        ┌──────────────────────────────┐        ┌───────────────────────────────┐
        │ It can finish with your help │        │ It was a one-off (a crash, a  │
        │ → answer it, type C5,        │        │ flaky test) → type  /exit     │
        │   then  /exit                │        │ (the runner retries it)       │
        └──────────────────────────────┘        └───────────────────────────────┘
```

**T1: the commands** (copy them as they are; replace `N` and `<id>`):

| # | Use it to | Type this |
|---|---|---|
| C0 | Go to the repo folder (a new window always starts elsewhere) | `cd "C:\personal\Dungenons and Dragons books\WorldWatcher"` |
| C1 | Start, or carry on where it stopped | `powershell -ExecutionPolicy Bypass -File .\scripts\run-plan.ps1` |
| C2 | Carry on after you fixed a "needs you" or a failure (resets row N to ⬜, commits, runs on) | `powershell -ExecutionPolicy Bypass -File .\scripts\run-plan.ps1 -Unblock N` |
| C3 | Leave session N out (marks it ⏭, runs on) | `powershell -ExecutionPolicy Bypass -File .\scripts\run-plan.ps1 -Skip N` |
| C4 | Open the stopped session's chat in this window to answer it; after `/exit` the runner carries on by itself | `powershell -ExecutionPolicy Bypass -File .\scripts\run-plan.ps1 -Talk N` |
| C5 | Typed at the `>` prompt inside C4: tell it to finish now | `Finish Plan/11 Session N now: complete the remaining work, run the gates, set the row to ✅ with today's date, commit and push.` |
| C6 | Only if C4 says it has no session id: pick the session from Claude Code's list (choose "Run Plan/11-ui-redesign.md Session N" with the arrow keys and Enter) | `claude --resume` |
| C7 | See what would run, without running anything | `powershell -ExecutionPolicy Bypass -File .\scripts\run-plan.ps1 -DryRun` |
| C8 | Stop after the current session finishes | `New-Item .\logs\plan-runner\STOP` |
| C9 | See progress (the Sessions table rows) | `Select-String -Path .\Plan\11-ui-redesign.md -Pattern '^\| \*\*\d+\*\* \|'` |

**T2: other messages that stop it** (they all print before any session starts, so nothing is lost):

| You see | Why | Type this, then C1 |
|---|---|---|
| `PostgreSQL is not answering on …` | The database isn't running | In an **admin** PowerShell: `Get-Service *postgres* \| Start-Service` |
| `The working tree has uncommitted changes` | A session was cut off mid-work (closed window, restart, Ctrl+C), or you edited files | Keep the half-done work so the next session continues from it: `git add -A; git commit -m "WIP: interrupted session"` |
| `On branch 'x'` | The repo isn't on main | `git checkout main` |
| `git pull --ff-only failed` | main was changed elsewhere and the two diverged | `git pull --rebase origin main`. If it reports conflicts: C4 for the last session, then type "resolve the rebase conflicts" at its `>` prompt |
| `claude (Claude Code) is not on PATH` | Claude Code is missing in this window | Open a new PowerShell window (C0). If it's still missing: `npm install -g @anthropic-ai/claude-code`, then run `claude` once to sign in |
| `STOP file found` | You asked it to stop (C8) | Nothing: C1 removes the STOP file and runs on |
| `Usage limit still hit after … min` | Your Claude plan's limit lasted more than 12 h | Wait, then C1 |
| `Session N, attempt A: STUCK (...)` | The watchdog found the session waiting on nothing (a timer with no agent running, or no output for 60 min). It saves the work as a WIP commit and retries by itself | Nothing. Only if it then says "failed 3 times", go to [B] |
| **Window closed / PC restarted / Ctrl+C** | The runner was cut off | C0, then C1. If C1 says "uncommitted changes", use that row of this table first |
