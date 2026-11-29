/** Label layout (Phase 6): where every glyph of a label goes, in image px - straight, on an arc
 * (WD `curve`) or along the label's own spline. One function shared by the renderer, the index
 * (bounds), hit tests and in-place editing (caret positions), cached per item IDENTITY + metrics
 * (a font loading swaps the metrics object, which invalidates the entry).
 *
 * Conventions: a glyph's local frame has its origin on the line's MIDLINE (half-way between
 * ascender and descender) at the centre of its advance, x along the text, y down; `rot` turns that
 * frame clockwise into image space. Curves place each glyph's advance-centre on the curve and turn
 * it to the tangent, so the text's midline follows the curve.
 *
 * Pure (no Pixi); `layout.test.ts`. */
import type { LabelItem } from '../document/labels';
import { DEFAULT_LINE_HEIGHT } from '../document/labels';
import { sampleSpline, cumulativeLengths } from '../vector/spline';
import type { AABB } from '../vector/geometry';
import { fallbackMetrics, fontMetrics, kernKey, type FontMetrics, type GlyphMetrics } from './fonts';

export interface PlacedGlyph {
  /** Unicode code point. */
  code: number;
  /** Index into the label's text (UTF-16 offset), for carets and selection. */
  index: number;
  line: number;
  /** Glyph frame origin (midline, advance centre), image px. */
  x: number;
  y: number;
  /** Radians clockwise. */
  rot: number;
  /** The glyph's metrics (the font's, or the stand-in for a glyph it lacks). */
  glyph: GlyphMetrics;
  /** Advance in image px (incl. letter spacing after it, excl. kerning). */
  advance: number;
  /** True when the label's font lacks this glyph (draw with the default font). */
  missing: boolean;
  /** True when `glyph` is the FALLBACK font's (its plane / atlas rect index the fallback atlas).
   * A missing glyph before the fallback has loaded carries the label font's '?' instead. */
  fromFallback?: boolean;
}

export interface LabelLine {
  /** [start, end) UTF-16 offsets of the line in the text (excl. the '\n'). */
  start: number;
  end: number;
  /** Unrotated width, image px. */
  width: number;
}

export interface LabelLayout {
  metrics: FontMetrics;
  /** Image px per em (= item.size). */
  scale: number;
  glyphs: PlacedGlyph[];
  lines: LabelLine[];
  /** Per glyph cell (advance x line height) a quad, 8 numbers (TL, TR, BR, BL) image px: what a
   * click hits. Whitespace has cells too, so a click between words still hits the label. */
  cells: Float32Array;
  /** Drawn bounds incl. outline, glow and shadow. */
  bounds: AABB;
  /** Bounds of the text cells only (selection box). */
  textBounds: AABB;
  /** The curve the text follows, flat image px (straight labels: the midline of line 0). */
  path: number[];
  /** The fallback font's metrics this layout used for missing glyphs (null = not loaded). */
  fallback: FontMetrics | null;
}

/** The glyph to lay out for `code`: the font's own, else the fallback font's (drawn from its
 * atlas), else the font's '?' until the fallback has loaded. */
function glyphOf(m: FontMetrics, code: number, fb: FontMetrics | null): { g: GlyphMetrics; missing: boolean; fromFallback: boolean } {
  const g = m.glyphs.get(code);
  if (g) return { g, missing: false, fromFallback: false };
  const f = fb?.glyphs.get(code);
  if (f) return { g: f, missing: true, fromFallback: true };
  const q = m.glyphs.get(63); // '?'
  return { g: q ?? { advance: 0.5 }, missing: true, fromFallback: false };
}

interface LineRun {
  start: number;
  end: number;
  /** Per char: code, index, x centre (px from line start), advance px. */
  chars: { code: number; index: number; cx: number; adv: number; g: GlyphMetrics; missing: boolean; fromFallback: boolean }[];
  width: number;
}

/** Lines of text with pen positions (px from each line's start), kerning and letter spacing. */
export function shapeLines(text: string, m: FontMetrics, size: number, letterSpacing = 0, fb: FontMetrics | null = null): LineRun[] {
  const out: LineRun[] = [];
  let line: LineRun = { start: 0, end: 0, chars: [], width: 0 };
  let pen = 0;
  let prev = -1;
  const spacing = letterSpacing * size;
  const finish = (end: number) => {
    line.end = end;
    // No trailing letter spacing after the last glyph.
    line.width = Math.max(0, pen - (line.chars.length ? spacing : 0));
    out.push(line);
  };
  for (let i = 0; i < text.length; ) {
    const code = text.codePointAt(i)!;
    const len = code > 0xffff ? 2 : 1;
    if (code === 10) {
      finish(i);
      line = { start: i + 1, end: i + 1, chars: [], width: 0 };
      pen = 0;
      prev = -1;
      i += len;
      continue;
    }
    if (code === 13) {
      i += len;
      continue;
    }
    if (prev >= 0) pen += (m.kerning.get(kernKey(prev, code)) ?? 0) * size;
    const { g, missing, fromFallback } = glyphOf(m, code, fb);
    const adv = g.advance * size;
    line.chars.push({ code, index: i, cx: pen + adv / 2, adv: adv + spacing, g, missing, fromFallback });
    pen += adv + spacing;
    prev = code;
    i += len;
  }
  finish(text.length);
  return out;
}

