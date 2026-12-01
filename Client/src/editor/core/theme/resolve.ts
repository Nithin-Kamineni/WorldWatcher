/** Theme + overrides -> the full look, and the look -> shader uniform values. Pure, unit-tested
 * (resolve.test.ts). The renderer (editor/render) only ever reads `lookUniforms(resolveLook())`. */
import { BUILTIN_THEMES } from './builtins';
import { DEPTH_STYLE_INDEX } from './depthBands';
import { FRESHWATER_DEFAULT, FRESHWATER_THEME_COLOURS } from './freshwater';
import {
  COAST_STYLES,
  LOOK_FIELDS,
  LOOK_KEYS,
  TEXTURE_FLAT,
  type CoastStyle,
  type LookKey,
  type LookOverrides,
  type LookSettings,
  type Rgba,
  type ThemeDef,
} from './types';

/** World px per Wonderdraft FX unit. Wonderdraft measures its coastal FX distance in mask px of
 * a ~2K map; the default atlas here is 8K, so the same theme value spans ~3x the world px. */
export const FX_WORLD_PER_UNIT = 3;
/** What a new atlas map starts as (the user's call, Phase 2). */
export const DEFAULT_ATLAS_THEME = 'adventure';
/** Battle themes are Phase 7: until then a battlemap resolves to this neutral look. */
export const NEUTRAL_THEME = 'none';

/** Wonderdraft's `coastline_style` int -> our style. From its landmass.shader `coastline_mode`:
 *  0 eight taps at the FX distance, no blur (a flat band)     -> solid
 *  1 blur, then alpha 1 above a low threshold (a crisp band)  -> solid
 *  2 plain gaussian blur                                       -> glow
 *  3 a ring band peaking away from the shore                   -> ring
 *  4 three stepped alpha terraces                              -> ripple
 *  5 blur x2 masked by the `water_hatch` pattern               -> hatch
 *  6 blur x2 masked by the `water_dashes` pattern              -> dashes */
export function coastStyleFromWd(n: number): CoastStyle {
  switch (Math.round(n)) {
    case 0:
    case 1:
      return 'solid';
    case 2:
      return 'glow';
    case 3:
      return 'ring';
    case 4:
      return 'ripple';
    case 5:
      return 'hatch';
    case 6:
      return 'dashes';
    default:
      return n >= 5 ? 'hatch' : 'none';
  }
}

// ------------------------------------------------------------------------------ colours

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** `#rgb`, `#rrggbb` or `#rrggbbaa` -> 0..1 RGBA, else null. */
export function parseColour(s: unknown): Rgba | null {
  if (typeof s !== 'string') return null;
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.replace(/./g, (c) => c + c);
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255;
  return [n(0), n(2), n(4), h.length === 8 ? n(6) : 1];
}

/** 0..1 RGBA -> `#rrggbb` (or `#rrggbbaa` with `alpha`). */
export function toHex(c: ArrayLike<number>, alpha = false): string {
  const b = (v: number) => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0');
  return `#${b(c[0])}${b(c[1])}${b(c[2])}${alpha ? b(c[3] ?? 1) : ''}`;
}

// ------------------------------------------------------------------------------ themes

export function getTheme(id: string): ThemeDef | undefined {
  return BUILTIN_THEMES.find((t) => t.id === id);
}

/** The theme a document id stands for: a built-in, else (atlas) Adventure - documents made
 * before Phase 2 say 'default' - or (battlemap) the neutral look. */
export function effectiveThemeId(themeId: string, mode: 'atlas' | 'battlemap'): string {
  if (getTheme(themeId)) return themeId;
  return mode === 'atlas' ? DEFAULT_ATLAS_THEME : NEUTRAL_THEME;
}

