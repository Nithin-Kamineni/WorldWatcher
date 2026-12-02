/** Labels (Phase 6, Plan/05 §1.1, Plan/03 §8): map text drawn with MSDF fonts.
 *
 * `doc.labels` is an UNORDERED set keyed by `id`, edited exactly like the Phase 5 vector items:
 * `labels` is a VectorCollection, so every edit is a `VectorDelta` through `Editor.writeVector`
 * (journaled `{t:'vector', coll:'labels'}`, undone with its inverse), drags are vector strokes,
 * and layer delete takes the items. Draw order: `z`, then id. Labels live on `labels` layers
 * (render order 12, above the effects).
 *
 * Shape (decided 2026-11-29): a label keeps its OWN curve - either WD's single `curve` value (an
 * arc) or its own `spline` (control points RELATIVE to the anchor, so moving a label is just
 * x / y). "Fit to path" copies a path's / territory's shape into `spline` once; there is no live
 * link. Optional fields are omitted when default. Pure; `labels.test.ts`. */

export type LabelAlign = 'left' | 'center' | 'right';

export interface LabelStroke {
  /** Image px (at the label's size, not em). */
  width: number;
  /** '#rrggbb' */
  colour: string;
  /** 0..1, default 1. */
  opacity?: number;
}

export interface LabelShadow {
  /** Image px offset. */
  dx: number;
  dy: number;
  /** Image px of softness. */
  blur: number;
  colour: string;
  /** 0..1 */
  opacity: number;
}

export interface LabelItem {
  id: string;
  /** A `labels` layer. */
  layer: string;
  /** Verbatim; '\n' separates lines. Never empty. */
  text: string;
  /** Anchor, image px: the centre of the text block (straight), the arc's / spline's middle. */
  x: number;
  y: number;
  /** Font family name as listed by labels/fonts.ts (`FONT_FAMILIES`), e.g. 'IM Fell DW Pica'.
   * Unknown names draw with the default font. */
  font: string;
  /** Em size in image px. */
  size: number;
  colour: string;
  /** 0..1, default 1 (multiplies everything). */
  opacity?: number;
  /** Default 'center'. On a curve it places the text along the curve (start / middle / end). */
  align?: LabelAlign;
  /** Radians, clockwise. Straight and arc labels only (a spline carries its own direction). */
  rotation?: number;
  /** Extra space between letters, in em. Default 0. */
  letterSpacing?: number;
  /** Line height in em. Default 1.2. */
  lineHeight?: number;
  /** WD curvature, -1..1: the arc the baseline bends through is `curve x 180°`; + arches up
   * (centre below, a "∩"), - sags. 0 / omitted = straight. Ignored when `spline` is set. */
  curve?: number;
  /** Own curve: Catmull-Rom control points, flat, RELATIVE to (x, y). At least 2 points. */
  spline?: number[];
  outline?: LabelStroke | null;
  /** WD "glow": a soft wide halo behind the outline. */
  glow?: LabelStroke | null;
  shadow?: LabelShadow | null;
  /** Preset this label was made from (information only; editing a preset doesn't restyle). */
  preset?: string;
  /** Order inside the layer; ties break on id. Default 0. */
  z?: number;
  /** R9 (Plan 12 S5, document/featureNames.ts): this label names a feature - a river (its river
   * id), a range, a sea, a lake. Renaming the feature relabels it, on every map of the chain. */
  featureId?: string;
}

export const DEFAULT_LINE_HEIGHT = 1.2;

// ------------------------------------------------------------------------------ presets

/** What a name generator rolls for a preset (random tables tagged `names:<kind>`, decided
 * 2026-11-29; the seed is Database/Maintainance/scripts/seed_name_tags.py). */
export const NAME_KINDS = ['country', 'region', 'settlement', 'building', 'tavern', 'dungeon', 'water', 'terrain', 'person'] as const;
export type NameKind = (typeof NAME_KINDS)[number];

/** A label style bundle (Plan/03 §8 "Label presets ... saved in themes"). Sizes are in
 * Wonderdraft px at WD's 1920 px reference width; `presetSizePx` scales them to the map. */
export interface LabelPreset {
  id: string;
  name: string;
  font: string;
  /** WD px at a 1920-wide map. */
  size: number;
  colour: string;
  opacity?: number;
  outline?: LabelStroke | null;
  glow?: LabelStroke | null;
  shadow?: LabelShadow | null;
  letterSpacing?: number;
  /** New labels of this preset start curved this much. */
  curve?: number;
  nameKind?: NameKind;
}

/** WD sizes are authored against a 1920 px wide map; ours are 8K. */
export const WD_REFERENCE_WIDTH = 1920;

export function presetSizePx(preset: Pick<LabelPreset, 'size'>, canvas: { width: number; height: number }): number {
  return Math.max(4, Math.round((preset.size * Math.max(canvas.width, canvas.height)) / WD_REFERENCE_WIDTH));
}

/** The label fields a preset sets (everything but position, text and layer). */
export function presetStyle(preset: LabelPreset, canvas: { width: number; height: number }): Omit<LabelItem, 'id' | 'layer' | 'text' | 'x' | 'y'> {
  const s: Omit<LabelItem, 'id' | 'layer' | 'text' | 'x' | 'y'> = { font: preset.font, size: presetSizePx(preset, canvas), colour: preset.colour, preset: preset.id };
  if (preset.opacity !== undefined && preset.opacity < 1) s.opacity = preset.opacity;
  if (preset.outline) s.outline = { ...preset.outline, width: (preset.outline.width * Math.max(canvas.width, canvas.height)) / WD_REFERENCE_WIDTH };
  if (preset.glow) s.glow = { ...preset.glow, width: (preset.glow.width * Math.max(canvas.width, canvas.height)) / WD_REFERENCE_WIDTH };
  if (preset.shadow) s.shadow = { ...preset.shadow };
  if (preset.letterSpacing) s.letterSpacing = preset.letterSpacing;
  if (preset.curve) s.curve = preset.curve;
  return s;
}

