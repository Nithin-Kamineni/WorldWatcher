/** Path style maths (Phase 5): where the dashes, dots and arrows of each Wonderdraft style fall
 * along a path. The renderer tiles WD's strip textures (textures/paths/path_*.png, 16 px tall)
 * along the curve; this is the same pattern as numbers, used for the texture coordinate, for the
 * flat fallback before a strip has loaded, and for tests.
 *
 * A strip of width W and height 16 repeats every `W / 16 x width` px along the path, so the
 * pattern scales with the stroke. Closed loops stretch the period to a whole number of repeats so
 * the seam doesn't show. Pure; `dash.test.ts`. */
import { PATH_STYLE_INFO, type PathStyle } from '../document/vector';

/** "On" spans of one pattern period, in strip px (alpha > 50% columns of the WD strips, measured
 * from the 0A extraction). Styles that are continuous along the path have one full span. */
const STRIP_SPANS: Partial<Record<PathStyle, { width: number; on: Array<[number, number]> }>> = {
  dotted: { width: 32, on: [[1, 15]] },
  dashed: { width: 48, on: [[1, 31]] },
  dashDot: { width: 56, on: [[1, 31], [37, 51]] },
  dashDotDot: { width: 72, on: [[1, 31], [36, 50], [55, 69]] },
  arrows: { width: 48, on: [[1, 22], [25, 46]] },
  hash: { width: 72, on: [[2, 7], [12, 17], [24, 28], [33, 38], [44, 48], [54, 58], [63, 68]] },
};

/** One repeat of the style along the path, px. */
export function stylePeriod(style: PathStyle, width: number): number {
  return PATH_STYLE_INFO[style].period * Math.max(0.5, width);
}

/** The period actually used: closed loops get a whole number of repeats. */
export function fittedPeriod(style: PathStyle, width: number, length: number, closed: boolean): number {
  const p = stylePeriod(style, width);
  if (!closed || length <= 0) return p;
  return length / Math.max(1, Math.round(length / p));
}

/** Texture u (in repeats) at arc length `s`. */
export function stripU(s: number, period: number): number {
  return s / period;
}

/** Whether a style draws continuously (no gaps along the path). */
export function isContinuous(style: PathStyle): boolean {
  return !STRIP_SPANS[style];
}

/** The drawn ("on") arc-length intervals of a style over a path of `length` px, in order. A
 * continuous style gives one interval covering the whole length. */
export function dashIntervals(style: PathStyle, width: number, length: number, closed = false): Array<[number, number]> {
  if (length <= 0) return [];
  const spans = STRIP_SPANS[style];
  if (!spans) return [[0, length]];
  const period = fittedPeriod(style, width, length, closed);
  const k = period / spans.width;
  const out: Array<[number, number]> = [];
  for (let base = 0; base < length; base += period) {
    for (const [a, b] of spans.on) {
      const s0 = base + a * k;
      if (s0 >= length) break;
      out.push([s0, Math.min(length, base + b * k)]);
    }
  }
  return out;
}