const NEUTRAL_LOOK: LookSettings = {
  waterTexture: 'none',
  waterHue: 0,
  waterSaturation: 0,
  waterValue: 0,
  waterStain: 0,
  waterSeed: 0,
  groundTexture: 'none',
  groundColour: '#ddcfab',
  textureScale: 1.5,
  coastStyle: 'none',
  coastFxDistance: 16,
  coastColour: '#9ec2ccb3',
  glow: 0,
  glowColour: '#dcecebff',
  outlineWidth: 2.5,
  outlineColour: '#332e26ff',
  outlineBlend: 1,
  vignette: 0,
  gradeAmount: 0,
  gradeStops: ['#2b2418', '#fff8e8'],
  paper: 0,
  freshwaterColour: toHex(FRESHWATER_DEFAULT.fill, true),
  freshwaterOutlineColour: toHex(FRESHWATER_DEFAULT.outline, true),
  freshwaterOutlineWidth: 2,
  freshwaterGlow: 0.5,
  // AU5: off by default - a map that never opens Style > Water & depth draws exactly as before.
  depthBands: 0,
  depthCount: 4,
  depthSpacing: 60,
  depthStyle: 'steps',
  depthShallow: '#9fc6cf',
  depthDeep: '#2d5570',
};

/** A theme's own shallow / deep pair, from its water palette (the painter's water colours):
 * the lightest and darkest of them, so each theme's bands belong to it. A theme with fewer than
 * two water colours gets its single colour lifted / dropped by a fifth. */
function depthPair(theme: ThemeDef): { depthShallow: string; depthDeep: string } {
  const lum = (c: Rgba) => c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114;
  const sorted = [...theme.waterColours].sort((a, b) => lum(a) - lum(b));
  if (sorted.length >= 2) return { depthShallow: toHex(sorted[sorted.length - 1]), depthDeep: toHex(sorted[0]) };
  const base = sorted[0] ?? ([0.38, 0.56, 0.62, 1] as Rgba);
  const lift = (f: number): Rgba => [Math.min(1, base[0] * f), Math.min(1, base[1] * f), Math.min(1, base[2] * f), 1];
  return { depthShallow: toHex(lift(1.25)), depthDeep: toHex(lift(0.75)) };
}

/** A theme's look with no overrides. */
export function themeLook(theme: ThemeDef): LookSettings {
  const coast = theme.coastlineColour;
  // The shallow-water glow is not a Wonderdraft setting: derive it from the coast colour,
  // lifted halfway to white, so every theme gets one that belongs to it.
  const glow: Rgba = [coast[0] + (1 - coast[0]) * 0.5, coast[1] + (1 - coast[1]) * 0.5, coast[2] + (1 - coast[2]) * 0.5, 0.8];
  const fresh = FRESHWATER_THEME_COLOURS[theme.id] ?? FRESHWATER_DEFAULT;
  return {
    ...NEUTRAL_LOOK,
    waterTexture: theme.waterTexture,
    waterHue: theme.waterHue,
    waterSaturation: theme.waterSaturation,
    waterValue: theme.waterValue,
    waterStain: 0.5,
    groundTexture: theme.groundTexture,
    groundColour: toHex(theme.groundColours[0] ?? [0.87, 0.81, 0.67, 1]),
    coastStyle: coastStyleFromWd(theme.coastlineStyle),
    coastFxDistance: theme.coastalFxDistance,
    coastColour: toHex(coast, true),
    glow: 0.25,
    glowColour: toHex(glow, true),
    outlineColour: toHex(theme.outlineColour, true),
    outlineBlend: theme.outlineBlend,
    vignette: theme.vignetteStrength,
    freshwaterColour: toHex(fresh.fill, true),
    freshwaterOutlineColour: toHex(fresh.outline, true),
    ...depthPair(theme),
  };
}

// ------------------------------------------------------------------------------ overrides

/** Keep only valid, in-range override values; anything else is dropped (never thrown), so a
 * hand-edited or older document can't break the renderer. Numbers are clamped. */
export function sanitizeOverrides(raw: unknown): LookOverrides {
  const out: Record<string, unknown> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const src = raw as Record<string, unknown>;
  for (const key of LOOK_KEYS) {
    const v = sanitizeValue(key, src[key]);
    if (v !== undefined) out[key] = v;
  }
  return out as LookOverrides;
}

export function sanitizeValue(key: LookKey, v: unknown): unknown {
  const f = LOOK_FIELDS[key];
  if (v === undefined || v === null) return undefined;
  switch (f.kind) {
    case 'number': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
      const c = clamp(v, f.min, f.max);
      return f.int ? Math.round(c) : c;
    }
    case 'colour': {
      const c = parseColour(v);
      return c ? toHex(c, f.alpha) : undefined;
    }
    case 'enum':
      return typeof v === 'string' && f.values.includes(v) ? v : undefined;
    case 'stops': {
      if (!Array.isArray(v) || v.length < 2 || v.length > 4) return undefined;
      const cs = v.map(parseColour);
      return cs.every(Boolean) ? cs.map((c) => toHex(c!)) : undefined;
    }
  }
}