// ------------------------------------------------------------------------------ normalise

const HEX = /^#[0-9a-fA-F]{6}$/;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const colour = (v: unknown, d: string) => (typeof v === 'string' && HEX.test(v) ? v : d);

export function normalizeStroke(raw: unknown): LabelStroke | null {
  if (!isObj(raw) || !finite(raw.width) || raw.width <= 0) return null;
  const s: LabelStroke = { width: Math.min(raw.width, 4096), colour: colour(raw.colour, '#000000') };
  if (finite(raw.opacity) && raw.opacity < 1) s.opacity = clamp(raw.opacity, 0, 1);
  return s;
}

export function normalizeShadow(raw: unknown): LabelShadow | null {
  if (!isObj(raw)) return null;
  const opacity = finite(raw.opacity) ? clamp(raw.opacity, 0, 1) : 0.5;
  if (opacity <= 0) return null;
  return {
    dx: finite(raw.dx) ? raw.dx : 2,
    dy: finite(raw.dy) ? raw.dy : 2,
    blur: finite(raw.blur) ? Math.max(0, raw.blur) : 2,
    colour: colour(raw.colour, '#000000'),
    opacity,
  };
}

export function normalizeLabel(raw: unknown): LabelItem | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.layer !== 'string') return null;
  if (typeof raw.text !== 'string' || !raw.text.trim()) return null;
  if (!finite(raw.x) || !finite(raw.y)) return null;
  const l: LabelItem = {
    id: raw.id,
    layer: raw.layer,
    text: raw.text,
    x: raw.x,
    y: raw.y,
    font: typeof raw.font === 'string' && raw.font ? raw.font : 'IM Fell DW Pica',
    size: finite(raw.size) && raw.size > 0 ? Math.min(raw.size, 8192) : 64,
    colour: colour(raw.colour, '#3b2a1a'),
  };
  if (finite(raw.opacity) && raw.opacity < 1) l.opacity = clamp(raw.opacity, 0, 1);
  if (raw.align === 'left' || raw.align === 'right') l.align = raw.align;
  if (finite(raw.rotation) && raw.rotation !== 0) l.rotation = raw.rotation;
  if (finite(raw.letterSpacing) && raw.letterSpacing !== 0) l.letterSpacing = clamp(raw.letterSpacing, -0.5, 4);
  if (finite(raw.lineHeight) && raw.lineHeight > 0 && raw.lineHeight !== DEFAULT_LINE_HEIGHT) l.lineHeight = clamp(raw.lineHeight, 0.5, 4);
  if (finite(raw.curve) && raw.curve !== 0) l.curve = clamp(raw.curve, -1, 1);
  if (Array.isArray(raw.spline) && raw.spline.length >= 4 && raw.spline.length % 2 === 0 && raw.spline.every(finite)) l.spline = raw.spline as number[];
  const outline = normalizeStroke(raw.outline);
  if (outline) l.outline = outline;
  const glow = normalizeStroke(raw.glow);
  if (glow) l.glow = glow;
  const shadow = raw.shadow ? normalizeShadow(raw.shadow) : null;
  if (shadow) l.shadow = shadow;
  if (typeof raw.preset === 'string' && raw.preset) l.preset = raw.preset;
  if (finite(raw.z) && raw.z !== 0) l.z = raw.z;
  if (typeof raw.featureId === 'string' && raw.featureId) l.featureId = raw.featureId;
  return l;
}

export function normalizeLabels(raw: unknown): LabelItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: LabelItem[] = [];
  for (const r of raw) {
    const it = normalizeLabel(r);
    if (!it || seen.has(it.id)) continue;
    seen.add(it.id);
    out.push(it);
  }
  return out;
}

export function normalizePreset(raw: unknown): LabelPreset | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.name !== 'string') return null;
  const p: LabelPreset = {
    id: raw.id,
    name: raw.name || raw.id,
    font: typeof raw.font === 'string' && raw.font ? raw.font : 'IM Fell DW Pica',
    size: finite(raw.size) && raw.size > 0 ? Math.min(raw.size, 1024) : 28,
    colour: colour(raw.colour, '#3b2a1a'),
  };
  if (finite(raw.opacity) && raw.opacity < 1) p.opacity = clamp(raw.opacity, 0, 1);
  const outline = normalizeStroke(raw.outline);
  if (outline) p.outline = outline;
  const glow = normalizeStroke(raw.glow);
  if (glow) p.glow = glow;
  const shadow = raw.shadow ? normalizeShadow(raw.shadow) : null;
  if (shadow) p.shadow = shadow;
  if (finite(raw.letterSpacing) && raw.letterSpacing !== 0) p.letterSpacing = clamp(raw.letterSpacing, -0.5, 4);
  if (finite(raw.curve) && raw.curve !== 0) p.curve = clamp(raw.curve, -1, 1);
  if ((NAME_KINDS as readonly string[]).includes(raw.nameKind as string)) p.nameKind = raw.nameKind as NameKind;
  return p;
}

/** A document's own presets (added / edited per map): invalid dropped, duplicate ids keep the first. */
export function normalizePresets(raw: unknown): LabelPreset[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: LabelPreset[] = [];
  for (const r of raw) {
    const p = normalizePreset(r);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out;
}
