/** Theme files and partial apply (Phase 9 theme manager; the user's calls, 2026-11-29).
 *
 * `.wwtheme.json` = `{format: 'worldwatcher-theme', version: 1, name, baseThemeId, look, palettes?,
 * labelPresets?, paths?}`: `look` is a FLAT partial `LookSettings` over `baseThemeId` (the same
 * shape as `doc.themeOverrides`), textures are referenced by name and never embedded. Saved themes
 * are global (`/editor-themes`, body `{name, data}` with `data` this object).
 *
 * Import is tolerant: an older / hand-edited / foreign file keeps what is valid and drops the rest
 * (with a list of what was dropped), and a Wonderdraft `.wonderdraft_theme` (JSON, "r,g,b,a"
 * float colours) is mapped onto the same shape with the value mapping the built-ins were made
 * with (builtins.ts, resolve.ts `themeLook` / `coastStyleFromWd`, labelPresets.ts).
 *
 * Partial apply: the theme's resolved values for the chosen GROUPS only (Water, Coast, Ground,
 * Freshwater, Grade/vignette, Palettes, Paths, Labels) become ONE `editor.patch` (one undo step).
 * Pure: no DOM, no Pixi. `themeFile.test.ts`. */
export type { ThemeExtras, ThemePalettes } from './themeExtras';
import type { LabelPreset } from '../document/labels';
import { normalizePresets } from '../document/labels';
import type { MapProjectDoc } from '../document/types';
import { BUILTIN_THEMES } from './builtins';
import { themeLabelPresets } from './labelPresets';
import { coastStyleFromWd, effectiveThemeId, getTheme, parseColour, resolveLook, sanitizeOverrides, themeLook, toHex } from './resolve';
import { hexList, type ThemeExtras, type ThemePalettes } from './themeExtras';
import { GROUND_TEXTURES, LOOK_KEYS, WATER_TEXTURES, type LookKey, type LookOverrides, type LookSettings } from './types';

export const THEME_FILE_FORMAT = 'worldwatcher-theme';
export const THEME_FILE_VERSION = 1;
export const THEME_FILE_EXT = '.wwtheme.json';

export interface ThemeFile {
  format: typeof THEME_FILE_FORMAT;
  version: number;
  name: string;
  baseThemeId: string;
  look: LookOverrides;
  palettes?: ThemePalettes;
  labelPresets?: LabelPreset[];
  /** Default colour of new atlas paths (WD `path_color`). */
  paths?: { colour: string };
}

// ------------------------------------------------------------------------------ groups

export const THEME_GROUPS = ['water', 'coast', 'ground', 'freshwater', 'grade', 'palettes', 'paths', 'labels'] as const;
export type ThemeGroup = (typeof THEME_GROUPS)[number];

export const THEME_GROUP_LABELS: Record<ThemeGroup, string> = {
  water: 'Water',
  coast: 'Coast',
  ground: 'Ground',
  freshwater: 'Freshwater',
  grade: 'Grade / vignette',
  palettes: 'Palettes',
  paths: 'Paths',
  labels: 'Labels',
};

/** Which look keys each group carries (palettes / paths / labels are not look keys). */
export const GROUP_KEYS: Record<ThemeGroup, readonly LookKey[]> = {
  water: ['waterTexture', 'waterHue', 'waterSaturation', 'waterValue', 'waterStain', 'waterSeed', 'depthBands', 'depthCount', 'depthSpacing', 'depthStyle', 'depthShallow', 'depthDeep'],
  coast: ['coastStyle', 'coastFxDistance', 'coastColour', 'glow', 'glowColour', 'outlineWidth', 'outlineColour', 'outlineBlend'],
  ground: ['groundTexture', 'groundColour', 'textureScale'],
  freshwater: ['freshwaterColour', 'freshwaterOutlineColour', 'freshwaterOutlineWidth', 'freshwaterGlow'],
  grade: ['vignette', 'gradeAmount', 'gradeStops', 'paper'],
  palettes: [],
  paths: [],
  labels: [],
};

