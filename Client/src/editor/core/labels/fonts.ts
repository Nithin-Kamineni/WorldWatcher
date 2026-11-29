/** Label fonts (Phase 6): the families labels can use and a registry of their MSDF metrics.
 *
 * Decided 2026-11-29: the fonts are Wonderdraft's 15 extracted ones (all open-licence Google
 * Fonts), served from disk like the rest of the WD art; their MSDF atlases are built OFFLINE by a
 * seed script (Latin + Latin Extended, kerning). A glyph a font lacks draws with the default font.
 *
 * This module is the pure half: the family list, name matching, the metrics shape every consumer
 * reads (layout, hit tests, the renderer) and a registry the loader fills. Until a family's real
 * metrics land, `fontMetrics` returns an APPROXIMATE stand-in (`approximate: true`) so layout,
 * bounds and hit tests work from the first frame; `onFontsChanged` fires when real metrics
 * arrive, and the label index / renderer re-lay the labels using that family.
 *
 * Metric units are em (1 = the label's `size` in image px), y DOWN from the baseline. */
import { BANK_FONTS, WD_FONT_STYLES, type FontStyleClass } from './bankFonts';

export type { FontStyleClass } from './bankFonts';

/** Every family the label tool offers, as the UI shows it. The first is the default. Names match
 * Wonderdraft's `fonts/*.ttf` (WD theme files spell some differently - see `canonicalFamily`). */
export const FONT_FAMILIES = [
  'IM Fell DW Pica',
  'IM Fell English Italic',
  'Aladin',
  'Barlow Condensed',
  'Bilbo',
  'Cinzel Decorative',
  'East Sea Dokdo',
  'Fredericka the Great',
  'Gentium Book Basic',
  'Katibeh',
  'Lancelot',
  'Marko One',
  'Merriweather',
  'Metamorphous',
  'Uncial Antiqua',
] as const;

export const DEFAULT_FONT = FONT_FAMILIES[0];

