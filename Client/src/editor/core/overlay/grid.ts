/** Grid maths (Phase 6, Plan/03 §8): square, flat-top hex and pointy-top hex grids over the image.
 * Pure; `grid.test.ts`. The renderer (render/GridRenderer.ts) draws the same lattice in a shader -
 * keep `gridShaderParams` and the GLSL / WGSL in step with what is here.
 *
 * Geometry (image px):
 * - square: side `pxPerSquare`; cell (0, 0) spans [offset, offset + side).
 * - hex: `pxPerSquare` is the flat-to-flat width w; the circumradius R = w / sqrt(3).
 *   - pointed (pointy top): rows 1.5R apart, odd rows shifted right by w/2 ("odd-r" offset coords).
 *   - flat (flat top): columns 1.5R apart, odd columns shifted down by w/2 ("odd-q").
 *   Cell (0, 0)'s centre sits one inradius / circumradius in from the offset, so the first hex
 *   touches the canvas's top-left corner.
 *
 * Cells are named like a printed battlemap - column letters + row number ("C7") - from their
 * offset coordinates, for squares and hexes alike (`cellName`). */
import type { GridSpec } from '../document/types';

export type GridGeom = Pick<GridSpec, 'kind' | 'pxPerSquare' | 'hexOrientation' | 'offsetX' | 'offsetY'>;

export interface Cell {
  /** Offset coordinates: column and row (squares: the obvious ones; hexes: odd-r / odd-q). */
  col: number;
  row: number;
}

export interface Pt {
  x: number;
  y: number;
}

const SQRT3 = Math.sqrt(3);
/** Below this a grid is not drawn or snapped to (a typo, not a grid). */
export const MIN_GRID_PX = 4;

export function gridActive(g: GridGeom | null | undefined): g is GridGeom {
  return !!g && g.kind !== 'none' && g.pxPerSquare >= MIN_GRID_PX;
}

/** Hex circumradius (centre to corner). */
export function hexRadius(g: Pick<GridSpec, 'pxPerSquare'>): number {
  return g.pxPerSquare / SQRT3;
}

/** Centre of hex cell (0, 0) - the lattice origin. */
function hexOrigin(g: GridGeom): Pt {
  const w = g.pxPerSquare;
  const R = w / SQRT3;
  return g.hexOrientation === 'pointed' ? { x: g.offsetX + w / 2, y: g.offsetY + R } : { x: g.offsetX + R, y: g.offsetY + w / 2 };
}

// ------------------------------------------------------------------------------ hex coordinates

/** Axial (q, r) -> offset (col, row). */
function axialToOffset(g: GridGeom, q: number, r: number): Cell {
  return g.hexOrientation === 'pointed' ? { col: q + Math.floor(r / 2), row: r } : { col: q, row: r + Math.floor(q / 2) };
}

function offsetToAxial(g: GridGeom, c: Cell): { q: number; r: number } {
  return g.hexOrientation === 'pointed' ? { q: c.col - Math.floor(c.row / 2), r: c.row } : { q: c.col, r: c.row - Math.floor(c.col / 2) };
}

function axialCentre(g: GridGeom, q: number, r: number): Pt {
  const w = g.pxPerSquare;
  const R = w / SQRT3;
  const o = hexOrigin(g);
  return g.hexOrientation === 'pointed' ? { x: o.x + w * (q + r / 2), y: o.y + 1.5 * R * r } : { x: o.x + 1.5 * R * q, y: o.y + w * (r + q / 2) };
}

/** Round fractional axial coordinates to the hex containing them (cube rounding). */
function axialRound(q: number, r: number): { q: number; r: number } {
  const s = -q - r;
  let rq = Math.round(q);
  let rr = Math.round(r);
  const rs = Math.round(s);
  const dq = Math.abs(rq - q);
  const dr = Math.abs(rr - r);
  const ds = Math.abs(rs - s);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  // `+ 0` turns -0 into 0 (keeps cells comparable with toEqual).
  return { q: rq + 0, r: rr + 0 };
}