const LOOK_GROUPS: ThemeGroup[] = ['water', 'coast', 'ground', 'freshwater', 'grade'];

// ------------------------------------------------------------------------------ codec

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

export interface DecodeResult {
  theme: ThemeFile;
  /** What was dropped or substituted, human-readable. Empty for a clean file. */
  warnings: string[];
  /** 'worldwatcher' or 'wonderdraft'. */
  source: 'worldwatcher' | 'wonderdraft';
}

/** Parse a `.wwtheme.json` (or a Wonderdraft theme) from text or an already-parsed object.
 * Throws only when nothing usable is there. */
export function decodeThemeFile(input: unknown, fallbackName = 'Imported theme'): DecodeResult {
  let raw = input;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw.replace(/^﻿/, ''));
    } catch {
      throw new Error('Not a theme file (it is not JSON).');
    }
  }
  if (!isObj(raw)) throw new Error('Not a theme file.');
  if (raw.format !== THEME_FILE_FORMAT && looksLikeWonderdraft(raw)) return { ...fromWonderdraft(raw, fallbackName), source: 'wonderdraft' };
  const warnings: string[] = [];
  if (raw.format !== THEME_FILE_FORMAT) {
    if (!isObj(raw.look)) throw new Error('Not a WorldWatcher or Wonderdraft theme file.');
    warnings.push('No "format" marker - read as a WorldWatcher theme.');
  }
  const version = typeof raw.version === 'number' && Number.isFinite(raw.version) ? Math.floor(raw.version) : THEME_FILE_VERSION;
  if (version > THEME_FILE_VERSION) warnings.push(`Made by a newer version (v${version}); unknown settings were skipped.`);
  const base = typeof raw.baseThemeId === 'string' && getTheme(raw.baseThemeId) ? raw.baseThemeId : 'adventure';
  if (raw.baseThemeId !== base) warnings.push(`Unknown base theme "${String(raw.baseThemeId)}" - using Adventure.`);
  const lookRaw = isObj(raw.look) ? raw.look : {};
  const look = sanitizeOverrides(lookRaw);
  const dropped = Object.keys(lookRaw).filter((k) => !(k in look));
  if (dropped.length) warnings.push(`Skipped ${dropped.length} unknown or invalid look setting${dropped.length === 1 ? '' : 's'}: ${dropped.slice(0, 6).join(', ')}${dropped.length > 6 ? '…' : ''}.`);
  const theme: ThemeFile = {
    format: THEME_FILE_FORMAT,
    version: THEME_FILE_VERSION,
    name: (typeof raw.name === 'string' && raw.name.trim().slice(0, 200)) || fallbackName,
    baseThemeId: base,
    look,
  };
  if (isObj(raw.palettes)) {
    const ground = hexList(raw.palettes.ground);
    const water = hexList(raw.palettes.water);
    if (ground.length || water.length) theme.palettes = { ground, water };
  }
  const presets = normalizePresets(raw.labelPresets);
  if (presets.length) theme.labelPresets = presets;
  else if (Array.isArray(raw.labelPresets) && raw.labelPresets.length) warnings.push('The label presets were not readable and were skipped.');
  const pathColour = isObj(raw.paths) ? parseColour(raw.paths.colour) : null;
  if (pathColour) theme.paths = { colour: toHex(pathColour) };
  return { theme, warnings, source: 'worldwatcher' };
}

/** The file's JSON text (stable key order, 2-space indent). */
export function encodeThemeFile(t: ThemeFile): string {
  const out: Record<string, unknown> = { format: THEME_FILE_FORMAT, version: THEME_FILE_VERSION, name: t.name, baseThemeId: t.baseThemeId, look: sanitizeOverrides(t.look) };
  if (t.palettes && (t.palettes.ground.length || t.palettes.water.length)) out.palettes = { ground: hexList(t.palettes.ground), water: hexList(t.palettes.water) };
  if (t.labelPresets?.length) out.labelPresets = normalizePresets(t.labelPresets);
  if (t.paths?.colour && parseColour(t.paths.colour)) out.paths = { colour: toHex(parseColour(t.paths.colour)!) };
  return `${JSON.stringify(out, null, 2)}\n`;
}

