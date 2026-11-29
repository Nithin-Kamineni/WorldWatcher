/** Lasso geometry (Plan/03 §4 "Lasso"): selection polygons in WORLD px, their boolean ops and
 * an anti-aliased rasteriser onto the 1:2 mask grid. Pure: no DOM, no Pixi - it runs on the
 * main thread for small selections and in `raster.worker` for big ones, with identical output.
 *
 * A selection is a list of closed paths under the NON-ZERO fill rule, exactly as clipper2
 * returns them (outer rings one way round, holes the other). Freehand input is normalised by a
 * clipper union first, which resolves self-intersections: a figure-8 lasso selects both lobes.
 * Clipper works in integers, so points are fixed-point at 1/16 world px. */
import { Clipper, FillRule, type Path64, type Paths64 } from 'clipper2-js';

export interface Pt {
  x: number;
  y: number;
}
export type Poly = Pt[];
/** Closed paths, non-zero fill rule, world px. */
export type Paths = Poly[];

export type SelectMode = 'replace' | 'add' | 'subtract';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const Q = 16;
/** Paths smaller than this (world px²) are noise: a click, a jitter, a sliver left by a subtract. */
const MIN_AREA = 4;

const toClip = (paths: Paths): Paths64 => paths.map((p) => p.map((pt) => ({ x: Math.round(pt.x * Q), y: Math.round(pt.y * Q) })) as Path64) as Paths64;
// `+ 0` turns -0 into 0 (a selection must serialise the same whichever way it was built).
const fromClip = (paths: Paths64): Paths => paths.map((p) => p.map((pt) => ({ x: pt.x / Q + 0, y: pt.y / Q + 0 })));

/** Signed area (world px², shoelace; positive = counter-clockwise in y-down screen terms is negative). */
export function signedArea(p: Poly): number {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j].x + p[i].x) * (p[j].y - p[i].y);
  return a / 2;
}

/** Selected area in world px² (holes subtract, since they wind the other way). */
export function pathsArea(paths: Paths): number {
  return Math.abs(paths.reduce((s, p) => s + signedArea(p), 0));
}

function clean(paths: Paths): Paths {
  return paths.filter((p) => p.length >= 3 && Math.abs(signedArea(p)) >= MIN_AREA);
}

/** Freehand or clicked points -> a valid selection. Non-finite points and repeats are dropped,
 * self-intersections resolved (non-zero), and degenerate input (fewer than 3 distinct points,
 * zero area) gives []. */
export function normalizeLasso(points: ReadonlyArray<Pt>): Paths {
  const pts: Pt[] = [];
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const last = pts[pts.length - 1];
    if (last && Math.abs(last.x - p.x) < 1 / Q && Math.abs(last.y - p.y) < 1 / Q) continue;
    pts.push({ x: p.x, y: p.y });
  }
  if (pts.length < 3) return [];
  const unioned = Clipper.Union(toClip([pts]), undefined, FillRule.NonZero);
  return clean(fromClip(Clipper.simplifyPaths(unioned, Q * 0.25, true)));
}

/** Combine a new lasso into the current selection (Shift adds, Alt subtracts). */
export function combineSelection(current: Paths, lasso: Paths, mode: SelectMode): Paths {
  if (mode === 'replace') return lasso;
  if (mode === 'add') {
    if (!current.length) return lasso;
    if (!lasso.length) return current;
    return clean(fromClip(Clipper.Union(toClip(current), toClip(lasso), FillRule.NonZero)));
  }
  if (!current.length || !lasso.length) return current;
  return clean(fromClip(Clipper.Difference(toClip(current), toClip(lasso), FillRule.NonZero)));
}

export function pathsBounds(paths: Paths): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of paths)
    for (const pt of p) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  return minX <= maxX ? { minX, minY, maxX, maxY } : null;
}

/** The mask-px rect a selection touches (one px of margin for the anti-aliased edge), or null. */
export function maskRectOf(paths: Paths, scale: number): Rect | null {
  const b = pathsBounds(paths);
  if (!b) return null;
  const x = Math.floor(b.minX * scale) - 1;
  const y = Math.floor(b.minY * scale) - 1;
  return { x, y, w: Math.ceil(b.maxX * scale) + 1 - x, h: Math.ceil(b.maxY * scale) + 1 - y };
}

export function translatePaths(paths: Paths, dx: number, dy: number): Paths {
  return paths.map((p) => p.map((pt) => ({ x: pt.x + dx, y: pt.y + dy })));
}

/** Mirror about the vertical line x = cx ('h', flips left-right) or horizontal line y = cy ('v').
 * A mirror reverses winding, so each path is reversed to keep outer rings and holes apart. */