const cache = new WeakMap<LabelItem, LabelLayout>();

/** The layout of `item` with its family's current metrics (cached per item identity). */
export function labelLayout(item: LabelItem): LabelLayout {
  const m = fontMetrics(item.font);
  const fb = m.approximate ? null : fallbackMetrics();
  const hit = cache.get(item);
  if (hit && hit.metrics === m && hit.fallback === fb) return hit;
  const l = layoutWith(item, m, fb);
  cache.set(item, l);
  return l;
}

/** Lay a label out with explicit metrics (tests, previews). */
export function layoutWith(item: LabelItem, m: FontMetrics, fb: FontMetrics | null = null): LabelLayout {
  const size = item.size;
  const lh = (item.lineHeight ?? DEFAULT_LINE_HEIGHT) * size;
  const runs = shapeLines(item.text, m, size, item.letterSpacing ?? 0, fb);
  const n = runs.length;
  const align = item.align ?? 'center';
  const glyphs: PlacedGlyph[] = [];
  const cellsArr: number[] = [];
  const halfCell = lh / 2;
  let path: number[] = [];

  // Places a glyph cell (half advance `ha`) at frame (x, y, rot).
  const cell = (x: number, y: number, rot: number, ha: number) => {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const corners = [
      [-ha, -halfCell],
      [ha, -halfCell],
      [ha, halfCell],
      [-ha, halfCell],
    ];
    for (const [lx, ly] of corners) cellsArr.push(x + lx * c - ly * s, y + lx * s + ly * c);
  };

  const curve = item.spline ? 0 : (item.curve ?? 0);
  if (item.spline && item.spline.length >= 4) {
    // ---- own spline: control points relative to the anchor
    const abs: number[] = new Array(item.spline.length);
    for (let i = 0; i < item.spline.length; i += 2) {
      abs[i] = item.spline[i] + item.x;
      abs[i + 1] = item.spline[i + 1] + item.y;
    }
    const xy = sampleSpline(abs, false, Math.max(1, size / 16)).xy;
    path = xy;
    const cum = cumulativeLengths(xy);
    runs.forEach((run, li) => {
      // Line offset along the normal (+ = below the curve, i.e. to the right of travel).
      const off = (li - (n - 1) / 2) * lh;
      // Glyphs advance by length measured on the curve offset to the cell's INNER edge, so on the
      // inside of a tight bend the cells don't overlap (innerEdgeLengths).
      const eff = innerEdgeLengths(xy, cum, off - halfCell, off + halfCell);
      const total = eff[eff.length - 1] ?? 0;
      const s0 = align === 'left' ? 0 : align === 'right' ? total - run.width : (total - run.width) / 2;
      for (const ch of run.chars) {
        const p = pointAt(xy, cum, effToArc(eff, cum, s0 + ch.cx));
        const nx = -p.ty;
        const ny = p.tx;
        const x = p.x + nx * off;
        const y = p.y + ny * off;
        const rot = Math.atan2(p.ty, p.tx);
        glyphs.push({ code: ch.code, index: ch.index, line: li, x, y, rot, glyph: ch.g, advance: ch.adv, missing: ch.missing, fromFallback: ch.fromFallback });
        cell(x, y, rot, ch.adv / 2);
      }
    });
  } else if (Math.abs(curve) > 1e-4) {
    // ---- WD arc: the widest line spans curve x 180 degrees
    const widest = Math.max(1, ...runs.map((r) => r.width));
    const theta = Math.abs(curve) * Math.PI;
    // Letters advance by arc length on each line's INNER edge (radius r - halfCell, the side
    // toward the centre), so cells never overlap on the inside of the bend; the middle line's
    // inner edge spans exactly curve x 180 degrees for the widest line.
    const R = widest / theta + halfCell;
    const minInner = halfCell * 0.25;
    const up = curve > 0; // "∩": centre below the anchor
    const rot0 = item.rotation ?? 0;
    const c0 = Math.cos(rot0);
    const s0r = Math.sin(rot0);
    const toImage = (lx: number, ly: number) => [item.x + lx * c0 - ly * s0r, item.y + lx * s0r + ly * c0];
    runs.forEach((run, li) => {
      const off = (li - (n - 1) / 2) * lh; // + = lower line
      // ∩: lower lines are nearer the centre (smaller radius); ∪: further.
      const r = Math.max(1e-3, up ? R - off : R + off);
      const start = align === 'left' ? -widest / 2 : align === 'right' ? widest / 2 - run.width : -run.width / 2;
      for (const ch of run.chars) {
        // Arc length along THIS line's inner edge, so letters keep their spacing on every line.
        const s = start + ch.cx;
        const phi = s / Math.max(minInner, r - halfCell);
        let lx: number;
        let ly: number;
        let rot: number;
        if (up) {
          lx = r * Math.sin(phi);
          ly = R - r * Math.cos(phi);
          rot = phi;
        } else {
          lx = r * Math.sin(phi);
          ly = -R + r * Math.cos(phi);
          rot = -phi;
        }
        const [x, y] = toImage(lx, ly);
        glyphs.push({ code: ch.code, index: ch.index, line: li, x, y, rot: rot + rot0, glyph: ch.g, advance: ch.adv, missing: ch.missing, fromFallback: ch.fromFallback });
        cell(x, y, rot + rot0, ch.adv / 2);
      }
    });
    // The midline of the middle of the block, for snapping / display.
    const steps = 24;
    for (let i = 0; i <= steps; i++) {
      const s = -widest / 2 + (widest * i) / steps;
      const phi = s / (R - halfCell);
      const [x, y] = up ? toImage(R * Math.sin(phi), R - R * Math.cos(phi)) : toImage(R * Math.sin(phi), -R + R * Math.cos(phi));
      path.push(x, y);
    }
  } else {
    // ---- straight
    const rot = item.rotation ?? 0;
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const widest = Math.max(0, ...runs.map((r) => r.width));
    runs.forEach((run, li) => {
      const ly = (li - (n - 1) / 2) * lh;
      const start = align === 'left' ? -widest / 2 : align === 'right' ? widest / 2 - run.width : -run.width / 2;
      for (const ch of run.chars) {
        const lx = start + ch.cx;
        const x = item.x + lx * c - ly * s;
        const y = item.y + lx * s + ly * c;
        glyphs.push({ code: ch.code, index: ch.index, line: li, x, y, rot, glyph: ch.g, advance: ch.adv, missing: ch.missing, fromFallback: ch.fromFallback });
        cell(x, y, rot, ch.adv / 2);
      }
      if (li === 0) {
        const a = -widest / 2;
        const b = widest / 2;
        path = [item.x + a * c - ly * s, item.y + a * s + ly * c, item.x + b * c - ly * s, item.y + b * s + ly * c];
      }
    });
  }

  const cells = new Float32Array(cellsArr);
  const textBounds = boundsOfFlat(cellsArr, item.x, item.y);
  // The glow reaches past the outline (the shader stacks them); 0.15 em covers italic overhang.
  const pad = (item.outline?.width ?? 0) + (item.glow?.width ?? 0) + 0.15 * size + 1;
  const sh = item.shadow;
  const bounds: AABB = {
    minX: textBounds.minX - pad + Math.min(0, sh ? sh.dx - sh.blur : 0),
    minY: textBounds.minY - pad + Math.min(0, sh ? sh.dy - sh.blur : 0),
    maxX: textBounds.maxX + pad + Math.max(0, sh ? sh.dx + sh.blur : 0),
    maxY: textBounds.maxY + pad + Math.max(0, sh ? sh.dy + sh.blur : 0),
  };
  return {
    metrics: m,
    scale: size,
    glyphs,
    lines: runs.map((r) => ({ start: r.start, end: r.end, width: r.width })),
    cells,
    bounds,
    textBounds,
    path,
    fallback: fb,
  };
}