function pointToAxial(g: GridGeom, x: number, y: number): { q: number; r: number } {
  const R = hexRadius(g);
  const o = hexOrigin(g);
  const px = x - o.x;
  const py = y - o.y;
  return g.hexOrientation === 'pointed'
    ? axialRound(((SQRT3 / 3) * px - py / 3) / R, ((2 / 3) * py) / R)
    : axialRound(((2 / 3) * px) / R, (-px / 3 + (SQRT3 / 3) * py) / R);
}

// ------------------------------------------------------------------------------ cells

/** The cell containing (x, y). Null when there is no grid. */
export function cellAt(g: GridGeom, x: number, y: number): Cell | null {
  if (!gridActive(g)) return null;
  if (g.kind === 'square') {
    const s = g.pxPerSquare;
    return { col: Math.floor((x - g.offsetX) / s), row: Math.floor((y - g.offsetY) / s) };
  }
  const a = pointToAxial(g, x, y);
  return axialToOffset(g, a.q, a.r);
}

/** Centre of a cell. */
export function cellCentre(g: GridGeom, c: Cell): Pt {
  if (g.kind === 'square') {
    const s = g.pxPerSquare;
    return { x: g.offsetX + (c.col + 0.5) * s, y: g.offsetY + (c.row + 0.5) * s };
  }
  const a = offsetToAxial(g, c);
  return axialCentre(g, a.q, a.r);
}

/** The cell's corners, clockwise from the top-left (square) / first corner (hex), flat x, y. */
export function cellCorners(g: GridGeom, c: Cell): number[] {
  const ctr = cellCentre(g, c);
  if (g.kind === 'square') {
    const h = g.pxPerSquare / 2;
    return [ctr.x - h, ctr.y - h, ctr.x + h, ctr.y - h, ctr.x + h, ctr.y + h, ctr.x - h, ctr.y + h];
  }
  const R = hexRadius(g);
  const start = g.hexOrientation === 'pointed' ? -Math.PI / 2 : -Math.PI; // pointed: top corner; flat: left corner
  const out: number[] = [];
  for (let i = 0; i < 6; i++) {
    const a = start + (i * Math.PI) / 3;
    out.push(ctr.x + R * Math.cos(a), ctr.y + R * Math.sin(a));
  }
  return out;
}

/** Centre of the cell nearest (x, y) - i.e. of the cell containing it. */
export function nearestCellCentre(g: GridGeom, x: number, y: number): Pt | null {
  const c = cellAt(g, x, y);
  return c ? cellCentre(g, c) : null;
}

/** The grid vertex (cell corner) nearest (x, y). For a hex grid it is always one of the
 * containing cell's six corners (the honeycomb's vertex Voronoi cells split each hex in six). */
export function nearestVertex(g: GridGeom, x: number, y: number): Pt | null {
  if (!gridActive(g)) return null;
  if (g.kind === 'square') {
    const s = g.pxPerSquare;
    return { x: g.offsetX + Math.round((x - g.offsetX) / s) * s, y: g.offsetY + Math.round((y - g.offsetY) / s) * s };
  }
  const corners = cellCorners(g, cellAt(g, x, y)!);
  let best: Pt = { x: corners[0], y: corners[1] };
  let bd = Infinity;
  for (let i = 0; i < corners.length; i += 2) {
    const d = (corners[i] - x) ** 2 + (corners[i + 1] - y) ** 2;
    if (d < bd) {
      bd = d;
      best = { x: corners[i], y: corners[i + 1] };
    }
  }
  return best;
}

export type SnapTarget = 'centre' | 'vertex' | 'any';

/** Snap (x, y) to the grid: a cell centre, a vertex, or whichever is nearer ('any'; squares also
 * offer edge midpoints there, i.e. half-cell snapping - what the select tool always did). Within
 * `tol` image px only (default: always). Returns the input unchanged when nothing is in reach. */
export function snapToGrid(g: GridGeom | null | undefined, x: number, y: number, target: SnapTarget = 'any', tol = Infinity): Pt & { snapped: boolean } {
  if (!gridActive(g)) return { x, y, snapped: false };
  let best: Pt | null = null;
  if (g.kind === 'square' && target === 'any') {
    const h = g.pxPerSquare / 2;
    best = { x: g.offsetX + Math.round((x - g.offsetX) / h) * h, y: g.offsetY + Math.round((y - g.offsetY) / h) * h };
  } else {
    const cands: Pt[] = [];
    if (target !== 'vertex') cands.push(nearestCellCentre(g, x, y)!);
    if (target !== 'centre') cands.push(nearestVertex(g, x, y)!);
    let bd = Infinity;
    for (const p of cands) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
  }
  if (!best || Math.hypot(best.x - x, best.y - y) > tol) return { x, y, snapped: false };
  return { x: best.x, y: best.y, snapped: true };
}