/** A theme capturing a map's current look: its theme id, overrides, palettes, path colour and
 * its own label presets. */
export function themeFromDocument(doc: Pick<MapProjectDoc, 'themeId' | 'themeOverrides' | 'mode' | 'labelPresets'> & { themeExtras?: ThemeExtras }, name: string): ThemeFile {
  const base = effectiveThemeId(doc.themeId, doc.mode);
  const t: ThemeFile = { format: THEME_FILE_FORMAT, version: THEME_FILE_VERSION, name: name.trim() || 'My theme', baseThemeId: getTheme(base) ? base : 'adventure', look: sanitizeOverrides(doc.themeOverrides) };
  const pal = doc.themeExtras?.palettes ?? builtinPalettes(t.baseThemeId);
  if (pal) t.palettes = { ground: [...pal.ground], water: [...pal.water] };
  if (doc.themeExtras?.pathColour) t.paths = { colour: doc.themeExtras.pathColour };
  if (doc.labelPresets?.length) t.labelPresets = doc.labelPresets.map((p) => ({ ...p }));
  return t;
}

/** A built-in theme as a theme file (theme.apply {builtinId}). */
export function builtinThemeFile(id: string): ThemeFile | null {
  const def = getTheme(id);
  if (!def) return null;
  return { format: THEME_FILE_FORMAT, version: THEME_FILE_VERSION, name: def.name, baseThemeId: id, look: {}, palettes: builtinPalettes(id) ?? undefined };
}

function builtinPalettes(id: string): ThemePalettes | null {
  const def = getTheme(id);
  return def ? { ground: def.groundColours.map((c) => toHex(c)), water: def.waterColours.map((c) => toHex(c)) } : null;
}

// ------------------------------------------------------------------------------ Wonderdraft

function looksLikeWonderdraft(raw: Record<string, unknown>): boolean {
  return ['water_texture', 'ground_texture', 'coastline_style', 'coastline_color', 'ground_colors'].some((k) => k in raw);
}

/** WD "r,g,b,a" floats -> 0..1 RGBA (or null). */
export function wdColour(v: unknown): [number, number, number, number] | null {
  if (typeof v !== 'string') return null;
  const parts = v.split(',').map((s) => Number(s.trim()));
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const c = (n: number) => Math.min(1, Math.max(0, n));
  return [c(parts[0]), c(parts[1]), c(parts[2]), c(parts.length > 3 ? parts[3] : 1)];
}

/** The closest built-in by textures, then coast colour - the base the overrides sit on. */
function closestBuiltin(water: string, ground: string, coast: [number, number, number, number] | null): string {
  let best = 'adventure';
  let bestScore = Infinity;
  for (const t of BUILTIN_THEMES) {
    let s = (t.waterTexture === water ? 0 : 4) + (t.groundTexture === ground ? 0 : 4);
    if (coast) s += Math.abs(t.coastlineColour[0] - coast[0]) + Math.abs(t.coastlineColour[1] - coast[1]) + Math.abs(t.coastlineColour[2] - coast[2]);
    if (s < bestScore) {
      bestScore = s;
      best = t.id;
    }
  }
  return best;
}