/** Below this fraction of the midline length, a curve's inner edge is treated as this short: the
 * curve is tighter than half a cell, where no spacing could keep rigid cells apart. */
const MIN_INNER_RATIO = 0.1;

/** Cumulative length along a sampled midline as measured on its TIGHTEST offset curve among
 * normal offsets [n0, n1] (+ = right of travel, i.e. below for left-to-right text).
 *
 * Offsetting a polyline by n changes its length at each vertex by -theta * n, theta being the
 * signed turn (+ = toward +n). Taking the smaller of the two ends of [n0, n1] measures the cell's
 * inner edge. Why that prevents overlap, on a circle of midline radius r with cells of height 2h
 * bending toward their inner side: a cell's rectangle reaches at most atan(a / 2 / (r - h)) from
 * its centre's angle (at its inner corner), and atan(x) < x; advancing by arc length on radius
 * r - h separates neighbours by (a1 + a2) / 2 / (r - h) >= the sum of those two angles, so a ray
 * from the centre separates them (layout.test.ts checks it on a tight spline and on arcs). */
export function innerEdgeLengths(xy: readonly number[], cum: readonly number[], n0: number, n1: number): Float64Array {
  const n = xy.length >> 1;
  const eff = new Float64Array(Math.max(1, n));
  let pdx = 0;
  let pdy = 0;
  let havePrev = false;
  for (let i = 1; i < n; i++) {
    const ds = cum[i] - cum[i - 1];
    let d = ds;
    if (ds > 1e-9) {
      const dx = (xy[2 * i] - xy[2 * i - 2]) / ds;
      const dy = (xy[2 * i + 1] - xy[2 * i - 1]) / ds;
      if (havePrev) {
        const theta = Math.atan2(pdx * dy - pdy * dx, pdx * dx + pdy * dy);
        d += Math.min(-theta * n0, -theta * n1);
      }
      pdx = dx;
      pdy = dy;
      havePrev = true;
    }
    eff[i] = eff[i - 1] + Math.max(d, ds * MIN_INNER_RATIO);
  }
  return eff;
}

