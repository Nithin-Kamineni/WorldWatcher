# 02 · Research: Inkarnate

[← Plan index](README.md)

Inkarnate's editor needs a login, and you chose not to sign in. These sources were used
instead:

1. **Homepage demos.** These are animated recordings of the real editor: terrain painting,
   asset stamping, and lights with the layer panel.
2. **The pricing page's feature matrix.** It's the most complete public list of Inkarnate's
   features.
3. **The FAQ.**
4. **General product knowledge.** These items weren't visible on the pages above and are
   marked *(product knowledge)*. Treat them as "likely, but not confirmed by a screenshot".

## 1. What it makes

| Style | Inkarnate's own words | Asset count (pricing page) |
|---|---|---|
| World and region | "World & Region Maps" | Fantasy World 3,409 · Fantasy Regional 7,212 · Parchment World 2,389 · Parchment World 2.0 2,998 |
| City and village | "City & Village Maps" | Watercolor Cities 6,290 |
| Battlemaps and interiors | "Battlemaps (including Interior Maps)" | Fantasy Battlemaps 12,348 · Watercolor Battlemaps 3,489 · Battlemaps Classic 898 · Sci-Fi Battlemaps 1,290 |
| Scene and isometric | "Scene & Isometric Maps" | — |

Its pitch is ***"Paint it. Stamp it. Light it."*** In other words: texture painting, stamps,
then lights and filters.

## 2. Screenshots (public demos)

| Terrain: painting land | Terrain: result with coastal glow |
|---|---|
| ![](screenshots/inkarnate/01-terrain-brush-start.jpg) | ![](screenshots/inkarnate/02-terrain-brush-landmass-coast-glow.jpg) |
| A round brush paints land straight onto water. The coast's glow and shallow-water rings appear by themselves. | The painted islands get a coast glow, and stamps (mountains, trees, towns), labels on banners and dotted roads are added on top. |

| Stamping city assets | Layer panel: day |
|---|---|
| ![](screenshots/inkarnate/03-asset-stamping-city.jpg) | ![](screenshots/inkarnate/04-layers-panel-day.jpg) |
| A stamp follows the cursor as a ghost preview and is placed with one click. This is a city built from building, wall and rock stamps. | The **layer panel**: *Add Layer*; Grid; Vignette; Fog; **Night Filter** with a **Layer Mask**; stamp layers *Nature (57)* and *Campsite (387)*; brush layers *Stream*, *Grass & Sand*, *Flattened*; *Base Color*. |

| Layer panel: night filter on |
|---|
| ![](screenshots/inkarnate/05-layers-panel-night-filter-mask.jpg) |
| The same map with **Night Filter** switched on. The campfire's light is cut out of the darkness by the layer's mask. Filters are **layers** you can show, hide and mask. |

## 3. Feature inventory

### 3.1 Editor features (pricing matrix, confirmed)

| Feature | What it means | Plans |
|---|---|---|
| Editing resolution 2K / 4K | The resolution you work at, separate from export | Free 2K, paid 4K |
| Export 2K / 4K / **8K** / 16K | Export at a size larger than the editing resolution | by tier |
| **Layers** (10 → unlimited) | User-created, typed layers: brush, stamp, filter, base colour | |
| **Snapshots** | Named restore points of the whole map | |
| Custom aspect ratio | Any width:height | |
| Resize map | Change the canvas after creating it | |
| **Color brushing** | Paint colour (not texture) over the map | |
| **Asset color adjustments** | Hue, saturation, brightness and tint per stamp | |
| **Advanced filters** | Night, fog, vignette, colour grading… as layers | |
| Advanced fonts | A bigger font library for labels | |
| **Custom mask effects** | Masks on layers and effects (e.g. the night filter cut out by light) | |
| **Area & density tools** | Fill an area with stamps at a set density (scatter fill) | |
| **VTT export** | Export for virtual tabletops (image plus grid, walls and lights metadata) | |
| Asset favorites | Starred assets in the browser | |
| **Save as stamp** | Turn a group of placed assets into a reusable stamp | |
| **Custom brushes** | Your own brush tips and textures | |
| Custom assets (10 → 10,000) | Upload your own art. Studio adds an *Art Manager* for styles, packs, tags and defaults. | |
| Clone maps / publish / explore | A community gallery; clone someone's map as a starting point | |
| Desktop app | A desktop wrapper around the web editor | |

### 3.2 Seen in the demos

| Feature | Evidence |
|---|---|
| Land painted with a circular brush; coastline effects generated live | Terrain demo |
| Shallow-water rings and coast glow | Terrain demo |
| Stamps with a ghost preview under the cursor | Assets demo |
| Labels on decorative banners | Terrain and city demos |
| Light sources (campfire glow) interacting with a night filter | Lights demo |
| Typed layers with a stamp count per layer | Layer panel shows "Campsite (387)" |
| Layer visibility toggle with a tooltip | "Show layer" tooltip |
| Per-layer "…" menu | The menu icon beside the eye |

### 3.3 Product knowledge (not confirmed by a screenshot)

| Feature | Notes |
|---|---|
| Texture brush with several materials and soft blending | Grass fades into sand into mud. Each brush layer holds textures and a mask. |
| Stamp randomisation | Random rotation, scale, flip and colour on each click |
| Drop shadows on stamps | Adjustable distance, blur and opacity |
| Path tool with textured strokes | Roads, rivers, walls and cliffs drawn as a textured spline |
| Shape (polygon) fill | Fill a polygon with a texture; used for buildings and floors |
| Selection, multi-select and group transform | Move, rotate, scale, align, bring to front, send to back |
| Grid overlay for battlemaps | Square or hex, adjustable size and opacity |
| Text with curved baseline, outline and shadow | |
| Isometric asset sets | Scene and isometric maps |

## 4. What Inkarnate does well, and what to improve on

| Keep | Improve |
|---|---|
| **Free user layers**, each with a type (brush / stamp / filter / colour) and an optional **mask** | It's online only, and resolution is capped by plan. Ours is in-house: 8K for everyone, no cap. |
| Texture painting with soft material blending, which battlemaps need | Battlemap walls aren't game data. Ours become fog-of-war walls and doors straight away. |
| Lights and filters as layers (night, fog, vignette) | Lights are only pictures. Ours can also feed the map page's sight and lighting later. |
| Snapshots | No link to campaign data |
| Save as stamp, favorites, custom assets | Has no Wonderdraft-style procedural tools (landmass wizard, river meander, coast raise and lower, territory area). We have both. |
| Ghost stamp preview and fast placement | |