export function mirrorPaths(paths: Paths, axis: 'h' | 'v', c: number): Paths {
  return paths.map((p) =>
    p
      .map((pt) => (axis === 'h' ? { x: 2 * c - pt.x, y: pt.y } : { x: pt.x, y: 2 * c - pt.y }))
      .reverse(),
  );
}

// ------------------------------------------------------------------------------ rasterise

/** Sub-scanlines per mask row. Horizontal coverage is exact (area of each span end), so 5
 * vertical samples give 6+ grey levels on a near-horizontal edge and exact ones on vertical
 * edges - no stair-stepping at 1:2. */
const SUB = 5;

interface Edge {
  y0: number;
  y1: number;
  x0: number;
  dxdy: number;
  dir: number;
}

/** Coverage (0..255) of `paths` (world px) over the mask-px rectangle `rect`, row-major
 * rect.w * rect.h. Non-zero winding; anti-aliased. */
export function rasterizePaths(paths: Paths, scale: number, rect: Rect): Uint8Array {
  const { w, h } = rect;
  const out = new Uint8Array(w * h);
  if (w <= 0 || h <= 0) return out;
  const edges: Edge[] = [];
  for (const p of paths) {
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const ax = p[j].x * scale - rect.x;
      const ay = p[j].y * scale - rect.y;
      const bx = p[i].x * scale - rect.x;
      const by = p[i].y * scale - rect.y;
      if (ay === by) continue;
      const dir = by > ay ? 1 : -1;
      const [y0, y1, x0, x1] = ay < by ? [ay, by, ax, bx] : [by, ay, bx, ax];
      if (y1 <= 0 || y0 >= h) continue;
      edges.push({ y0, y1, x0, dxdy: (x1 - x0) / (y1 - y0), dir });
    }
  }
  if (!edges.length) return out;
  edges.sort((a, b) => a.y0 - b.y0);

  const cover = new Float32Array(w + 2); // difference array: full-pixel coverage
  const area = new Float32Array(w + 1); // partial coverage at span ends
  const xs: number[] = [];
  const dirs: number[] = [];
  const order: number[] = [];
  let active: Edge[] = [];
  let next = 0;
  const inv = 255 / SUB;

  for (let row = 0; row < h; row++) {
    let any = false;
    for (let s = 0; s < SUB; s++) {
      const sy = row + (s + 0.5) / SUB;
      while (next < edges.length && edges[next].y0 <= sy) active.push(edges[next++]);
      if (active.length) active = active.filter((e) => e.y1 > sy);
      if (!active.length) continue;
      xs.length = 0;
      dirs.length = 0;
      for (const e of active) {
        if (e.y0 > sy) continue;
        xs.push(e.x0 + (sy - e.y0) * e.dxdy);
        dirs.push(e.dir);
      }
      order.length = xs.length;
      for (let i = 0; i < xs.length; i++) order[i] = i;
      order.sort((a, b) => xs[a] - xs[b]);
      let wind = 0;
      for (let k = 0; k < order.length; k++) {
        const i = order[k];
        const before = wind;
        wind += dirs[i];
        if (before === 0 && wind !== 0) {
          // span starts here; find where winding returns to 0
          let m = k + 1;
          let wv = wind;
          for (; m < order.length; m++) {
            wv += dirs[order[m]];
            if (wv === 0) break;
          }
          if (m >= order.length) break;
          addSpan(xs[i], xs[order[m]], w, cover, area);
          any = true;
          wind = 0;
          k = m;
        }
      }
    }
    if (!any) continue;
    let run = 0;
    const o = row * w;
    for (let x = 0; x < w; x++) {
      run += cover[x];
      const v = (run + area[x]) * inv;
      out[o + x] = v >= 255 ? 255 : v <= 0 ? 0 : Math.round(v);
      cover[x] = 0;
      area[x] = 0;
    }
    cover[w] = 0;
    cover[w + 1] = 0;
    area[w] = 0;
  }
  return out;
}

function addSpan(xa: number, xb: number, w: number, cover: Float32Array, area: Float32Array): void {
  if (xb <= 0 || xa >= w || xb <= xa) return;
  if (xa < 0) xa = 0;
  if (xb > w) xb = w;
  const ia = Math.floor(xa);
  const ib = Math.floor(xb);
  if (ia === ib) {
    area[ia] += xb - xa;
    return;
  }
  area[ia] += ia + 1 - xa;
  cover[ia + 1] += 1;
  cover[ib] -= 1;
  if (ib < w) area[ib] += xb - ib;
}
