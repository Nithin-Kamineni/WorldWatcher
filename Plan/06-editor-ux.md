# 06 · Editor UX

[← Plan index](README.md)

The editor should feel like a *tool*, not a web form. These are the layouts, interactions
and standards that make it "refined and well usable".

## 1. Screen layout (desktop, ≥ 1280 px wide)

```
┌──────────────────────────────────────────────────────────────────────────────────────────────────┐
│ ◀ Atlas  Eboron ▸ Northern Reaches   [Atlas|Battle]   ↶ ↷  History   Theme ▾  Snapshot  Export ▾ │  TopBar
│                                                          ● saved 3 s ago      ⌘K  ?  ⚙          │
├────┬────────────────────────────────────────────────────────────────────────┬────────────────────┤
│ 🌊 │                                                                        │ TOOL OPTIONS       │
│ ⛰ │                                                                        │ Texture brush      │
│ 🖌 │                                                                        │ ○ ● ☁  tip         │
│ 🌲 │                                                                        │ Size     ▭▭▭▭▭ 128 │
│ ✎  │                                                                        │ Opacity  ▭▭▭▭  0.8 │
│ ⬠  │                     CANVAS  (Pixi)                                     │ Flow     ▭▭▭   0.5 │
│ T  │                                                                        │ Material  [grid]   │
│ ✨ │                  ◯ ← true-size brush cursor                             ├────────────────────┤
│ #  │                                                                        │ LAYERS             │
│ 🧱 │                                                                        │ ▾ Labels           │
│ 📍 │                                                                        │   👁 🔓 Cities  ▒▒ │
│────│                                                                        │ ▾ Objects          │
│ ↖  │                                                                        │   👁 🔓 Forests(812│
│ ✋ │                                                         ┌──────────┐   │   👁 🔒 Towns (34) │
│    │                                                         │ minimap ▭│   │ ▾ Terrain          │
│    │                                                         └──────────┘   │   👁 🔓 Grass&Sand │
├────┴────────────────────────────────────────────────────────────────────────┴────────────────────┤
│ 8192×4096 · 1 px = 0.21 mi · x 2210 y 980 · zoom 125% · Layer: Grass & Sand · B Texture brush    │  StatusBar
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Left: tool rail.** One icon per *tool group*. Clicking it activates the group's last
  used tool; a flyout shows the group's other tools. Picking a tool also selects (or offers
  to create) a layer of the right type. That's Wonderdraft's "layer decides tools" idea
  turned around, so you never paint on the wrong layer by accident.
- **Right, top: tool options.** The same position for every tool, and values are remembered
  per tool (`useEditorUiStore`).
- **Right, bottom: layers.** Inkarnate-style typed layers inside Wonderdraft-style fixed
  groups ([03 §3](03-feature-spec.md#3-layers)). Drag to reorder within a group, plus a
  per-layer "…" menu.
- **The asset browser** opens as a wide drawer over the right panel when a stamp or scatter
  tool is active: search, packs, sets, ★ favorites, recent, thumbnails at 96/128/160 px.
- **The history panel** is a popover from the TopBar: a list of named steps; click one to
  rewind.
- `Tab` hides all panels; `F` toggles fullscreen.
- Every chrome size goes through `su()` / `theme/layout.ts`; the **canvas is never scaled**
  by UI scale (the same rule as the map page).

### Battlemap mode differences

```
 Tool rail adds:  🧱 Walls/Doors   💡 Lights   ▦ Grid (on by default, in squares)
 StatusBar:       30 × 20 squares · 140 px/sq · 5 ft/sq · cursor at C7
 TopBar adds:     [Send to campaign map ▾]  (campaign, map, floor)  ·  [Save to library]
 Default groups:  Floor (texture paint) · Walls/Shapes · Props (stamps) · Lights & Filters · Grid
