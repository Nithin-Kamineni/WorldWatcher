/** Themes and the per-map "look" (Plan/03 §4 coastline FX + water style, §11 themes / grading).
 *
 * A theme is a named bundle of values (builtins.ts - the 9 Wonderdraft themes, values only). A
 * map stores `doc.themeId` plus `doc.themeOverrides`, a FLAT partial `LookSettings`; resolve.ts
 * merges them into the full `LookSettings` the renderer draws. Flat keys keep every override one
 * `['themeOverrides', key]` patch path and one automation argument.
 *
 * Pure: no React, no Pixi. */

/** Coast FX styles. `none` draws only the outline. Wonderdraft's own `coastline_style` ints map
 * onto these in resolve.ts `coastStyleFromWd`. */
export const COAST_STYLES = ['none', 'solid', 'glow', 'ring', 'ripple', 'hatch', 'dashes'] as const;
export type CoastStyle = (typeof COAST_STYLES)[number];

/** Sea depth bands (AU5): how the steps away from the coast are drawn. */
export const DEPTH_STYLES = ['steps', 'lines', 'both'] as const;
export type DepthStyle = (typeof DEPTH_STYLES)[number];

export const DEPTH_STYLE_LABELS: Record<DepthStyle, string> = {
  steps: 'Soft steps',
  lines: 'Lines',
  both: 'Both',
};

export const COAST_STYLE_LABELS: Record<CoastStyle, string> = {
  none: 'None (outline only)',
  solid: 'Solid band',
  glow: 'Soft glow',
  ring: 'Ring',
  ripple: 'Ripples',
  hatch: 'Hatch pattern',
  dashes: 'Dashes pattern',
};

/** Theme textures by name (files under the extracted Wonderdraft art, served by
 * `GET /editor-textures/{kind}/{name}`). `none` draws the flat colour only. */
export const WATER_TEXTURES = ['none', 'Black & White', 'Equirectangular', 'Feudal', 'Imagination', 'Paper', 'Vintage', 'Worn'] as const;
export const GROUND_TEXTURES = ['none', 'Black & White', 'Equirectangular', 'Feudal', 'Paper', 'Vintage', 'Worn'] as const;

/** Mean colour of each texture (measured from the extracted PNGs), drawn until the texture has
 * loaded (S7 progressive) and when it can't be. */
export const TEXTURE_FLAT: { water: Record<string, [number, number, number]>; ground: Record<string, [number, number, number]> } = {
  water: {
    none: [0.62, 0.76, 0.8],
    'Black & White': [0.831, 0.831, 0.831],
    Equirectangular: [0.051, 0.253, 0.519],
    Feudal: [0.182, 0.269, 0.286],
    Imagination: [0.752, 0.787, 0.714],
    Paper: [0.895, 0.822, 0.705],
    Vintage: [0.975, 0.886, 0.767],
    Worn: [0.35, 0.478, 0.474],
  },
  ground: {
    none: [0.87, 0.81, 0.67],
    'Black & White': [1, 1, 1],
    Equirectangular: [0.803, 0.724, 0.598],
    Feudal: [0.961, 0.869, 0.719],
    Paper: [0.895, 0.822, 0.705],
    Vintage: [0.975, 0.886, 0.767],
    Worn: [0.822, 0.789, 0.649],
  },
};

export type Rgba = [number, number, number, number];

/** One built-in theme, as values only (converted from `<name>.wonderdraft_theme`). */
export interface ThemeDef {
  id: string;
  name: string;
  waterTexture: string;
  groundTexture: string;
  waterHue: number;
  waterSaturation: number;
  waterValue: number;
  vignetteStrength: number;
  /** Wonderdraft units (mask px); x FX_WORLD_PER_UNIT = world px. */
  coastalFxDistance: number;
  /** Wonderdraft's `coastline_style` int (0..6). */
  coastlineStyle: number;
  coastlineColour: Rgba;
  outlineColour: Rgba;
  outlineBlend: number;
  /** Painter palettes; [0] is the land's base colour. */
  groundColours: Rgba[];
  waterColours: Rgba[];
}

/** Everything the terrain shader and the grade pass draw from. Colours are hex strings
 * (`#rrggbb`, or `#rrggbbaa` where alpha matters) so overrides are readable JSON. */
