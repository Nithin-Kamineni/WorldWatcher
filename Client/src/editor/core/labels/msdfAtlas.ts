/** msdf-atlas-gen JSON -> `FontMetrics` (Phase 6). The atlases are built offline by
 * Database/Maintainance/scripts/build_label_fonts.py with `-yorigin top`, so:
 *
 *   - planeBounds are em, y DOWN from the baseline (top < bottom) - already our convention;
 *   - atlasBounds are atlas px from the TOP-left, edges on half pixels;
 *   - metrics.ascender / descender are FLIPPED by yorigin top (ascender negative, descender
 *     positive): we negate both back to msdf-atlas-gen's usual (ascender +, descender -);
 *   - kerning is a list of {unicode1, unicode2, advance (em)} (the build merges GPOS pairs in).
 *
 * Pure; `layout.test.ts`. */
import { kernKey, type FontMetrics, type GlyphMetrics } from './fonts';

export interface MsdfAtlasJson {
  atlas: { type: string; distanceRange: number; size: number; width: number; height: number; yOrigin?: 'top' | 'bottom' };
  metrics: { emSize?: number; lineHeight: number; ascender: number; descender: number };
  glyphs: {
    unicode: number;
    advance: number;
    planeBounds?: { left: number; top: number; right: number; bottom: number };
    atlasBounds?: { left: number; top: number; right: number; bottom: number };
  }[];
  kerning?: { unicode1: number; unicode2: number; advance: number }[];
  /** Added by build_label_fonts.py: generator, source, charset, missing code points. */
  worldwatcher?: { fontId?: string; family?: string; generator?: { name: string; version: string } };
}

export function metricsFromAtlasJson(json: MsdfAtlasJson, family: string): FontMetrics {
  const a = json.atlas;
  const top = a.yOrigin !== 'bottom';
  const H = a.height;
  const glyphs = new Map<number, GlyphMetrics>();
  for (const g of json.glyphs) {
    const gm: GlyphMetrics = { advance: g.advance };
    if (g.planeBounds && g.atlasBounds) {
      const p = g.planeBounds;
      const b = g.atlasBounds;
      // yorigin bottom: plane y up from the baseline, atlas y up from the bottom - flip both.
      gm.plane = top ? { left: p.left, top: p.top, right: p.right, bottom: p.bottom } : { left: p.left, top: -p.top, right: p.right, bottom: -p.bottom };
      const y0 = top ? b.top : H - b.top;
      const y1 = top ? b.bottom : H - b.bottom;
      gm.atlas = { x: b.left, y: Math.min(y0, y1), w: b.right - b.left, h: Math.abs(y1 - y0) };
    }
    glyphs.set(g.unicode, gm);
  }
  const kerning = new Map<number, number>();
  for (const k of json.kerning ?? []) kerning.set(kernKey(k.unicode1, k.unicode2), k.advance);
  const asc = top ? -json.metrics.ascender : json.metrics.ascender;
  const desc = top ? -json.metrics.descender : json.metrics.descender;
  return {
    family,
    lineHeight: json.metrics.lineHeight,
    ascender: asc,
    descender: desc,
    glyphs,
    kerning,
    distanceRange: a.distanceRange,
    atlasWidth: a.width,
    atlasHeight: H,
    atlasEm: a.size,
  };
}