```

### Atlas mode differences

```
 Tool rail adds:  📍 Pins   ⬠ Territories   🧭 Compass/Scale/Frame
 StatusBar:       units (1 px = 0.42 mi)
 TopBar adds:     [Detail map from selection]  ·  [Set as world's hero map]
```

## 2. Tool groups and hotkeys

| Group | Tools (hotkey) | Notes |
|---|---|---|
| Navigate | Select/transform **V** · Pan **H** (or hold Space) · Zoom **Z** | Middle-drag always pans; wheel zooms to the cursor |
| Land & water | Land brush **B** (in the Land group) · Erase **E** · Raise/Lower coast **R** / **Shift+R** · Lasso **L** · Landmass wizard **Ctrl+G** · Lake **K** · River **Shift+K** | |
| Paint | Texture brush **B** · Colour brush **Shift+B** · Fill **G** · Eyedropper **I** (or hold Alt) | `B` picks the brush that fits the active layer |
| Objects | Stamp **S** · Scatter **T** · Area fill **Shift+T** · Object eraser **E** | Asset browser **A** |
| Paths & shapes | Path **P** · Shape **U** · Edit points **Shift+P** | **Enter** finishes, **Esc** cancels, **Backspace** removes the last point |
| Regions | Territory **Y** (hold Shift to snap to the coast) | |
| Text | Label **X** · Box/cartouche **Shift+X** | Double-click a label to edit it in place |
| Overlay | Grid toggle **#** · Measure **M** · Trace image (menu) | |
| Battle | Wall **W** · Door **D** · Light **O** | |
| Atlas | Pin **N** | |

| Global | Keys |
|---|---|
| Brush size / strength | `[` `]` / `Shift+[` `Shift+]` |
| Undo / redo | `Ctrl+Z` / `Ctrl+Shift+Z`, `Ctrl+Y` |
| Copy / paste / duplicate / delete | `Ctrl+C` / `Ctrl+V` / `Ctrl+D` / `Del` |
| Nudge | Arrow keys (1 px), Shift (10 px), Ctrl (one grid cell) |
| Zoom fit / 100% / in / out | `Ctrl+0` / `Ctrl+1` / `Ctrl+=` / `Ctrl+-` (in-canvas, not browser zoom) |
| Save / export | `Ctrl+S` / `Ctrl+E` |
| Panels / fullscreen / palette | `Tab` / `F` / `Ctrl+K` |
| Layer focus | `Alt+1…8` jumps to group 1…8 |

Hotkeys can be remapped in Preferences (P1) and are listed by `?`.

## 3. Interaction standards (definition of done for every tool)

| # | Standard | How we check it |
|---|---|---|
| U1 | **No lag**: the first dab appears on the next frame; strokes follow the pointer with coalesced events | Perf test in the e2e flow (frame timing) |
| U2 | **True-size cursor**: the brush circle matches the footprint at every zoom; the scatter cursor shows its density | Visual check + unit test on cursor radius math |
| U3 | **Ghost preview** for stamps, paths, shapes, walls, regions before you commit | Manual and screenshot test |
| U4 | **Undo everything**: every action, including option changes that alter content and layer operations, is one undo step with a readable name ("Paint Grass & Sand", "Place 46 trees") | `History.test.ts` + flow test |
| U5 | **Remembered options** per tool, across reloads | Store test with a legacy record (`CLAUDE.md`: tolerate older persisted records) |
| U6 | **Tooltips** with name, hotkey and one line; disabled controls say *why* | Review |
| U7 | **Never lose work**: autosave, unload guard, 409 conflict dialog ("This map changed in another tab — Reload / Keep mine as copy") | Flow test |
| U8 | **Fast big actions show progress**: landmass, export, opening an 8K project; cancel where possible | Flow test |
| U9 | **Empty states** that teach: an empty canvas shows "Paint land (B) or generate a continent (Ctrl+G)" | Review |
| U10 | **Right-click** context menu on objects, labels, paths, regions and pins | Review |
| U11 | **Snapping** (grid, guides, object edges, coastline) that can be switched off by holding Alt | Unit tests on snap math |
| U12 | **Keyboard-complete**: every tool and every panel action is reachable without the mouse | Review |

## 4. Hardware consent and performance UI

| Where | What you see |
|---|---|
| First time the editor or the Pixi play map opens | The **"Use this PC's graphics card?"** dialog ([04 §2.1](04-engine-and-architecture.md#21-first-run-hardware-consent)): detected GPU, CPU threads and RAM, a suggested profile, Allow or Not now |
| Settings > Performance | Profile (High / Balanced / Low), GPU cache size, undo RAM and disk caps, Force WebGL2, show the performance HUD, run the benchmark again |
| StatusBar (only when it happens) | A **"Performance mode"** chip when the Memory Governor lowers quality; click it for the reason and a "Restore quality" button |
| Toasts | "Graphics restarted, nothing was lost" after a context loss · "Recovered N unsaved changes" after a crash |
| Settings > Automation (desktop shell) | Turn the AI automation bridge on or off, show or reset its token, see the log of automated commands. Automated steps show in the history panel tagged "via automation". |
| Long jobs | Progress with cancel: landmass, export, imports, pyramid builds. These run in a worker or the local backend, and the canvas stays interactive. |

## 5. New-map dialog

```
┌ New map ───────────────────────────────────────────────────────────┐
│ Mode   (●) Atlas map   ( ) Battlemap                               │
│ ─ Atlas ─────────────────────────────  ─ Battlemap ─────────────── │
│ Size   [8192] × [4096] px  🔗  presets ▾  Squares [58] × [58]      │
│        8K (default) · 4K · 2K · A3 300dpi  px/square [140] (VTT)   │
│ Units  1 px = [0.5] [mi ▾]                 5 ft per square         │
│ Start  ( ) Blank water  (●) Generate   Floor material [Stone ▾]    │
│        ( ) From template ▾  ( ) Detail of: [parent map ▾] [rect]   │
│ Theme  [Adventure ▾]  Asset packs [✓ Default ✓ Gothic ✓ Tang …]    │
│                                              [Cancel]  [Create]    │
└────────────────────────────────────────────────────────────────────┘
```