/** Midline arc length at inner-edge length `e` (inverse of innerEdgeLengths; past either end the
 * curve extends straight, as in `pointAt`). */
export function effToArc(eff: ArrayLike<number>, cum: readonly number[], e: number): number {
  const n = eff.length;
  if (n < 2 || e <= 0) return e;
  if (e >= eff[n - 1]) return (cum[n - 1] ?? 0) + (e - eff[n - 1]);
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (eff[mid] <= e) lo = mid;
    else hi = mid;
  }
  const span = eff[hi] - eff[lo];
  const t = span > 1e-12 ? (e - eff[lo]) / span : 0;
  return cum[lo] + t * (cum[hi] - cum[lo]);
}

function boundsOfFlat(xy: readonly number[], fx: number, fy: number): AABB {
  if (!xy.length) return { minX: fx, minY: fy, maxX: fx, maxY: fy };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < xy.length; i += 2) {
    const x = xy[i];
    const y = xy[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/** Position and unit tangent at arc length `s` along a sampled polyline (clamped; past either end
 * it extends along the end tangent, so long text on a short curve still lays out). */
export function pointAt(xy: readonly number[], cum: readonly number[], s: number): { x: number; y: number; tx: number; ty: number } {
  const n = xy.length >> 1;
  if (n < 2) return { x: xy[0] ?? 0, y: xy[1] ?? 0, tx: 1, ty: 0 };
  let i: number;
  if (s <= 0) i = 0;
  else if (s >= cum[n - 1]) i = n - 2;
  else {
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= s) lo = mid;
      else hi = mid;
    }
    i = lo;
  }
  const x0 = xy[2 * i];
  const y0 = xy[2 * i + 1];
  const dx = xy[2 * i + 2] - x0;
  const dy = xy[2 * i + 3] - y0;
  const len = Math.hypot(dx, dy) || 1;
  const t = s - cum[i];
  return { x: x0 + (dx / len) * t, y: y0 + (dy / len) * t, tx: dx / len, ty: dy / len };
}

/** 0 when (x, y) is on a glyph cell (grown by `tol`), else null. Cells are convex quads. */
export function labelHitDistance(layout: LabelLayout, x: number, y: number, tol: number): number | null {
  const b = layout.textBounds;
  if (x < b.minX - tol || x > b.maxX + tol || y < b.minY - tol || y > b.maxY + tol) return null;
  const c = layout.cells;
  let best: number | null = null;
  for (let i = 0; i < c.length; i += 8) {
    const d = quadDistance(c, i, x, y);
    if (d <= tol && (best === null || d < best)) {
      best = d;
      if (d === 0) return 0;
    }
  }
  return best;
}

/** Distance from (x, y) to a convex quad (0 inside). */
function quadDistance(c: Float32Array, o: number, x: number, y: number): number {
  let inside = true;
  let sign = 0;
  let best = Infinity;
  for (let k = 0; k < 4; k++) {
    const ax = c[o + 2 * k];
    const ay = c[o + 2 * k + 1];
    const bx = c[o + ((2 * k + 2) % 8)];
    const by = c[o + ((2 * k + 3) % 8)];
    const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (cross !== 0) {
      const sg = cross > 0 ? 1 : -1;
      if (sign === 0) sign = sg;
      else if (sg !== sign) inside = false;
    }
    const ex = bx - ax;
    const ey = by - ay;
    const len2 = ex * ex + ey * ey || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / len2));
    best = Math.min(best, Math.hypot(x - (ax + ex * t), y - (ay + ey * t)));
  }
  return inside ? 0 : best;
}