function fromWonderdraft(raw: Record<string, unknown>, name: string): Omit<DecodeResult, 'source'> {
  const warnings: string[] = [];
  const num = (k: string) => (typeof raw[k] === 'number' && Number.isFinite(raw[k]) ? (raw[k] as number) : undefined);
  const waterTexture = typeof raw.water_texture === 'string' && (WATER_TEXTURES as readonly string[]).includes(raw.water_texture) ? raw.water_texture : undefined;
  const groundTexture = typeof raw.ground_texture === 'string' && (GROUND_TEXTURES as readonly string[]).includes(raw.ground_texture) ? raw.ground_texture : undefined;
  if (raw.water_texture !== undefined && !waterTexture) warnings.push(`Water texture "${String(raw.water_texture)}" is not one we have - kept the base theme's.`);
  if (raw.ground_texture !== undefined && !groundTexture) warnings.push(`Ground texture "${String(raw.ground_texture)}" is not one we have - kept the base theme's.`);
  const coast = wdColour(raw.coastline_color);
  const outline = wdColour(raw.landmass_outline_color);
  const ground = Array.isArray(raw.ground_colors) ? raw.ground_colors.map(wdColour).filter((c): c is NonNullable<typeof c> => !!c) : [];
  const water = Array.isArray(raw.water_colors) ? raw.water_colors.map(wdColour).filter((c): c is NonNullable<typeof c> => !!c) : [];
  const base = closestBuiltin(waterTexture ?? '', groundTexture ?? '', coast);
  // The full look the file describes, built exactly like a built-in (themeLook) ...
  const def = { ...getTheme(base)! };
  if (waterTexture) def.waterTexture = waterTexture;
  if (groundTexture) def.groundTexture = groundTexture;
  if (num('water_hue') !== undefined) def.waterHue = num('water_hue')!;
  if (num('water_saturation') !== undefined) def.waterSaturation = num('water_saturation')!;
  if (num('water_value') !== undefined) def.waterValue = num('water_value')!;
  if (num('vignette_strength') !== undefined) def.vignetteStrength = num('vignette_strength')!;
  if (num('coastal_fx_distance') !== undefined) def.coastalFxDistance = num('coastal_fx_distance')!;
  if (num('coastline_style') !== undefined) def.coastlineStyle = num('coastline_style')!;
  if (coast) def.coastlineColour = coast;
  if (outline) def.outlineColour = outline;
  if (num('landmass_outline_blend') !== undefined) def.outlineBlend = num('landmass_outline_blend')!;
  if (ground.length) def.groundColours = ground;
  if (water.length) def.waterColours = water;
  const look: LookSettings = themeLook(def);
  look.coastStyle = coastStyleFromWd(def.coastlineStyle);
  const fresh = wdColour(raw.freshwater_color);
  const freshOutline = wdColour(raw.freshwater_outline_color);
  if (fresh) look.freshwaterColour = toHex(fresh, true);
  if (freshOutline) look.freshwaterOutlineColour = toHex(freshOutline, true);
  // ... stored as the difference from its base, like a map's own overrides.
  const baseLook = resolveLook(base, {});
  const diff: Record<string, unknown> = {};
  for (const k of LOOK_KEYS) if (JSON.stringify(look[k]) !== JSON.stringify(baseLook[k])) diff[k] = look[k];
  const theme: ThemeFile = { format: THEME_FILE_FORMAT, version: THEME_FILE_VERSION, name: (typeof raw.name === 'string' && raw.name.trim()) || name, baseThemeId: base, look: sanitizeOverrides(diff) };
  if (ground.length || water.length) theme.palettes = { ground: ground.map((c) => toHex(c)), water: water.map((c) => toHex(c)) };
  const path = wdColour(raw.path_color);
  if (path) theme.paths = { colour: toHex(path) };
  const presets = wdLabelPresets(raw.label_presets);
  if (presets.length) theme.labelPresets = presets;
  return { theme, warnings };
}

/** WD `label_presets` {Name: {font_name, font_size, font_color, font_outline_width,
 * font_outline_color}} -> LabelPreset[] (the conversion labelPresets.ts's table was made with). */
function wdLabelPresets(raw: unknown): LabelPreset[] {
  if (!isObj(raw)) return [];
  const out: unknown[] = [];
  for (const [name, v] of Object.entries(raw)) {
    if (!isObj(v)) continue;
    const colour = wdColour(v.font_color);
    const oc = wdColour(v.font_outline_color);
    const ow = typeof v.font_outline_width === 'number' ? v.font_outline_width : 0;
    const p: Record<string, unknown> = {
      id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'preset',
      name,
      font: typeof v.font_name === 'string' ? v.font_name : 'IM FELL DW Pica',
      size: typeof v.font_size === 'number' ? v.font_size : 32,
      colour: colour ? toHex(colour) : '#000000',
    };
    if (colour && colour[3] < 0.999) p.opacity = Math.round(colour[3] * 1000) / 1000;
    if (oc && ow > 0) p.outline = { width: ow, colour: toHex(oc), ...(oc[3] < 0.999 ? { opacity: Math.round(oc[3] * 1000) / 1000 } : {}) };
    out.push(p);
  }
  return normalizePresets(out);
}

