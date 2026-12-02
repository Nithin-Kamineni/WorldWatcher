/** Plan 12 S6: a label grid -> territory outlines (outer rings through cell-edge midpoints, i.e.
 * marching squares, simplified, largest first), its largest piece, that piece's pole of
 * inaccessibility (chamfer distance maximum) and principal axis (for the curved name). Pure.
 * Tracing does not wrap: on a globe a territory across the seam is simply two rings. */
import { type Grid, simplifyRing } from './grid';

export interface TracedShape {
  /** Outer rings, image px, largest first. */
  rings: number[][];
  /** Cells of the largest 4-connected piece. */
  main: number[];
  /** Pole of inaccessibility of the largest piece, image px. */
  cx: number;
  cy: number;
  /** Cells in the label. */
  cells: number;
}

export class Tracer {
  private g: Grid;
  private out1: Int32Array;
  private out2: Int32Array;
  private seen: Int32Array;
  private stamp = 0;
  private q: Int32Array;
  constructor(g: Grid) {
    this.g = g;
    const nv = (g.w + 1) * (g.h + 1);
    this.out1 = new Int32Array(nv).fill(-1);
    this.out2 = new Int32Array(nv).fill(-1);
    this.seen = new Int32Array(g.n);
    this.q = new Int32Array(g.n);
  }

  /** Bounding boxes of every label 0..count-1 (x0, y0, x1, y1 inclusive; x0 > x1 = empty). */
  static boxes(g: Grid, lab: Int32Array, count: number): Int32Array {
    const b = new Int32Array(count * 4);
    for (let k = 0; k < count; k++) {
      b[4 * k] = g.w;
      b[4 * k + 1] = g.h;
      b[4 * k + 2] = -1;
      b[4 * k + 3] = -1;
    }
    for (let y = 0; y < g.h; y++)
      for (let x = 0; x < g.w; x++) {
        const L = lab[y * g.w + x];
        if (L < 0 || L >= count) continue;
        if (x < b[4 * L]) b[4 * L] = x;
        if (y < b[4 * L + 1]) b[4 * L + 1] = y;
        if (x > b[4 * L + 2]) b[4 * L + 2] = x;
        if (y > b[4 * L + 3]) b[4 * L + 3] = y;
      }
    return b;
  }

  trace(lab: Int32Array, L: number, box: ArrayLike<number>, minCells = 2): TracedShape | null {
    const g = this.g;
    const { w } = g;
    const x0 = box[0];
    const y0 = box[1];
    const x1 = box[2];
    const y1 = box[3];
    if (x0 > x1 || y0 > y1) return null;
    const inL = (x: number, y: number): boolean => x >= 0 && x < w && y >= 0 && y < g.h && lab[y * w + x] === L;

    // largest 4-connected piece
    const st = ++this.stamp;
    let total = 0;
    let main: number[] = [];
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const s = y * w + x;
        if (lab[s] !== L || this.seen[s] === st) continue;
        let qh = 0;
        let qt = 0;
        this.q[qt++] = s;
        this.seen[s] = st;
        while (qh < qt) {
          const i = this.q[qh++];
          const ix = i % w;
          const iy = (i / w) | 0;
          for (let k = 0; k < 4; k++) {
            if (k === 0 ? ix <= 0 : k === 1 ? ix >= w - 1 : k === 2 ? iy <= 0 : iy >= g.h - 1) continue;
            const j = k === 0 ? i - 1 : k === 1 ? i + 1 : k === 2 ? i - w : i + w;
            if (lab[j] !== L || this.seen[j] === st) continue;
            this.seen[j] = st;
            this.q[qt++] = j;
          }
        }
        total += qt;
        if (qt > main.length) main = Array.from(this.q.subarray(0, qt));
      }
    if (!total) return null;