/** The full look for a document: its theme, then its overrides, then (if any) a live preview
 * of an override being dragged in the Look panel. */
export function resolveLook(themeId: string, overrides: unknown, mode: 'atlas' | 'battlemap' = 'atlas', preview?: LookOverrides | null): LookSettings {
  const theme = getTheme(effectiveThemeId(themeId, mode));
  const base = theme ? themeLook(theme) : { ...NEUTRAL_LOOK };
  return { ...base, ...sanitizeOverrides(overrides), ...(preview ? sanitizeOverrides(preview) : {}) };
}

// ------------------------------------------------------------------------------ uniforms

/** The look as shader inputs. Layout matches engine/shaders/terrain.ts and grade.ts. */
export interface LookUniformValues {
  /** COAST_STYLES index. */
  style: number;
  fxWorld: number;
  coast: Rgba;
  glow: number;
  glowColour: Rgba;
  outline: Rgba;
  outlineWidth: number;
  outlineBlend: number;
  /** h, s, v shifts and stain. */
  waterHsv: [number, number, number, number];
  waterFlat: [number, number, number];
  groundTint: [number, number, number];
  groundFlat: [number, number, number];
  seed: number;
  textureScale: number;
  vignette: number;
  gradeAmount: number;
  /** 4 stops x RGBA; unused stops repeat the last one. */
  gradeStops: Float32Array;
  gradeCount: number;
  paper: number;
  /** AU5 sea depth bands: strength, band count, spacing (world px), DEPTH_STYLES index. */
  depth: [number, number, number, number];
  depthShallow: [number, number, number];
  depthDeep: [number, number, number];
}

export function lookUniforms(look: LookSettings): LookUniformValues {
  const rgba = (s: string): Rgba => parseColour(s) ?? [0, 0, 0, 1];
  const rgb = (s: string): [number, number, number] => {
    const c = rgba(s);
    return [c[0], c[1], c[2]];
  };
  const stops = new Float32Array(16);
  const list = look.gradeStops.slice(0, 4);
  for (let i = 0; i < 4; i++) stops.set(rgba(list[Math.min(i, list.length - 1)] ?? '#000000'), i * 4);
  return {
    style: Math.max(0, COAST_STYLES.indexOf(look.coastStyle)),
    fxWorld: look.coastFxDistance * FX_WORLD_PER_UNIT,
    coast: rgba(look.coastColour),
    glow: look.glow,
    glowColour: rgba(look.glowColour),
    outline: rgba(look.outlineColour),
    outlineWidth: look.outlineWidth,
    outlineBlend: look.outlineBlend,
    waterHsv: [look.waterHue, look.waterSaturation, look.waterValue, look.waterStain],
    waterFlat: TEXTURE_FLAT.water[look.waterTexture] ?? TEXTURE_FLAT.water.none,
    groundTint: rgb(look.groundColour),
    groundFlat: TEXTURE_FLAT.ground[look.groundTexture] ?? TEXTURE_FLAT.ground.none,
    seed: look.waterSeed,
    textureScale: look.textureScale,
    vignette: look.vignette,
    gradeAmount: look.gradeAmount,
    gradeStops: stops,
    gradeCount: Math.max(2, list.length),
    paper: look.paper,
    depth: [look.depthBands, Math.max(1, Math.round(look.depthCount)), Math.max(1, look.depthSpacing), DEPTH_STYLE_INDEX[look.depthStyle] ?? 0],
    depthShallow: rgb(look.depthShallow),
    depthDeep: rgb(look.depthDeep),
  };
}

/** Whether the grade pass has anything to do (it is skipped entirely when not). */
export function gradeActive(look: LookSettings): boolean {
  return look.vignette > 0.001 || look.gradeAmount > 0.001 || look.paper > 0.001;
}

/** The colours a theme picker shows: water, land, coast, outline. */
export function themeSwatches(theme: ThemeDef): string[] {
  const water = TEXTURE_FLAT.water[theme.waterTexture] ?? TEXTURE_FLAT.water.none;
  return [toHex(water), toHex(theme.groundColours[0] ?? [1, 1, 1, 1]), toHex(theme.coastlineColour), toHex(theme.outlineColour)];
}