/** Cells between two cells: squares count diagonals as one (D&D 5e's default rule), hexes are
 * the hex distance. */
export function cellDistance(g: GridGeom, a: Cell, b: Cell): number {
  if (g.kind === 'square') return Math.max(Math.abs(a.col - b.col), Math.abs(a.row - b.row));
  const p = offsetToAxial(g, a);
  const q = offsetToAxial(g, b);
  const dq = p.q - q.q;
  const dr = p.r - q.r;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

/** Ctrl+arrow nudge (Plan/06): the move from the cell under (x, y) to its neighbour one column
 * (dirX) / row (dirY) over, in offset coordinates. Squares: exactly one side. Pointy hexes move
 * one hex sideways, and up/down zig-zag between the two hexes above/below so repeated presses
 * stay in the same column; flat hexes the other way round. Null when there is no grid. */
export function gridNudge(g: GridGeom | null | undefined, x: number, y: number, dirX: number, dirY: number): Pt | null {
  if (!gridActive(g)) return null;
  if (g.kind === 'square') return { x: Math.sign(dirX) * g.pxPerSquare, y: Math.sign(dirY) * g.pxPerSquare };
  const c = cellAt(g, x, y)!;
  const from = cellCentre(g, c);
  const to = cellCentre(g, { col: c.col + Math.sign(dirX), row: c.row + Math.sign(dirY) });
  return { x: to.x - from.x, y: to.y - from.y };
}

// ------------------------------------------------------------------------------ names

function columnLetters(c: number): string {
  let letters = '';
  do {
    letters = String.fromCharCode(65 + (c % 26)) + letters;
    c = Math.floor(c / 26) - 1;
  } while (c >= 0);
  return letters;
}

/** "C7" for the cell at (x, y): column letters (A..Z, AA...) + row number, from offset
 * coordinates. '-' outside the grid's positive quadrant or with no grid. */
export function gridCellName(g: GridGeom | null | undefined, x: number, y: number): string {
  const c = g ? cellAt(g, x, y) : null;
  if (!c || c.col < 0 || c.row < 0) return '-';
  return `${columnLetters(c.col)}${c.row + 1}`;
}

/** Status-bar text for the cell under the cursor: "square C7" / "hex C7", or '' with no grid. */
export function cellLabel(g: GridGeom | null | undefined, x: number, y: number): string {
  if (!gridActive(g)) return '';
  return `${g.kind === 'square' ? 'square' : 'hex'} ${gridCellName(g, x, y)}`;
}

// ------------------------------------------------------------------------------ line segments

export interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Line segments (flat [x0, y0, x1, y1, ...]) drawing the grid inside `rect`: only the cells
 * that touch it are generated. Null when that would be more than `maxCells` cells (zoomed far
 * out - draw nothing, or a coarser hint). Squares are whole lines across the rect; each hex
 * contributes its edges once (three per cell plus the ones on the rect's far side). */
export function gridSegments(g: GridGeom | null | undefined, rect: Rect, maxCells = 20000): number[] | null {
  if (!gridActive(g) || rect.maxX <= rect.minX || rect.maxY <= rect.minY) return [];
  if (g.kind === 'square') {
    const s = g.pxPerSquare;
    const c0 = Math.ceil((rect.minX - g.offsetX) / s);
    const c1 = Math.floor((rect.maxX - g.offsetX) / s);
    const r0 = Math.ceil((rect.minY - g.offsetY) / s);
    const r1 = Math.floor((rect.maxY - g.offsetY) / s);
    if ((c1 - c0 + 1) * (r1 - r0 + 1) > maxCells) return null;
    const out: number[] = [];
    for (let c = c0; c <= c1; c++) {
      const x = g.offsetX + c * s;
      out.push(x, rect.minY, x, rect.maxY);
    }
    for (let r = r0; r <= r1; r++) {
      const y = g.offsetY + r * s;
      out.push(rect.minX, y, rect.maxX, y);
    }
    return out;
  }
  // Hexes: the offset-coordinate range of cells whose centres lie within one radius of the rect.
  const R = hexRadius(g);
  const a = cellAt(g, rect.minX - R, rect.minY - R)!;
  const b = cellAt(g, rect.maxX + R, rect.maxY + R)!;
  const c0 = a.col - 1;
  const c1 = b.col + 1;
  const r0 = a.row - 1;
  const r1 = b.row + 1;
  if ((c1 - c0 + 1) * (r1 - r0 + 1) > maxCells) return null;
  const out: number[] = [];
  const seen = new Set<string>();
  const key = (x0: number, y0: number, x1: number, y1: number) => {
    const k1 = `${Math.round(x0 * 8)},${Math.round(y0 * 8)}`;
    const k2 = `${Math.round(x1 * 8)},${Math.round(y1 * 8)}`;
    return k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
  };
  for (let row = r0; row <= r1; row++) {
    for (let col = c0; col <= c1; col++) {
      const ctr = cellCentre(g, { col, row });
      if (ctr.x < rect.minX - R || ctr.x > rect.maxX + R || ctr.y < rect.minY - R || ctr.y > rect.maxY + R) continue;
      const k = cellCorners(g, { col, row });
      for (let i = 0; i < 6; i++) {
        const j = (i + 1) % 6;
        const x0 = k[2 * i], y0 = k[2 * i + 1], x1 = k[2 * j], y1 = k[2 * j + 1];
        if (Math.max(x0, x1) < rect.minX || Math.min(x0, x1) > rect.maxX || Math.max(y0, y1) < rect.minY || Math.min(y0, y1) > rect.maxY) continue;
        const kk = key(x0, y0, x1, y1);
        if (seen.has(kk)) continue;
        seen.add(kk);
        out.push(x0, y0, x1, y1);
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------------------ shader params

/** What GridRenderer's shader needs: kind code (0 none, 1 square, 2 pointy hex, 3 flat hex), the
 * cell size, and the lattice origin (square: the offset; hex: cell (0, 0)'s centre). */
export function gridShaderParams(g: GridGeom): { kind: 0 | 1 | 2 | 3; size: number; originX: number; originY: number } {
  if (!gridActive(g)) return { kind: 0, size: 1, originX: 0, originY: 0 };
  if (g.kind === 'square') return { kind: 1, size: g.pxPerSquare, originX: g.offsetX, originY: g.offsetY };
  const o = hexOrigin(g);
  return { kind: g.hexOrientation === 'pointed' ? 2 : 3, size: g.pxPerSquare, originX: o.x, originY: o.y };
}

/** Distance (image px) from (x, y) to the nearest grid line - the CPU twin of the shader, for
 * tests (and anything that wants to know whether a pixel is "on the grid"). */
export function distanceToGridLine(g: GridGeom, x: number, y: number): number {
  const p = gridShaderParams(g);
  if (p.kind === 0) return Infinity;
  const px = x - p.originX;
  const py = y - p.originY;
  const s = p.size;
  if (p.kind === 1) {
    const fx = Math.abs((((px / s + 0.5) % 1) + 1) % 1 - 0.5) * s;
    const fy = Math.abs((((py / s + 0.5) % 1) + 1) % 1 - 0.5) * s;
    return Math.min(fx, fy);
  }
  // Hex: local position relative to the nearest centre, then inradius - hex metric.
  const R = s / SQRT3;
  const flat = p.kind === 3;
  const ux = flat ? py : px; // work in pointy space (swap axes for flat)
  const uy = flat ? px : py;
  const sx = s;
  const sy = 3 * R;
  const mod = (v: number, m: number) => v - m * Math.floor(v / m);
  const ax = mod(ux + sx / 2, sx) - sx / 2;
  const ay = mod(uy + sy / 2, sy) - sy / 2;
  const bx = mod(ux, sx) - sx / 2;
  const by = mod(uy, sy) - sy / 2;
  const [lx, ly] = ax * ax + ay * ay <= bx * bx + by * by ? [ax, ay] : [bx, by];
  const m = Math.max(Math.abs(lx), 0.5 * Math.abs(lx) + (SQRT3 / 2) * Math.abs(ly));
  return Math.abs(s / 2 - m);
}