export interface LookSettings {
  waterTexture: string;
  /** Added to the water texture's HSV (Wonderdraft "Water style"). */
  waterHue: number;
  waterSaturation: number;
  waterValue: number;
  /** 0..1 - darkens the texture's stains (where its alpha is low). */
  waterStain: number;
  /** "Randomise": a seed for the water texture's offset/mirroring and its anti-repeat noise. */
  waterSeed: number;
  groundTexture: string;
  /** Land base colour (`#rrggbb`), applied to the ground texture like Wonderdraft's colorize. */
  groundColour: string;
  /** World px per texture texel. */
  textureScale: number;
  coastStyle: CoastStyle;
  /** Wonderdraft units (the themes' `coastal_fx_distance`). */
  coastFxDistance: number;
  coastColour: string;
  /** 0..1 shallow-water glow strength. */
  glow: number;
  glowColour: string;
  /** World px. */
  outlineWidth: number;
  outlineColour: string;
  /** Exponent of the inner shadow along the coast (Wonderdraft "landmass outline blend"). */
  outlineBlend: number;
  /** 0..1 */
  vignette: number;
  /** 0..1 - mix of the gradient-map grade. */
  gradeAmount: number;
  /** 2..4 `#rrggbb` stops, dark to light, evenly spaced over luminance. */
  gradeStops: string[];
  /** 0..1 paper-fibre overlay. */
  paper: number;
  /** Freshwater (Phase 3; the theme's WD `freshwater_color`): lake/river fill over the water
   * texture, `#rrggbbaa` - alpha is how much of the colour covers the water. */
  freshwaterColour: string;
  /** WD `freshwater_outline_color`, `#rrggbbaa`. */
  freshwaterOutlineColour: string;
  /** World px. */
  freshwaterOutlineWidth: number;
  /** 0..1 - the coast colour glowing in from the shore of a lake or river. */
  freshwaterGlow: number;
  /** Sea depth bands (AU5), drawn from the coast distance field - 0 = off, else how strongly the
   * band colours tint the water. `editor/core/theme/depthBands.ts` is the reference. */
  depthBands: number;
  depthCount: number;
  /** World px between band edges, measured from the coast. */
  depthSpacing: number;
  depthStyle: DepthStyle;
  depthShallow: string;
  depthDeep: string;
}

export type LookKey = keyof LookSettings;
export type LookOverrides = Partial<LookSettings>;

/** How each key is validated, clamped, offered in the UI and described to automation. */
export type LookField =
  | { kind: 'number'; min: number; max: number; step: number; int?: boolean; label: string }
  | { kind: 'colour'; alpha: boolean; label: string }
  | { kind: 'enum'; values: readonly string[]; label: string }
  | { kind: 'stops'; label: string };

export const LOOK_FIELDS: Record<LookKey, LookField> = {
  waterTexture: { kind: 'enum', values: WATER_TEXTURES, label: 'Water texture' },
  waterHue: { kind: 'number', min: -0.5, max: 0.5, step: 0.01, label: 'Water hue' },
  waterSaturation: { kind: 'number', min: -1, max: 1, step: 0.01, label: 'Water saturation' },
  waterValue: { kind: 'number', min: -1, max: 1, step: 0.01, label: 'Water value' },
  waterStain: { kind: 'number', min: 0, max: 1, step: 0.01, label: 'Stain amount' },
  waterSeed: { kind: 'number', min: 0, max: 9999, step: 1, int: true, label: 'Water seed' },
  groundTexture: { kind: 'enum', values: GROUND_TEXTURES, label: 'Ground texture' },
  groundColour: { kind: 'colour', alpha: false, label: 'Ground colour' },
  textureScale: { kind: 'number', min: 0.25, max: 8, step: 0.05, label: 'Texture scale' },
  coastStyle: { kind: 'enum', values: COAST_STYLES, label: 'Coastline style' },
  coastFxDistance: { kind: 'number', min: 0, max: 64, step: 0.5, label: 'Coastal FX distance' },
  coastColour: { kind: 'colour', alpha: true, label: 'Coastline colour' },
  glow: { kind: 'number', min: 0, max: 1, step: 0.01, label: 'Shallow-water glow' },
  glowColour: { kind: 'colour', alpha: true, label: 'Glow colour' },
  outlineWidth: { kind: 'number', min: 0, max: 16, step: 0.5, label: 'Outline width' },
  outlineColour: { kind: 'colour', alpha: true, label: 'Outline colour' },
  outlineBlend: { kind: 'number', min: 0, max: 4, step: 0.05, label: 'Outline blend' },
  vignette: { kind: 'number', min: 0, max: 1, step: 0.01, label: 'Vignette' },
  gradeAmount: { kind: 'number', min: 0, max: 1, step: 0.01, label: 'Colour grading' },
  gradeStops: { kind: 'stops', label: 'Grading gradient' },
  paper: { kind: 'number', min: 0, max: 1, step: 0.01, label: 'Paper texture' },
  freshwaterColour: { kind: 'colour', alpha: true, label: 'Freshwater colour' },
  freshwaterOutlineColour: { kind: 'colour', alpha: true, label: 'Freshwater outline colour' },
  freshwaterOutlineWidth: { kind: 'number', min: 0, max: 12, step: 0.5, label: 'Freshwater outline width' },
  freshwaterGlow: { kind: 'number', min: 0, max: 1, step: 0.01, label: 'Freshwater shore glow' },
  depthBands: { kind: 'number', min: 0, max: 1, step: 0.01, label: 'Depth bands' },
  depthCount: { kind: 'number', min: 1, max: 8, step: 1, int: true, label: 'Bands' },
  depthSpacing: { kind: 'number', min: 10, max: 256, step: 1, int: true, label: 'Spacing' },
  depthStyle: { kind: 'enum', values: DEPTH_STYLES, label: 'Band style' },
  depthShallow: { kind: 'colour', alpha: false, label: 'Shallow' },
  depthDeep: { kind: 'colour', alpha: false, label: 'Deep' },
};

export const LOOK_KEYS = Object.keys(LOOK_FIELDS) as LookKey[];