/** A URL-safe id per family: 'IM Fell DW Pica' -> 'im-fell-dw-pica' (the atlas file names). */
export function fontId(family: string): string {
  return family
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Phase 8: Wonderdraft's 15 first (the default stays IM Fell DW Pica), then the asset bank's
 * fonts (bankFonts.ts). The label tool's picker groups them "Wonderdraft" / "More fonts". */
export const ALL_FONT_FAMILIES: readonly string[] = [...FONT_FAMILIES, ...BANK_FONTS.map((f) => f.family)];

export type FontGroup = 'wonderdraft' | 'bank';

export interface FontInfo {
  family: string;
  id: string;
  group: FontGroup;
  styleClass: FontStyleClass;
}

const BY_ID = new Map<string, string>(ALL_FONT_FAMILIES.map((f) => [fontId(f), f]));
const WD_SET = new Set<string>(FONT_FAMILIES);
const BANK_CLASS = new Map<string, FontStyleClass>(BANK_FONTS.map((f) => [f.family, f.styleClass]));

/** Every family with its group and style class, in picker order. */
export const FONT_INFO: readonly FontInfo[] = ALL_FONT_FAMILIES.map((family) => ({
  family,
  id: fontId(family),
  group: WD_SET.has(family) ? 'wonderdraft' : 'bank',
  styleClass: WD_FONT_STYLES[family] ?? BANK_CLASS.get(family) ?? 'serif',
}));

/** 'wonderdraft' or 'bank' for a listed family (any spelling; unknown names = the default's). */
export function fontGroup(family: string): FontGroup {
  return WD_SET.has(canonicalFamily(family)) ? 'wonderdraft' : 'bank';
}

/** The style class of a listed family (any spelling; unknown names = the default's). */
export function fontStyleClass(family: string): FontStyleClass {
  const fam = canonicalFamily(family);
  return WD_FONT_STYLES[fam] ?? BANK_CLASS.get(fam) ?? 'serif';
}

/** The listed family a name refers to, or null when it names none (case / punctuation
 * insensitive; a WD spelling or a weight suffix like 'Gentium Book Basic Bold' still matches). */
export function resolveFamily(name: string | undefined | null): string | null {
  if (!name) return null;
  const id = fontId(name);
  const hit = BY_ID.get(id);
  if (hit) return hit;
  // 'gentium-book-basic-bold' -> 'gentium-book-basic'; the LONGEST listed prefix wins, so
  // 'cinzel-decorative-bold' is Cinzel Decorative, not the bank's Cinzel.
  let best: string | null = null;
  let bestLen = 0;
  for (const [fid, fam] of BY_ID) {
    if (fid.length > bestLen && id.startsWith(`${fid}-`)) {
      best = fam;
      bestLen = fid.length;
    }
  }
  return best;
}

/** The listed family a name refers to (case / punctuation insensitive; WD theme spellings like
 * 'IM FELL DW Pica' or 'Gentium Book Basic Bold' map onto the extracted files), or the default. */
export function canonicalFamily(name: string | undefined | null): string {
  return resolveFamily(name) ?? DEFAULT_FONT;
}

export interface GlyphMetrics {
  /** Pen advance, em. */
  advance: number;
  /** Plane bounds of the glyph quad, em, y down from the baseline (top < bottom). Absent for
   * glyphs with nothing to draw (space). */
  plane?: { left: number; top: number; right: number; bottom: number };
  /** The glyph's rect in the atlas, atlas px (top-left origin). */
  atlas?: { x: number; y: number; w: number; h: number };
}

export interface FontMetrics {
  family: string;
  /** em */
  lineHeight: number;
  /** em above the baseline (positive). */
  ascender: number;
  /** em below the baseline (NEGATIVE, msdf-atlas-gen convention). */
  descender: number;
  glyphs: ReadonlyMap<number, GlyphMetrics>;
  /** Extra advance (em) between a pair, keyed by `kernKey(a, b)`. */
  kerning: ReadonlyMap<number, number>;
  /** MSDF pixel range of the atlas (the shader's `uDistanceRange`). */
  distanceRange: number;
  /** Atlas size in px (0 for the approximate stand-in). */
  atlasWidth: number;
  atlasHeight: number;
  /** Atlas em size in px (glyph px per em in the atlas). */
  atlasEm: number;
  /** True for the stand-in used until the real metrics have loaded. */
  approximate?: boolean;
}

export const kernKey = (a: number, b: number): number => a * 0x110000 + b;

// ------------------------------------------------------------------------------ stand-in

const NARROW = new Set('iljtfI.,;:\'!|`'.split('').map((c) => c.codePointAt(0)!));
const WIDE = new Set('mwMWŒœÆæ@%'.split('').map((c) => c.codePointAt(0)!));

function approxGlyph(code: number): GlyphMetrics {
  if (code === 32 || code === 0xa0) return { advance: 0.28 };
  const upper = code >= 65 && code <= 90;
  const adv = NARROW.has(code) ? 0.28 : WIDE.has(code) ? 0.85 : upper ? 0.66 : 0.52;
  return { advance: adv, plane: { left: 0.03, top: upper ? -0.72 : -0.55, right: adv - 0.03, bottom: 0.18 } };
}

const approxCache = new Map<string, FontMetrics>();

/** A deterministic stand-in: plausible advances, no kerning, no atlas. */
export function approximateMetrics(family: string): FontMetrics {
  let m = approxCache.get(family);
  if (m) return m;
  const glyphs = new Map<number, GlyphMetrics>();
  for (let c = 32; c < 127; c++) glyphs.set(c, approxGlyph(c));
  m = {
    family,
    lineHeight: 1.2,
    ascender: 0.9,
    descender: -0.25,
    glyphs: new Proxy(glyphs, {
      get(target, prop, recv) {
        if (prop === 'get') return (code: number) => target.get(code) ?? approxGlyph(code);
        if (prop === 'has') return () => true;
        const v = Reflect.get(target, prop, recv);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }),
    kerning: new Map(),
    distanceRange: 4,
    atlasWidth: 0,
    atlasHeight: 0,
    atlasEm: 0,
    approximate: true,
  };
  approxCache.set(family, m);
  return m;
}

// ------------------------------------------------------------------------------ registry

const loaded = new Map<string, FontMetrics>();
const listeners = new Set<(family: string) => void>();
/** Bumped whenever a family's metrics are registered. */
let version = 0;

/** The metrics labels in `family` lay out with: the real ones once registered, else the stand-in. */
export function fontMetrics(family: string): FontMetrics {
  const fam = canonicalFamily(family);
  return loaded.get(fam) ?? approximateMetrics(fam);
}

export function hasRealMetrics(family: string): boolean {
  return loaded.has(canonicalFamily(family));
}

/** The loader (render/labelFonts.ts) calls this when a family's atlas JSON has arrived. */
export function registerFontMetrics(metrics: FontMetrics): void {
  const fam = canonicalFamily(metrics.family);
  loaded.set(fam, { ...metrics, family: fam, approximate: false });
  version++;
  for (const l of listeners) l(fam);
}

export function onFontsChanged(listener: (family: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function fontsVersion(): number {
  return version;
}

// ------------------------------------------------------------------------------ fallback

/** The font a glyph the label's own font lacks is drawn with: Wonderdraft's default_font.ttf, built
 * into its own atlas as fontId 'default' (not a family the UI lists). */
export const FALLBACK_FONT_ID = 'default';

let fallback: FontMetrics | null = null;

/** The fallback font's real metrics once loaded, else null (layout then uses the label font's '?'). */
export function fallbackMetrics(): FontMetrics | null {
  return fallback;
}

/** The loader calls this when the fallback atlas has arrived; listeners hear `FALLBACK_FONT_ID`. */
export function registerFallbackMetrics(metrics: FontMetrics): void {
  fallback = { ...metrics, family: FALLBACK_FONT_ID, approximate: false };
  version++;
  for (const l of listeners) l(FALLBACK_FONT_ID);
}

/** Tests only: forget every registered family. */
export function resetFontRegistry(): void {
  loaded.clear();
  fallback = null;
  version++;
}
