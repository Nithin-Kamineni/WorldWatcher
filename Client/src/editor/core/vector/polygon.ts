/** Polygon maths for territories and shapes (Phase 5): area (px² and map units²), point in
 * polygon, Chaikin smoothing, rect / ellipse outlines. Flat image-px arrays.
 *
 * NO offset helper: clipper2-js 1.2.4's `Clipper.InflatePaths` returns a wrong outline even for
 * a plain square (checked 2026-11-29, every join type) - grow / shrink in the shader instead.
 *
 * Deterministic except `ellipseOutline`, which is display geometry (never hashed). Pure; `polygon.test.ts`. Selections/lasso keep their own module (raster/polygon.ts). */

/** Signed shoelace area, px². Positive = clockwise on screen (y down). */
export function signedPolygonArea(points: readonly number[]): number {
  const n = points.length >> 1;
  let a = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) a += (points[2 * j] + points[2 * i]) * (points[2 * i + 1] - points[2 * j + 1]);
  return a / 2;
}

export function polygonArea(points: readonly number[]): number {
  return Math.abs(signedPolygonArea(points));
}

/** Midpoint of every edge of the CLOSED polygon, flat, in edge order: midpoint k lies between
 * control points k and k + 1 (the last wraps). Plan/11 UI4 (W12): the territory tool draws these
 * as "+" handles - dragging one inserts a point after k. */
export function polygonMidpoints(points: readonly number[]): number[] {
  const n = points.length >> 1;
  if (n < 2) return [];
  const out = new Array<number>(2 * n);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    out[2 * i] = (points[2 * i] + points[2 * j]) / 2;
    out[2 * i + 1] = (points[2 * i + 1] + points[2 * j + 1]) / 2;
  }
  return out;
}

/** px² -> map units² (doc.canvas.units.perPixel is units per px, so area scales by its square). */
export function areaInUnits(areaPx: number, perPixel: number): number {
  return areaPx * perPixel * perPixel;
}

/** "12,400 mi² · 49.6M px²"-style readout (WD shows both). */
export function formatArea(areaPx: number, perPixel: number, unit: string): string {
  const u = areaInUnits(areaPx, perPixel);
  return `${formatBig(u)} ${unit}² · ${formatBig(areaPx)} px²`;
}

function formatBig(v: number): string {
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e4) return Math.round(v).toLocaleString('en-US');
  if (v >= 100) return Math.round(v).toString();
  return v.toFixed(v >= 10 ? 1 : 2);
}

/** Even-odd point in polygon. */
export function pointInPolygon(points: readonly number[], x: number, y: number): boolean {
  const n = points.length >> 1;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = points[2 * i], yi = points[2 * i + 1];
    const xj = points[2 * j], yj = points[2 * j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Territory smoothing 0..1 -> Chaikin rounds (0..4). */
export function smoothRounds(smoothing: number | undefined): number {
  return Math.max(0, Math.min(4, Math.round((smoothing ?? 0) * 4)));
}

/** Chaikin corner cutting, `rounds` times. Stays inside the control polygon's hull (no
 * overshoot past a coast-snapped point), doubles the point count per round. */
export function chaikin(points: readonly number[], rounds: number, closed = true): number[] {
  let cur = points.slice();
  for (let r = 0; r < rounds; r++) {
    const n = cur.length >> 1;
    if (n < 3) break;
    const out: number[] = [];
    if (!closed) out.push(cur[0], cur[1]);
    const segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % n;
      const ax = cur[2 * i], ay = cur[2 * i + 1], bx = cur[2 * j], by = cur[2 * j + 1];
      out.push(0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by, 0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by);
    }
    if (!closed) out.push(cur[2 * n - 2], cur[2 * n - 1]);
    cur = out;
  }
  return cur;
}

/** A rotated rectangle's 4 corners (clockwise from top-left). */
export function rectOutline(cx: number, cy: number, rx: number, ry: number, rot = 0): number[] {
  const c = Math.cos(rot), s = Math.sin(rot);
  const out: number[] = [];
  for (const [ux, uy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const x = ux * rx, y = uy * ry;
    out.push(cx + x * c - y * s, cy + x * s + y * c);
  }
  return out;
}

/** A rotated ellipse as a polygon with enough segments for `maxErr` px of chord error. */
export function ellipseOutline(cx: number, cy: number, rx: number, ry: number, rot = 0, maxErr = 0.5): number[] {
  const r = Math.max(rx, ry);
  const segs = Math.max(16, Math.min(512, Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - maxErr / Math.max(r, 1e-3))))));
  const c = Math.cos(rot), s = Math.sin(rot);
  const out: number[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const x = Math.cos(a) * rx, y = Math.sin(a) * ry;
    out.push(cx + x * c - y * s, cy + x * s + y * c);
  }
  return out;
}

/** Translate a flat point list. */
export function translatePoints(points: readonly number[], dx: number, dy: number): number[] {
  const out = new Array<number>(points.length);
  for (let i = 0; i < points.length; i += 2) {
    out[i] = points[i] + dx;
    out[i + 1] = points[i + 1] + dy;
  }
  return out;
}