    // boundary edges, clockwise on screen (interior on the right), vertex = vy * (w + 1) + vx
    const W1 = w + 1;
    const es: number[] = []; // start vertex
    const ee: number[] = []; // end vertex
    const ed: number[] = []; // direction 0 +x, 1 +y, 2 -x, 3 -y
    const touched: number[] = [];
    const addE = (a: number, b: number, d: number): void => {
      const k = es.length;
      es.push(a);
      ee.push(b);
      ed.push(d);
      if (this.out1[a] < 0) {
        this.out1[a] = k;
        touched.push(a);
      } else this.out2[a] = k;
    };
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        if (lab[y * w + x] !== L) continue;
        const v = y * W1 + x;
        if (!inL(x, y - 1)) addE(v, v + 1, 0);
        if (!inL(x + 1, y)) addE(v + 1, v + 1 + W1, 1);
        if (!inL(x, y + 1)) addE(v + 1 + W1, v + W1, 2);
        if (!inL(x - 1, y)) addE(v + W1, v, 3);
      }
    const used = new Uint8Array(es.length);
    const rings: Array<{ pts: number[]; area: number }> = [];
    for (let e0 = 0; e0 < es.length; e0++) {
      if (used[e0]) continue;
      const loop: number[] = [];
      let e = e0;
      while (!used[e]) {
        used[e] = 1;
        loop.push(es[e]);
        const v = ee[e];
        const a = this.out1[v];
        const b = this.out2[v];
        let nx = a;
        if (b >= 0) {
          // saddle: turn right (keeps diagonal pieces apart)
          const want = (ed[e] + 1) & 3;
          nx = ed[a] === want ? a : ed[b] === want ? b : used[a] ? b : a;
          if (used[nx]) nx = nx === a ? b : a;
        }
        if (nx < 0 || used[nx]) break;
        e = nx;
      }
      if (loop.length < 4) continue;
      // midpoints of the unit edges = marching squares' contour
      const m = loop.length;
      const pts: number[] = [];
      let area = 0;
      for (let k = 0; k < m; k++) {
        const va = loop[k];
        const vb = loop[(k + 1) % m];
        pts.push(((va % W1) + (vb % W1)) / 2, (((va / W1) | 0) + ((vb / W1) | 0)) / 2);
      }
      for (let k = 0; k < m; k++) {
        const kn = (k + 1) % m;
        area += pts[2 * k] * pts[2 * kn + 1] - pts[2 * kn] * pts[2 * k + 1];
      }
      area /= 2;
      if (area <= 0) continue; // a hole
      rings.push({ pts, area });
    }
    for (const v of touched) {
      this.out1[v] = -1;
      this.out2[v] = -1;
    }
    rings.sort((a, b) => b.area - a.area || a.pts[0] - b.pts[0] || a.pts[1] - b.pts[1]);
    const outRings: number[][] = [];
    for (let k = 0; k < rings.length; k++) {
      const r = rings[k];
      if (k > 0 && r.area < minCells) continue;
      const s = simplifyRing(r.pts, 0.45);
      if (s.length < 6) continue;
      for (let j = 0; j < s.length; j += 2) {
        s[j] *= g.sx;
        s[j + 1] *= g.sy;
      }
      outRings.push(s);
    }

    // pole of inaccessibility of the main piece: chamfer distance (3-4) inside its box
    let bx0 = w;
    let by0 = g.h;
    let bx1 = -1;
    let by1 = -1;
    for (const c of main) {
      const x = c % w;
      const y = (c / w) | 0;
      if (x < bx0) bx0 = x;
      if (x > bx1) bx1 = x;
      if (y < by0) by0 = y;
      if (y > by1) by1 = y;
    }
    const bw = bx1 - bx0 + 3;
    const bh = by1 - by0 + 3;
    const dt = new Float32Array(bw * bh);
    const BIG = 1e9;
    for (const c of main) dt[((((c / w) | 0) - by0 + 1) * bw) + (c % w) - bx0 + 1] = BIG;
    for (let y = 1; y < bh - 1; y++)
      for (let x = 1; x < bw - 1; x++) {
        const i = y * bw + x;
        if (!dt[i]) continue;
        dt[i] = Math.min(dt[i], dt[i - 1] + 3, dt[i - bw] + 3, dt[i - bw - 1] + 4, dt[i - bw + 1] + 4);
      }
    let best = -1;
    let bv = -1;
    for (let y = bh - 2; y >= 1; y--)
      for (let x = bw - 2; x >= 1; x--) {
        const i = y * bw + x;
        if (!dt[i]) continue;
        dt[i] = Math.min(dt[i], dt[i + 1] + 3, dt[i + bw] + 3, dt[i + bw + 1] + 4, dt[i + bw - 1] + 4);
        if (dt[i] >= bv) {
          bv = dt[i];
          best = i;
        }
      }
    const px = (best % bw) - 1 + bx0;
    const py = ((best / bw) | 0) - 1 + by0;
    return { rings: outRings, main, cx: (px + 0.5) * g.sx, cy: (py + 0.5) * g.sy, cells: total };
  }
}

export interface Axis {
  /** Unit direction (image px), x >= 0, within 40 degrees of horizontal. */
  ax: number;
  ay: number;
  /** Extent along the axis, image px, relative to the pole. */
  tMin: number;
  tMax: number;
}

/** Principal axis of a piece's cells (image px), kept readable left to right. */
export function principalAxis(g: Grid, cells: number[], cx: number, cy: number): Axis {
  let mx = 0;
  let my = 0;
  for (const c of cells) {
    mx += ((c % g.w) + 0.5) * g.sx;
    my += (((c / g.w) | 0) + 0.5) * g.sy;
  }
  mx /= cells.length;
  my /= cells.length;
  let a = 0;
  let b = 0;
  let d = 0;
  for (const c of cells) {
    const x = ((c % g.w) + 0.5) * g.sx - mx;
    const y = (((c / g.w) | 0) + 0.5) * g.sy - my;
    a += x * x;
    b += x * y;
    d += y * y;
  }
  const half = (a - d) / 2;
  const l1 = (a + d) / 2 + Math.sqrt(half * half + b * b);
  let ax = b;
  let ay = l1 - a;
  if (Math.abs(ax) < 1e-9 && Math.abs(ay) < 1e-9) {
    ax = a >= d ? 1 : 0;
    ay = a >= d ? 0 : 1;
  }
  let len = Math.sqrt(ax * ax + ay * ay);
  ax /= len;
  ay /= len;
  if (ax < 0 || (ax === 0 && ay < 0)) {
    ax = -ax;
    ay = -ay;
  }
  const TAN40 = 0.8391;
  if (Math.abs(ay) > ax * TAN40) {
    ax = 1;
    ay = ay < 0 ? -TAN40 : TAN40;
    len = Math.sqrt(1 + TAN40 * TAN40);
    ax /= len;
    ay /= len;
  }
  let tMin = Infinity;
  let tMax = -Infinity;
  for (const c of cells) {
    const t = (((c % g.w) + 0.5) * g.sx - cx) * ax + ((((c / g.w) | 0) + 0.5) * g.sy - cy) * ay;
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
  }
  return { ax, ay, tMin: tMin - 0.5 * g.sx, tMax: tMax + 0.5 * g.sx };
}
