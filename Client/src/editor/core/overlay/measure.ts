/** Measure maths (Phase 6, Plan/03 §8, WD measure tool): distance along a polyline and the area
 * of the closed polygon, in map units (`doc.canvas.units`: perPixel units per image px), plus
 * battlemap squares / feet via the grid, and WD's "interval" ticks. Pure; `measure.test.ts`.
 * View-only: nothing here is ever written to the document. */
import type { GridSpec, UnitName } from '../document/types';
import { areaInUnits, polygonArea } from '../vector/polygon';
import { cellAt, cellDistance, gridActive } from './grid';

export interface MeasureUnits {
  name: UnitName;
  /** Map units per image px. */
  perPixel: number;
}

/** Length of a flat [x0, y0, x1, y1, ...] polyline in image px (closed adds the last -> first leg). */
export function polylineLengthPx(points: readonly number[], closed = false): number {
  let len = 0;
  const n = points.length >> 1;
  for (let i = 1; i < n; i++) len += Math.hypot(points[2 * i] - points[2 * i - 2], points[2 * i + 1] - points[2 * i - 1]);
  if (closed && n > 2) len += Math.hypot(points[0] - points[2 * n - 2], points[1] - points[2 * n - 1]);
  return len;
}

export interface MeasureResult {
  px: number;
  /** In `units.name`. */
  units: number;
  unitName: UnitName;
  /** Battlemap / any grid: the length in cells (px / pxPerSquare) and in feet (cells x feetPerSquare). */
  squares: number | null;
  feet: number | null;
  /** Cells counted the grid's way (5e diagonals = 1 / hex steps) from the first to the last point. */
  cells: number | null;
}

/** Distance along `points` in map units (and squares / feet when a grid is set). */
export function measureDistance(points: readonly number[], units: MeasureUnits, grid?: GridSpec | null, closed = false): MeasureResult {
  const px = polylineLengthPx(points, closed);
  const hasGrid = !!grid && gridActive(grid);
  let cells: number | null = null;
  if (hasGrid && points.length >= 4) {
    // Sum of per-leg cell counts (each leg counted the grid's way).
    cells = 0;
    const n = points.length >> 1;
    for (let i = 1; i < n; i++) {
      const a = cellAt(grid, points[2 * i - 2], points[2 * i - 1])!;
      const b = cellAt(grid, points[2 * i], points[2 * i + 1])!;
      cells += cellDistance(grid, a, b);
    }
  }
  const squares = hasGrid ? px / grid.pxPerSquare : null;
  return { px, units: px * units.perPixel, unitName: units.name, squares, feet: squares !== null ? squares * grid!.feetPerSquare : null, cells };
}

export interface AreaResult {
  px2: number;
  units2: number;
  unitName: UnitName;
  /** Grid cells covered (area / cell area), when a grid is set. */
  squares: number | null;
}

/** Area of the closed polygon through `points` (needs 3+ points; 0 otherwise). */
export function measureArea(points: readonly number[], units: MeasureUnits, grid?: GridSpec | null): AreaResult {
  const px2 = points.length >= 6 ? polygonArea(points) : 0;
  const hasGrid = !!grid && gridActive(grid);
  const cellArea = hasGrid ? (grid.kind === 'square' ? grid.pxPerSquare ** 2 : (Math.sqrt(3) / 2) * grid.pxPerSquare ** 2) : 0;
  return { px2, units2: areaInUnits(px2, units.perPixel), unitName: units.name, squares: hasGrid ? px2 / cellArea : null };
}

/** Points every `intervalUnits` map units along the polyline (WD "interval"): flat x, y. Capped at
 * `max` ticks; empty for interval <= 0. */
export function intervalTicks(points: readonly number[], intervalUnits: number, perPixel: number, closed = false, max = 2000): number[] {
  if (!(intervalUnits > 0) || !(perPixel > 0) || points.length < 4) return [];
  const step = intervalUnits / perPixel;
  const out: number[] = [];
  const pts = closed && points.length >= 6 ? [...points, points[0], points[1]] : points;
  let next = step;
  let walked = 0;
  for (let i = 2; i < pts.length; i += 2) {
    const x0 = pts[i - 2], y0 = pts[i - 1], x1 = pts[i], y1 = pts[i + 1];
    const len = Math.hypot(x1 - x0, y1 - y0);
    while (next <= walked + len + 1e-9 && out.length < max * 2) {
      const t = len > 0 ? (next - walked) / len : 0;
      out.push(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
      next += step;
    }
    walked += len;
    if (out.length >= max * 2) break;
  }
  return out;
}

const UNIT_LABEL: Record<UnitName, string> = { mi: 'mi', km: 'km', ft: 'ft', m: 'm' };

/** A distance for people: 3 significant figures-ish, thousands separated. */
export function formatNumber(v: number): string {
  if (!Number.isFinite(v)) return '-';
  const a = Math.abs(v);
  const digits = a >= 100 ? 0 : a >= 10 ? 1 : 2;
  return v.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

/** "12.5 mi" / "35 ft · 7 sq" - the readout's distance line. `battlemap` adds the squares (and the
 * feet from feetPerSquare when the map's unit isn't feet already); an atlas shows its unit only. */
export function formatDistance(r: MeasureResult, battlemap = false): string {
  const main = `${formatNumber(r.units)} ${UNIT_LABEL[r.unitName]}`;
  if (!battlemap || r.squares === null) return main;
  const sq = `${formatNumber(r.squares)} sq`;
  // Feet would duplicate the main figure on a feet-based map.
  return r.unitName !== 'ft' && r.feet !== null ? `${main} · ${formatNumber(r.feet)} ft · ${sq}` : `${main} · ${sq}`;
}

/** "1,234 mi²" (+ cells) - the readout's area line. */
export function formatAreaResult(a: AreaResult): string {
  const main = `${formatNumber(a.units2)} ${UNIT_LABEL[a.unitName]}²`;
  return a.squares === null ? main : `${main} · ${formatNumber(a.squares)} cells`;
}
