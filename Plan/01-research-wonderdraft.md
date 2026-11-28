# 01 · Research: Wonderdraft 1.1.8.2

[← Plan index](README.md)

I launched the installed copy and tried every layer, tool, dialog and menu on a fresh
4096 × 2048 map with the "Adventure" theme. Everything below was observed directly.

## 1. What's inside the install

| Fact | Value | Why it matters |
|---|---|---|
| Engine | **Godot 3.0** (`GDPC` header in `Wonderdraft.pck`) | A 2D scene-graph engine on OpenGL. It's one of the options weighed in [04](04-engine-and-architecture.md#1-engine-choice). |
| Install size | 338 MB. The `.pck` resource pack is 161 MB. | All the art is packed inside the `.pck`; there are no loose PNGs. |
| Files in the pack | 2,404 | See the breakdown below |
| User folder | `%APPDATA%\Wonderdraft\` holding `assets\` (custom packs), `themes\`, `maps\` (+ `backup\`) and `config.ini` | Custom asset packs use a folder format the community shares (cartographyassets.com), so we can import those too. |
| Defaults (`config.ini`) | 4096 × 2048 map, "Adventure" theme, symbol scale 1.0 | |

### Asset inventory (from the pack index)

| Category | Files | Sub-sets (examples) |
|---|---|---|
| Mountains (`sprites/mountains`) | 402 | inked / penned / penciled / brushed-colored / playful mountains and hills; clouds (comic, swirl, sketch, fluffy) in colour and mono |
| Symbols (`sprites/symbols`) | 338 | colored_town, paper_town, farm_village (colored and paintable), rocks_and_more, cliffs, compass_roses, wall_stone, wall_boulders, custom_colors |
| Trees (`sprites/trees` + `textures/trees`) | 324 + 324 | inked, penciled and hatch oak / pine / ash / shrub / palm, playful cypress and grass, marshy grass, toon cactus, HD sets. Each sprite has a matching *texture* - found in Phase 0A to be **byte-identical to the sprite**, not a colour mask: Wonderdraft tints trees in `colorize.shader` (desaturate, then mix with the sampled ground colour). |
| Bonus packs | 164 / 140 / 112 | **Tang Dynasty by Chan**, **Arabia by Chan**, **Gothic Horror** |
| Ground textures | 6 | Black & White, Equirectangular, Feudal, Paper, Vintage, Worn |
| Water textures | 7 | the same plus Imagination |
| Path styles | 10 | solid, outlined, dash, dash-dot, dash-dot-dot, circle, double, hash marks, directional, blended |
| Region borders | 4 | solid, dash, dark dot, gradient |
| Frames (9-patch) | 18 | Celtic dotted/leaves/woven, checkered, double pen, entwined corner, hatch, old ink, solid line (opaque and transparent) |
| Boxes / cartouches (9-patch) | 7 | checkered, double pen, entwined corner, fancy paper, old ink, solid line |
| Water patterns | 3 | dashes, hatch, hatch 2 (for the coastline style) |
| Shaders | 12 | landmass, freshwater, colorize, custom_colors (×3), additive, font / outline / SDF, label glow, label blur |
| Tool scripts | 35 | box, path, river, lake, landmass (brush / lasso / raise / paint), territory, label, windrose, grid, frame, scale, measuring, trace, sprite brush and eraser, rasterizer… |

> We will write **our own** shaders and tools. The script and shader names only tell us
> which features exist. The asset pipeline (extract → convert → index) is in
> [05 §4](05-data-model-and-integration.md#4-wonderdraft-asset-pipeline).

## 2. Screen layout

![Editor, blank map on the Land layer](screenshots/wonderdraft/03-editor-blank-land-layer.jpg)

```
┌ Menu  New Open Save Import Export Theme Assets Undo Redo Help ─────────── pan  zoom 53% ┐
├────────┬────────────────────────────────────────────────────────────┬───────────────────┤
│ 👁Water │                                                            │ [✨FX] [⚙ Tool]   │
│ 👁Land  │                                                            │ [≡ Layers]        │
│ 👁Paths │                         MAP CANVAS                         │───────────────────│
│ 👁Symb. │                                                            │  options of the   │
│ 👁Regns │                                                            │  active tool      │
│ 👁Label │                                                            │  (sliders, swatch │
│ 👁Ovrly │                                                            │   palettes, asset │
│────────│                                                            │   grids)          │
│ tools  │                                                            │                   │
│ of the │                                                            │                   │
│ active │                                                            │ » collapse panel  │
│ layer  │                                                            │                   │
└────────┴────────────────────────────────────────────────────────────┴───────────────────┘
```

- **There are 7 fixed layers, and each one has its own tools.** Picking a layer swaps the tool
  column. This is the core idea of the UI, and it keeps each toolset small.
- The right panel has up to three tabs: **✨ Theme FX** (global look), **⚙ Tool options [D]**
  and **≡ Layers** (sub-layer management where that applies).
- Tooltips show hotkeys, e.g. *Tree Brush [T]*, *Label Tool [L]*, *Tool Options [D]*.

## 3. New map

| Settings tab | Assets tab |
|---|---|
| ![New map](screenshots/wonderdraft/01-new-map-dialog.jpg) | ![Asset packs](screenshots/wonderdraft/02-new-map-asset-packs.jpg) |
| Width and height (linked), template, landscape/portrait, theme | Choose which packs to load per map: Symbols, Other Assets, Arabia, Gothic Horror, Tang Dynasty, Custom |

## 4. The Land layer

| Tool | Screenshot | Options |
|---|---|---|
| **Landmass Wizard** | ![](screenshots/wonderdraft/04-landmass-wizard-options.jpg) | Pattern (Uniform…), Roughness, Detail, Water Level, Seed (with override), **Generate**, **Invert** |
| Result | ![](screenshots/wonderdraft/05-generated-landmass.jpg) | A procedural continent and islands appear instantly, with hatched coastlines, a coastal glow and outlines |
| Land brush / erase / raise / lower / paint / lasso | ![](screenshots/wonderdraft/11-land-tools-panels.png) | Brush & erase: Size. **Raise / Lower coast**: Brush size and Roughness, which push the coastline out or in with noise. **Ground colour painter**: 3 brush tips (soft, hard, cloud), Size, Opacity, Velocity, Fill, Filter, Manual colour, palette. **Lasso**: Fill, Erase, Cut, Copy, Paste, Mirror. |
| Ground colour painter | ![](screenshots/wonderdraft/08-ground-color-painter.jpg) | Paints *tint* over the land. The **Filter** lets you choose what gets tinted: Ground, Symbols, Trees, Mountains. Trees placed later pick up the colour underneath them (the "paintable" assets). |
| Land brush (detail) | ![](screenshots/wonderdraft/06-land-brush.jpg) | |
| Raise (detail) | ![](screenshots/wonderdraft/07-land-raise-roughness.jpg) | |
| Lasso | ![](screenshots/wonderdraft/09-land-lasso-select.jpg) | |

## 5. Theme FX (global)

![Theme FX panel](screenshots/wonderdraft/10-theme-fx-panel.jpg)

Water texture · Ground texture · **Coastal FX distance** · **Landmass outline blend** ·
**Vignette strength** · **Coastline style** (hatch pattern, …) · Coastline colour ·
Landmass outline colour · Freshwater colour · Freshwater outline colour · **Color grading**
(gradient map).

| Themes dialog | |
|---|---|
| ![Themes](screenshots/wonderdraft/25-theme-dialog.jpg) | A theme is a named bundle of all of the above, plus palettes, path colour, symbol custom colours and label presets. "Apply filter" checkboxes let you apply only part of a theme. **Save As** makes your own. |

## 6. The Water layer

| Panels | |
|---|---|
| ![](screenshots/wonderdraft/12-water-tools-panels-a.png) | 1 **Water style**: Hue, Saturation, Value, Stain amount, randomise mirrors and offsets. 2 **River**: Width, Roughness, **Meander distance**, *river source fade-in*. 3 **Lake**: Size, Roughness, Detail. 4 **Freshwater brush**: Size, Roughness. |
| ![](screenshots/wonderdraft/13-water-tools-panels-b.png) | 5 **Freshwater eraser**. 6 **Water colour painter** (same as the ground painter). 7 **Windrose / rhumb lines**: Colour, Directions (16), Line width, Inner/Outer radius, Fade out, Inner circles. 8 **Select**. |
| ![](screenshots/wonderdraft/14-river-meander-lake.png) | A river drawn from 6 clicks. The meander is procedural, and the source fades in. A lake sits on the right. |
| ![](screenshots/wonderdraft/15-windrose-rhumb-lines.jpg) | Rhumb lines radiating from a windrose point |

## 7. The Paths layer

![Path tool](screenshots/wonderdraft/16-path-tool-spline-styles.jpg)

Click to add spline points, with a live preview following the cursor. Options: colour,
width, roughness (hand-drawn wobble), **Draw over symbols**, and **10 styles** (solid, dotted,
dashed, dash-dot, directional arrows, double, hash, thick…). There's a separate move/edit tool.

## 8. The Symbols layer

| | |
|---|---|
| ![](screenshots/wonderdraft/17-tree-brush-mountain-palette.jpg) | **Tree brush [T]** and **Mountain brush** are scatter brushes: Symbol scale, **Placement rate**, **Placement density**, **Spray brush**, palette. The trees on the green paint took on the green tint. |
| ![](screenshots/wonderdraft/18-symbol-tool-advanced.png) | **Symbol tool**: scale, **3 custom colours** (recolour masks), Advanced: Mirror, **Shuffle symbols**, Rotation, Outline width and colour, Set filter, **Search**, palette (bridges, cracks, dragons, sea monsters, ships, castles…). The **Layers** tab turns on *Layer management*. |
| ![](screenshots/wonderdraft/19-symbols-placed-layer-management.jpg) | **11 symbol sub-layers** (−5 … Default … +5), each with Visible and Lock. A castle has been placed. |

The **symbol eraser** and **select/move** (transform) tools finish the layer.

## 9. The Regions layer

![Territory tool](screenshots/wonderdraft/20-territory-region-tool.jpg)

**Territory tool**: click a polygon. Options: Colour, Border width, Inner opacity,
**Smoothing**, Sorting adjustment, 4 border styles. It shows the **area in miles² and px²**,
and has **Calculate coast snapping**: hold Shift while placing points to snap to the coastline.

## 10. The Labels layer

![Label tool](screenshots/wonderdraft/21-label-tool-curved-text.jpg)

**Label tool [L]**: Layer, **Presets** (Town, …; add or remove), Font (IM Fell DW Pica…),
Size, Colour, Sharpen, **Outline** (width and colour), **Glow**, Align, **Curvature**, Letter
spacing, **Name generator** (Settlements…), Delete. There's also a move-label tool and a
**Box tool** for cartouches and text boxes (tint, scale, 9-patch styles; first panel below).

## 11. The Overlay layer

| | |
|---|---|
| ![](screenshots/wonderdraft/22-box-and-trace-panels.png) | **Box tool** (left). **Trace image** (right): load a reference image, with Scale, Opacity, Rotation, Blend mode, Sorting (above or below everything). |
| ![](screenshots/wonderdraft/23-grid-frame-scale-measure-panels.png) | **Grid**: None / Square / Flat hex / Pointed hex, Layer, Size, Line width, Colour. **Frame**: Enable, Tint, Scale, 17 styles. **Scale bar**: size, segments, line width, 3 colours, segment distance, unit label (Miles), numbers display, font, size, colour, outline. **Measure**: colour, map-scale units, measure area, interval, clear. |
| ![](screenshots/wonderdraft/24-composed-map-hex-grid-frame.jpg) | Everything together: generated landmass, ground tint, forest, mountain range, castle, territory, curved label, rhumb lines, flat-hex grid and an ornate frame (tool panel collapsed). |

## 12. Menus, export and project features

| Main menu | Export |
|---|---|
| ![](screenshots/wonderdraft/27-main-menu.png) | ![](screenshots/wonderdraft/26-export-dialog.jpg) |
| Open recent, Save As, **Change map size**, **Create detail map** (crop an area into a new, higher-resolution map), Preferences, Open user folder, Manual, Community links, Premium art packs, **Extract / Repackage map data** | Image: Normal (and alternatives), Format: PNG / JPG / WebP, Export trace image |

**Create detail map** is the Wonderdraft answer to "zoom into a place and keep it clear":
you crop a region and continue at a higher resolution in a new file. Our Atlas mode turns
that into **nested maps** (world → region → city → dungeon) linked to each other
([03 §9](03-feature-spec.md#9-atlas-mode-specifics)).

## 13. What Wonderdraft does well, and what to improve on

| Keep | Improve |
|---|---|
| A tool column per layer keeps each tool's options short | There's only one canvas undo stack and no history panel, and big maps feel slow. We add a history list and snapshots. |
| Coastline FX (hatching, glow, outline) are *generated*, never painted | No texture *painting* with multiple materials. That's Inkarnate's strength, and we add it. |
| Scatter brushes with density and rate | No free layers. The order is fixed (only the ±5 symbol sub-layers). We add Inkarnate-style user layers inside each fixed group. |
| Themes are reusable bundles of settings | No lighting, no night/fog filters, no battlemap features (walls, doors, 5 ft grid tied to tokens) |
| Name generator inside the label tool | Its name generator is a closed list. Ours uses WorldWatcher's **random tables**. |
| Region area readout and coast snapping | Labels and regions aren't linked to anything. Ours link to NPCs, factions and articles. |