// ------------------------------------------------------------------------------ partial apply

/** The theme's full values (base theme + its look). */
export function themeFileLook(t: ThemeFile, mode: 'atlas' | 'battlemap' = 'atlas'): LookSettings {
  return resolveLook(t.baseThemeId, t.look, mode);
}

export interface ApplyChange {
  path: string[];
  value: unknown;
}

/** The `editor.patch` changes applying `t` to `doc` for `groups` (default: all). Every look group
 * chosen: the map switches to the theme's base and its look whole. Some: the map keeps its theme
 * and gets the theme's resolved values for those groups' keys as overrides (other overrides
 * stay). Palettes / Paths go to `doc.themeExtras`, Labels to `doc.labelPresets` (the theme's own,
 * else its base theme's). Returns [] when nothing would change. */
export function themeApplyChanges(doc: Pick<MapProjectDoc, 'themeId' | 'themeOverrides' | 'mode' | 'labelPresets'> & { themeExtras?: ThemeExtras }, t: ThemeFile, groups: readonly ThemeGroup[] = THEME_GROUPS): ApplyChange[] {
  const want = new Set(groups);
  const changes: ApplyChange[] = [];
  const lookGroups = LOOK_GROUPS.filter((g) => want.has(g));
  if (lookGroups.length === LOOK_GROUPS.length) {
    if (doc.themeId !== t.baseThemeId) changes.push({ path: ['themeId'], value: t.baseThemeId });
    const next = sanitizeOverrides(t.look);
    if (JSON.stringify(next) !== JSON.stringify(sanitizeOverrides(doc.themeOverrides))) changes.push({ path: ['themeOverrides'], value: next });
  } else if (lookGroups.length) {
    const full = themeFileLook(t, doc.mode) as unknown as Record<string, unknown>;
    const current = sanitizeOverrides(doc.themeOverrides) as Record<string, unknown>;
    const next: Record<string, unknown> = { ...current };
    for (const g of lookGroups) for (const k of GROUP_KEYS[g]) next[k] = full[k];
    const clean = sanitizeOverrides(next);
    if (JSON.stringify(clean) !== JSON.stringify(current)) changes.push({ path: ['themeOverrides'], value: clean });
  }
  const extras: ThemeExtras = { ...(doc.themeExtras ?? {}) };
  let extrasChanged = false;
  if (want.has('palettes')) {
    const pal = t.palettes ?? builtinPalettes(t.baseThemeId) ?? undefined;
    if (JSON.stringify(pal) !== JSON.stringify(extras.palettes)) {
      if (pal) extras.palettes = { ground: [...pal.ground], water: [...pal.water] };
      else delete extras.palettes;
      extrasChanged = true;
    }
  }
  if (want.has('paths')) {
    const colour = t.paths?.colour;
    if (colour !== extras.pathColour) {
      if (colour) extras.pathColour = colour;
      else delete extras.pathColour;
      extrasChanged = true;
    }
  }
  if (extrasChanged) changes.push({ path: ['themeExtras'], value: extras });
  if (want.has('labels')) {
    const presets = t.labelPresets?.length ? t.labelPresets : doc.mode === 'atlas' ? themeLabelPresets(t.baseThemeId) : [];
    const next = normalizePresets(presets);
    if (JSON.stringify(next) !== JSON.stringify(normalizePresets(doc.labelPresets ?? []))) changes.push({ path: ['labelPresets'], value: next });
  }
  return changes;
}

/** Safe file name for a theme: "Misty Isles.wwtheme.json". */
export function themeFileName(name: string): string {
  return `${(name || 'theme').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'theme'}${THEME_FILE_EXT}`;
}
