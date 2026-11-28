# `.wonderdraft_map` format (Wonderdraft 1.1.8.2, save version 15)

Phase 0A research for the Phase 8 importer (Plan/05 §5.2b). Evidence: the user's two backups in
`%APPDATA%\Wonderdraft\maps\backup\` (copied, never modified, to
`Database/Maintainance/assets/editor/wonderdraft/map_research/backups/`), parsed end to end by
`mapfile.py`, plus identifiers pulled out of Wonderdraft's own compiled save scripts in the pack
(`scripts/save/save_system.gdc`, `save_atom.gdc`, `scripts/tools/*.gdc`).

```
python -m importer.wonderdraft.mapfile <map> --out <dir>     (run from Database/Maintainance with the venv)
  -> <name>.structure.txt   the tree, large arrays summarised
  -> <name>.summary.json    the same as JSON
  -> <name>_rasters/        each embedded Image as PNG + per-channel previews
  -> <name>.rasters.json    channel statistics
```

| Backup | Size | Uncompressed | Map | Content |
|---|---|---|---|---|
| `backup_1785811495` | 1.9 MB | 54.0 MB | 3040 × 1480 | a little brushed land, nothing else |
| `backup_1795892015` | 4.8 MB | 100.7 MB | 4096 × 2048 | wizard landmass, a lake, ground paint, 24 symbols, 1 territory, 1 label, grid, frame |

## 1. Container: Godot `FileAccessCompressed` ("GCPF"), FastLZ

**Understood, proven** (both files decode with 0 leftover bytes).

```
'GCPF'
u32 mode         0 = FastLZ           (Godot Compression::Mode)
u32 block_size   4096
u32 total        uncompressed size
u32 block_csize[ceil(total / 4096)]
blocks …         each FastLZ (level 1 or 2) → 4096 bytes, the last one shorter
'GCPF'           footer magic written by FileAccessCompressed::close()
```

Evidence: `save_atom.gdc` identifiers `File open_compressed WRITE COMPRESSION_FASTLZ store_var close`;
`save_system.gdc` reads with `open_compressed READ COMPRESSION_FASTLZ … get_var`. Our pure-Python
FastLZ (`gcpf.py`) decodes 24,581 blocks of the larger map in ~1 s. Compression ratio is ~21×,
because the rasters are mostly empty.

## 2. Payload: `File.store_var(map_data)`

**Understood, proven.** `u32 length` (= total − 4), then one binary Godot 3 Variant (`marshalls.cpp`
`encode_variant`): u32 header (low 16 bits type, bit 16 = 64-bit int/real), strings length-prefixed
and padded to 4, containers as count + items. The root is a **Dictionary of 28 keys**, saved by
`save_system.make_map_data()`. Objects are encoded *with* their properties (full-object mode),
which is how the rasters arrive as `Image` objects.

`version` is 15. `save_system.gdc` has `convert_to_v2 … convert_to_v15`, so older maps are migrated
on load. Phase 8 should accept 15 and treat older versions as "best effort, report what's odd".

## 3. Top-level keys

| Key | Type | Meaning | Status |
|---|---|---|---|
| `version` | int | save format version (15) | understood |
| `map_width`, `map_height` | float | canvas size in px (1480.0009765625 in one file: float noise) | understood |
| `water_level` | float 0..1 | landmass threshold applied to `mask.A` (0.5) | understood (see §4) |
| `water_flip_x/_y`, `water_offset` (Vector2), `water_stain` | bool/vec/float | water texture mirroring, UV offset, stain strength (randomised per map by theme flags `randomize_water_mirror/offsets`) | understood by name, render effect not measured |
| `theme` | dict | **a full copy of the theme**, same keys as the pack's `themes/*.wonderdraft_theme` JSON (§5) | understood |
| `layers` | dict | symbol sub-layers: `enabled`, `names` (`+5 … Default … -5`, 11 entries), `visibility[11]`, `lock[11]` | understood |
| `mask` | Image RGBA8 W×H | **A = landmass height, R = freshwater** (§4) | A, R understood; G, B always 0 → unknown |
| `ground` | Image RGBA8 W×H | ground colour paint: RGB = colour, A = coverage | understood |
| `water_tint` | Image RGBA8 W×H | water colour paint (same shape as `ground`) | empty in both files → inferred by name and shape |
| `symbols` | array of dict | every placed stamp (mountains, trees, symbols) (§6) | understood |
| `paths` | array | paths/rivers (`draw_path.save_paths`) | **empty in both files** → keys inferred (§7) |
| `territories` | `{territories: [dict]}` | region polygons (§7) | understood |
| `labels` | array of dict | text labels (§7) | understood |
| `sharpen_labels` | bool | | by name |
| `windroses` | array | rhumb-line roses (`windrose_tool.save_windroses`) | empty → inferred (§7) |
| `boxes` | array | 9-patch boxes (`box_tool`) | empty → inferred (§7) |
| `trace` | null / dict | trace-overlay image (`trace_tool`) | null in both → inferred |
| `grid` | null / dict | `pattern`, `layer`, `size`, `line_width`, `color`, `offset` | understood keys; `pattern` enum order inferred (§7) |
| `frame` | dict | `enabled`, `texture` (a key in `textures/frames/.wonderdraft_9patch`, e.g. `celtic_dotted`), `size`, `tint` | understood |
| `scale` | null / dict | scale bar (`scale_creator`) | null in both → inferred |
| `load_default_symbols`, `load_default_not_symbols` | bool | load the built-in symbol / non-symbol assets | understood (matches the New Map "Assets" tab) |
| `included_default_packs` | [str] | `Arabia by Chan`, `Gothic Horror`, `Tang Dynasty by Chan` | understood |
| `included_packs` | [str] | custom packs from `%APPDATA%\Wonderdraft\assets` | empty → by name |

## 4. Rasters (the landmass, freshwater and paint)

Each raster is a Godot `Image` object: `{width, height, format: "RGBA8", mipmaps: false, data: PoolByteArray}`
at **full map resolution** (4096 × 2048 × 4 = 32 MiB each, uncompressed inside the GCPF). Channel
statistics (`*.rasters.json`) and previews (`*_rasters/*.preview.png`):

| Raster | Channel | Larger map | Smaller map | Reading |
|---|---|---|---|---|
| `mask` | A | 81..191 everywhere, smooth fractal noise | 0 except brushed land up to 153 | **landmass heightfield**. Land is where `A/255 > water_level` (0.5). The Landmass Wizard writes noise; brushes raise/lower it |
| `mask` | R | 0 except one blob (0.13 % of px) | 0 | **freshwater** (the lake tool / freshwater brush) |
| `mask` | G, B | 0 | 0 | unknown, never used in these files |
| `ground` | RGB | one colour (190,187,142) | empty | = `theme.ground_colors[2]` × 255 → the colour the user painted with |
| `ground` | A | three soft brush strokes | empty | paint coverage / strength |
| `water_tint` | all | empty | empty | water colour paint, by analogy |

The coastline, outlines, coastal glow and hatching are **not stored**. They are rendered from the
height mask with the theme's settings (`landmass.shader`). Our import should rebuild them the same way.

## 5. Theme (`theme`)

The same 24 keys as the pack's theme JSON files: `water_texture`, `ground_texture` (names of
`textures/water/*` and `textures/ground/*`), `water_hue/_saturation/_value`, `vignette_strength`,
`coastal_fx_distance`, `coastline_style` (int: index into the coastline styles, 5 here),
`coastline_color`, `landmass_outline_color`, `landmass_outline_blend`, `freshwater_color`,
`freshwater_outline_color`, `ground_colors[5]` + `ground_color_names[5]`, `water_colors[4]` +
`water_color_names[4]`, `path_color`, `symbol_custom_colors[3]` (the 3 custom-colour slots for
`custom_colors` symbols), `windrose_color`, `label_presets` (per preset: `font_name`, `font_size`,
`font_color`, `font_outline_width`, `font_outline_color`), `color_grading` (`offsets`
PoolRealArray + `colors` PoolColorArray = a gradient, plus `strength`), `randomize_water_mirror`,
`randomize_water_offsets`. Colours are Godot `Color` (4 floats, 0..1).
The `coastline_style` → pattern mapping (`textures/patterns/*`, plus the procedural styles) is **not yet mapped**.

## 6. Symbols (`symbols[]`): mountains, trees and symbols alike

```
texture            "res://sprites/trees/_hd_oak/tree_oak_06"   pack path WITHOUT extension
position           Vector2 (map px)
rotation           float (radians, by Godot convention)
scale              Vector2
z_index            int: the sub-layer (-5..+5, 0 = Default)
offset             Vector2: the set's offset_x/offset_y from .wonderdraft_symbols (here 0,-130)
radius             float: the set's radius (collision / spacing for the brush)
type               "tree" | "mountain" | "symbol"
mirror             bool
outline_width      int,  outline_color Color
sample             Color: the ground colour sampled under the stamp; tints trees (through the
                   colour mask) and sample_color symbols. Its alpha varies (0.34, 0.84, 1.0)
custom_colors      null | (array of colours for custom_colors symbols; null in these files)
custom_color_mode  null | (custom_colors / custom_colors_2; null in these files)
```

**Every `texture` in the larger map resolves to a row in our `manifest.json`** (`<texture>.wonderdraft_image`):
24 of 24. So stamps match the extracted assets by original pack path, as Plan/05 §5.2b intends.
Custom-pack stamps will presumably be `user://assets/<pack>/…`. Not seen yet.

## 7. Other objects

**Territories** (understood): `{position: Vector2, points: String, smoothing: 0.2, color, opacity: 0.25,
style: "res://textures/borders/border_dash", width: 10.0, z_index}`. Note that **`points` is a
*String***, i.e. `var2str` of a PoolVector2Array: `"[ Vector2( 1958.63, 594.851 ), Vector2( … ) ]"`.
The importer needs a small parser for that text form. `style` is a pack path (no extension) into `textures/borders/`.

**Labels** (understood): `{position, rotation, text, font ("IM FELL DW Pica"), size, color, outline_size,
outline_color, glow_size, glow_color, align (1 = centre), curve (0.62 → text on an arc),
extra_spacing_char, z_index}`. Font names match `fonts/*.ttf` in the pack. The sample label's text was
literally `"HighcastleENTER"`. Keep text verbatim.

**Paths** (inferred, no example in these files): `path_v2.gd` identifiers include `points`, `color`,
`roughness`, `noise_seed`, `noise_factor`, `straight`, `z_index`, `position`, `style`, `texture`,
`resource_path`, `width`, `start_width`, `end_width`, `save`. Expect `{points (probably var2str
text like territories), color, width/start_width/end_width, style ("res://textures/paths/…"),
roughness, noise_seed, z_index, straight, …}`. Rivers are drawn with the same path machinery
(`river_tool`). **Needs a test map with a path and a river.**

**Boxes** (inferred): `box_tool` uses `texture`, `tint`, `rect_position`, `rect_size`, `margin_scale` and
`patch_margin_*` from `textures/boxes/.wonderdraft_9patch`.

**Windroses** (inferred): `windrose.gd` save uses `position`, `rotation`, `color`, `line_width`, `circles`,
`divisions`, `fade_out`, `inner_radius`, `outer_radius`.

**Scale bar** (inferred): `scale.gd`: `position`, `size`, `segments`, `segment_distance`, `line_width`,
`colors`, `numbers_display`, `font`, `font_size`, `outline_width`, `font_color`, `outline_color`, `units` ("Miles").

**Trace image** (inferred): `trace_tool`: `texture`/`path`, `position`, `rotation`, `scale`, `z_index`,
`sort`, `opacity`, `blend_mode`.

**Grid** (understood keys): `{pattern: 2, layer: 0, size: 128.0, line_width: 4.0, color, offset}`.
`grid_tool` has `GRID_NONE GRID_SQUARE GRID_FLAT_HEX GRID_POINTED_HEX`. If that is the enum
order, 2 = flat hex. **Unverified**: a screenshot of the map would settle it.

## 8. Understood vs unknown

| Understood (proven on the files) | Inferred (names only) | Unknown |
|---|---|---|
| GCPF/FastLZ container, footer | path, box, windrose, scale, trace dict keys | `mask` G and B channels |
| store_var Variant tree, all 28 keys | `water_tint` semantics | `coastline_style` int → style |
| landmass = `mask.A > water_level`, freshwater = `mask.R` | grid `pattern` enum order | exact `water_flip/offset/stain` rendering |
| ground paint = `ground` RGBA | custom-pack texture paths (`user://…`) | `custom_colors` array shape (null here) |
| symbols, territories, labels, layers, frame, theme, packs | migration steps v2→v15 (exist, not read) | `rotation` units (radians assumed, all 0 here) |

**To close the gaps:** have the user save one throwaway map with a path, a river, a box, a windrose,
a scale bar, a trace image, a custom-coloured symbol, a rotated + mirrored stamp and a water-tint
stroke. Run `mapfile.py` on it. A second map with each grid pattern pins the enum.

**Importer implications (Phase 8):** the rasters are full resolution and uncompressed, so stream
them (they are 3 × 32 MiB for a 4K map) and convert them to our sparse 512² mask tiles. Skip empty
tiles: most of `ground`/`water_tint` is zero. Anything not understood goes into the project's `raw`, per Plan/05.
