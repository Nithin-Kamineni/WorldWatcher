/** Plan 12 S8 (RR29, RR30, floating islands): the Magic stage. Pure, seeded, integer-hash - the same
 * input and settings always give the same ley web (golden-tested in magic.test.ts).
 *
 *   faults   - a 0..1 "ley potential" per cell: closeness to a plate boundary / old suture / ridge,
 *              weighted by how violent the boundary is (a rift or a collision more than a trench)
 *   nexuses  - greedy picks of the strongest potential with a minimum spacing (land preferred),
 *              topped up from anywhere when the map has too few faults
 *   ley      - each nexus joined to its nearest few; each line is a least-cost path whose step cost
 *              is LOWER on a fault, so a line bends to run along faults and ridges (RR29) but never
 *              wanders far (cost 1 + 1.2 x (1 - potential)). Where two lines cross away from a
 *              nexus, the crossing becomes one. Kinds by rule: a sea nexus is a maelstrom, the
 *              strongest land crossing on a deep fault holds the deepest mithril (a recorded mithril
 *              deposit nearby always wins), three or more lines raise a tower or a temple, two a
 *              standing-stone circle.
 *   islands  - floating islands above the strongest crossings (anchored), along ley lines
 *              (drifting) or, with no ley web, over high ground on lodestone
 *   zones    - wild magic where lines tangle, at rift volcanoes and on rifts; dead magic on old
 *              battlefields, in "ley deserts" far from every line and under islands torn from the
 *              ground; planar thin places by plane (astral at the great crossings, fire at active
 *              volcanoes, air on the highest peaks, the Feywild in old forest, water over trenches,
 *              earth in rifts, the Shadowfell on battlefields) - placed by rules, never at random.
 *
 * Image px throughout; on a globe a line may run past the canvas edge (the writer splits it). */
import { cosT, sinT } from '../../props/math';
import { rnd } from '../tectonics';
import { nexusTarget, normalizeMagicSettings } from './settings';
import { FAULT_KINDS, type FaultKind, type FloatingIsland, type LeyLine, type MagicInput, type MagicResult, type MagicSettings, type MagicStageId, type MagicZone, type Nexus, type NexusKind, type Plane, type ZoneReason } from './types';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** How strongly each fault kind carries ley power. */
const FAULT_WEIGHT: Record<FaultKind, number> = {
  none: 0,
  collision: 1,
  'arc-cont': 0.8,
  trench: 0.55,
  'arc-ocean': 0.6,
  rift: 1,
  ridge: 0.7,
  transform: 0.9,
  suture: 0.65,
  ridgeline: 0.75,
};

export const FAULT_WORDS: Record<FaultKind, string> = {
  none: 'open ground',
  collision: 'collision range',
  'arc-cont': 'volcanic coast range',
  trench: 'trench margin',
  'arc-ocean': 'island arc',
  rift: 'rift',
  ridge: 'mid-ocean ridge',
  transform: 'transform fault',
  suture: 'old suture where two cratons met',
  ridgeline: 'ridge line',
};

// ------------------------------------------------------------------------------ names

const ADJ = ['Amber', 'Ashen', 'Azure', 'Bright', 'Crooked', 'Ember', 'Gloam', 'Hollow', 'Iron', 'Ivory', 'Moon', 'Silver', 'Star', 'Storm', 'Thorn', 'Twin', 'Umber', 'Whisper', 'Winter', 'Wyrd', 'Sable', 'Rune', 'Pale', 'Sunken'];
const NOUNS: Record<string, readonly string[]> = {
  tower: ['Spire', 'Tower', 'Needle', 'Beacon'],
  temple: ['Fane', 'Sanctum', 'Shrine', 'Temple'],
  mithril: ['Deep', 'Vein', 'Delve', 'Lode'],
  circle: ['Stones', 'Ring', 'Henge', 'Circle'],
  maelstrom: ['Maelstrom', 'Whirl', 'Gyre', 'Eye'],
  line: ['Way', 'Line', 'Vein', 'Road', 'Thread'],
  wild: ['Wildfield', 'Tangle', 'Shimmer', 'Boil'],
  dead: ['Hush', 'Barrens', 'Quiet', 'Null'],
  feywild: ['Glade', 'Veil', 'Bower'],
  shadowfell: ['Gloaming', 'Pall', 'Dusk Gate'],
  fire: ['Forge', 'Cinder Gate', 'Pyre'],
  water: ['Deeps', 'Drowned Gate', 'Tidewell'],
  air: ['Gale Gate', 'Skyrift', 'Windwell'],
  earth: ['Hollow', 'Stone Gate', 'Deepdoor'],
  astral: ['Starwell', 'Silver Gate', 'Skyglass'],
  island: ['Isle', 'Crag', 'Holm', 'Rock', 'Garden', 'Moor'],
};

class Namer {
  private used = new Set<string>();
  private readonly seed: number;
  constructor(seed: number) {
    this.seed = seed;
  }
  name(kind: string, n: number): string {
    const nouns = NOUNS[kind];
    for (let k = 0; k < 64; k++) {
      const a = ADJ[(rnd(n, 300 + k, this.seed ^ 0x51a7) * ADJ.length) | 0];
      const b = nouns[(rnd(n, 400 + k, this.seed ^ 0x2b11) * nouns.length) | 0];
      const s = `The ${a} ${b}`;
      if (!this.used.has(s)) {
        this.used.add(s);
        return s;
      }
    }
    const s = `The ${nouns[0]} ${n + 1}`;
    this.used.add(s);
    return s;
  }
}

// ------------------------------------------------------------------------------ heap

class Heap {
  private idx: Int32Array;
  private key: Float64Array;
  size = 0;
  constructor(cap: number) {
    this.idx = new Int32Array(cap);
    this.key = new Float64Array(cap);
  }
  push(i: number, k: number): void {
    if (this.size >= this.idx.length) {
      const ni = new Int32Array(this.idx.length * 2);
      ni.set(this.idx);
      const nk = new Float64Array(this.key.length * 2);
      nk.set(this.key);
      this.idx = ni;
      this.key = nk;
    }
    let c = this.size++;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (this.key[p] < k || (this.key[p] === k && this.idx[p] <= i)) break;
      this.idx[c] = this.idx[p];
      this.key[c] = this.key[p];
      c = p;
    }
    this.idx[c] = i;
    this.key[c] = k;
  }
  /** Pops the smallest; its key is left in `lastKey`. */
  lastKey = 0;
  pop(): number {
    const top = this.idx[0];
    this.lastKey = this.key[0];
    const li = this.idx[--this.size];
    const lk = this.key[this.size];
    let c = 0;
    for (;;) {
      let m = c * 2 + 1;
      if (m >= this.size) break;
      const r = m + 1;
      if (r < this.size && (this.key[r] < this.key[m] || (this.key[r] === this.key[m] && this.idx[r] < this.idx[m]))) m = r;
      if (lk < this.key[m] || (lk === this.key[m] && li <= this.idx[m])) break;
      this.idx[c] = this.idx[m];
      this.key[c] = this.key[m];
      c = m;
    }
    this.idx[c] = li;
    this.key[c] = lk;
    return top;
  }
}

// ------------------------------------------------------------------------------ geometry helpers

interface Ctx {
  inp: MagicInput;
  w: number;
  h: number;
  sx: number;
  sy: number;
  wrap: boolean;
  seed: number;
  P: Float32Array;
}

function dxCells(c: Ctx, a: number, b: number): number {
  let d = b - a;
  if (c.wrap) {
    if (d > c.w / 2) d -= c.w;
    else if (d < -c.w / 2) d += c.w;
  }
  return d;
}

function cellDist(c: Ctx, ax: number, ay: number, bx: number, by: number): number {
  const dx = dxCells(c, ax, bx);
  const dy = by - ay;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Image px -> cell index (clamped / wrapped). */
function cellOf(c: Ctx, x: number, y: number): number {
  let gx = Math.floor(x / c.sx);
  if (c.wrap) gx = ((gx % c.w) + c.w) % c.w;
  else gx = Math.max(0, Math.min(c.w - 1, gx));
  const gy = Math.max(0, Math.min(c.h - 1, Math.floor(y / c.sy)));
  return gy * c.w + gx;
}

/** A closed, wobbly blob outline round (x, y), image px. Smoothed radial noise, polynomial trig. */
export function blobOutline(x: number, y: number, r: number, seed: number, salt: number, n = 22, rough = 0.35): number[] {
  const radii = new Float64Array(n);
  for (let k = 0; k < n; k++) radii[k] = 1 - rough / 2 + rough * rnd(k, salt, seed);
  const pts: number[] = [];
  for (let k = 0; k < n; k++) {
    const rr = (radii[(k + n - 1) % n] + 2 * radii[k] + radii[(k + 1) % n]) / 4;
    const t = k / n;
    pts.push(round1(x + cosT(t) * r * rr), round1(y + sinT(t) * r * rr));
  }
  return pts;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Douglas-Peucker on a flat point list. */
function simplify(pts: number[], eps: number): number[] {
  const n = pts.length / 2;
  if (n <= 2) return pts.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = pts[a * 2];
    const ay = pts[a * 2 + 1];
    const bx = pts[b * 2];
    const by = pts[b * 2 + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    let best = -1;
    let bd = eps;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i * 2] - ax) * dy - (pts[i * 2 + 1] - ay) * dx) / len;
      if (d > bd) {
        bd = d;
        best = i;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i * 2], pts[i * 2 + 1]);
  return out;
}

/** Chaikin corner cutting (end points kept). */
function chaikin(pts: number[], iterations: number): number[] {
  let p = pts;
  for (let it = 0; it < iterations; it++) {
    const n = p.length / 2;
    if (n < 3) return p;
    const out: number[] = [p[0], p[1]];
    for (let i = 0; i < n - 1; i++) {
      const ax = p[i * 2];
      const ay = p[i * 2 + 1];
      const bx = p[i * 2 + 2];
      const by = p[i * 2 + 3];
      if (i > 0) out.push(0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by);
      if (i < n - 2) out.push(0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by);
    }
    out.push(p[p.length - 2], p[p.length - 1]);
    p = out;
  }
  return p;
}

/** Segment intersection point of p1p2 and p3p4 (strictly inside both), or null. */
function segHit(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, x4: number, y4: number): [number, number] | null {
  const d = (x2 - x1) * (y4 - y3) - (y2 - y1) * (x4 - x3);
  if (d === 0) return null;
  const t = ((x3 - x1) * (y4 - y3) - (y3 - y1) * (x4 - x3)) / d;
  const u = ((x3 - x1) * (y2 - y1) - (y3 - y1) * (x2 - x1)) / d;
  if (t <= 0.02 || t >= 0.98 || u <= 0.02 || u >= 0.98) return null;
  return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
}

// ------------------------------------------------------------------------------ stages

function potential(inp: MagicInput): Float32Array {
  const n = inp.w * inp.h;
  const P = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const kind = FAULT_KINDS[inp.faultKind[i]] ?? 'none';
    let p = (inp.fault[i] / 255) * FAULT_WEIGHT[kind];
    if (inp.land[i] === 1 && inp.elevM[i] > 1500) p += 0.15 * Math.min(1, (inp.elevM[i] - 1500) / 2500);
    P[i] = p > 1 ? 1 : p;
  }
  return P;
}

interface RawNexus {
  gx: number;
  gy: number;
  cell: number;
  score: number;
}

function pickNexuses(c: Ctx, target: number): { picks: RawNexus[]; spacing: number } {
  const { w, h, P, inp, seed } = c;
  if (target <= 0) return { picks: [], spacing: 0 };
  const spacing = Math.max(3, Math.sqrt((w * h) / target) * 0.55);
  // keep away from the poles on a globe (the grid squeezes there)
  const y0 = c.wrap ? Math.floor(h * 0.07) : 1;
  const y1 = c.wrap ? Math.ceil(h * 0.93) : h - 1;
  const picks: RawNexus[] = [];
  const tryPass = (minP: number, landBonus: number, jitter: number) => {
    const cand: RawNexus[] = [];
    for (let gy = y0; gy < y1; gy++)
      for (let gx = 0; gx < w; gx++) {
        const i = gy * w + gx;
        if (P[i] < minP) continue;
        cand.push({ gx, gy, cell: i, score: P[i] + (inp.land[i] === 1 ? landBonus : 0) + rnd(i, 7, seed) * jitter });
      }
    cand.sort((a, b) => b.score - a.score || a.cell - b.cell);
    for (const k of cand) {
      if (picks.length >= target) return;
      let ok = true;
      for (const p of picks)
        if (cellDist(c, p.gx, p.gy, k.gx, k.gy) < spacing) {
          ok = false;
          break;
        }
      if (ok) picks.push(k);
    }
  };
  tryPass(0.3, 0.25, 0.35);
  if (picks.length < target) tryPass(0, 0.4, 1);
  return { picks, spacing };
}

function edgesOf(c: Ctx, picks: RawNexus[], spacing: number): Array<[number, number]> {
  const n = picks.length;
  const set = new Set<string>();
  const out: Array<[number, number]> = [];
  const add = (a: number, b: number) => {
    const k = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (set.has(k) || a === b) return;
    set.add(k);
    out.push(a < b ? [a, b] : [b, a]);
  };
  for (let i = 0; i < n; i++) {
    const near = picks
      .map((p, j) => ({ j, d: cellDist(c, picks[i].gx, picks[i].gy, p.gx, p.gy) }))
      .filter((x) => x.j !== i)
      .sort((a, b) => a.d - b.d || a.j - b.j);
    let taken = 0;
    for (const x of near) {
      if (taken >= 3) break;
      if (x.d > spacing * 2.6 && taken > 0) break;
      add(i, x.j);
      taken++;
    }
  }
  out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return out;
}

/** Least-cost path between two cells inside their padded box; returns unwrapped cell centres. */
function leyPath(c: Ctx, a: RawNexus, b: RawNexus): { pts: number[]; onFault: number } {
  const { w, h, P } = c;
  const bxu = a.gx + dxCells(c, a.gx, b.gx);
  const len = Math.sqrt((bxu - a.gx) ** 2 + (b.gy - a.gy) ** 2);
  const pad = Math.max(4, Math.round(len * 0.35));
  let x0 = Math.min(a.gx, bxu) - pad;
  let x1 = Math.max(a.gx, bxu) + pad;
  if (!c.wrap) {
    x0 = Math.max(0, x0);
    x1 = Math.min(w - 1, x1);
  }
  const yA = Math.max(0, Math.min(a.gy, b.gy) - pad);
  const yB = Math.min(h - 1, Math.max(a.gy, b.gy) + pad);
  const bw = x1 - x0 + 1;
  const bh = yB - yA + 1;
  const n = bw * bh;
  const dist = new Float64Array(n).fill(Infinity);
  const from = new Int32Array(n).fill(-1);
  const heap = new Heap(Math.max(64, n >> 2));
  const local = (ux: number, gy: number) => (gy - yA) * bw + (ux - x0);
  const globalCell = (lx: number, ly: number) => {
    let gx = lx + x0;
    if (c.wrap) gx = ((gx % w) + w) % w;
    return (ly + yA) * w + gx;
  };
  const s = local(a.gx, a.gy);
  const t = local(bxu, b.gy);
  dist[s] = 0;
  heap.push(s, 0);
  const DX = [1, -1, 0, 0, 1, 1, -1, -1];
  const DY = [0, 0, 1, -1, 1, -1, 1, -1];
  const DL = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];
  while (heap.size) {
    const i = heap.pop();
    if (heap.lastKey > dist[i]) continue;
    if (i === t) break;
    const lx = i % bw;
    const ly = (i - lx) / bw;
    for (let k = 0; k < 8; k++) {
      const nx = lx + DX[k];
      const ny = ly + DY[k];
      if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
      const j = ny * bw + nx;
      const cost = DL[k] * (1 + 1.2 * (1 - P[globalCell(nx, ny)]));
      const nd = dist[i] + cost;
      if (nd < dist[j]) {
        dist[j] = nd;
        from[j] = i;
        heap.push(j, nd);
      }
    }
  }
  const cells: number[] = [];
  for (let i = t; i >= 0; i = from[i]) {
    cells.push(i);
    if (i === s) break;
  }
  cells.reverse();
  let on = 0;
  const pts: number[] = [];
  for (const i of cells) {
    const lx = i % bw;
    const ly = (i - lx) / bw;
    if (P[globalCell(lx, ly)] >= 0.3) on++;
    pts.push(lx + x0 + 0.5, ly + yA + 0.5);
  }
  return { pts, onFault: cells.length ? on / cells.length : 0 };
}

const NEXUS_WHY: Record<NexusKind, string> = {
  tower: 'a tower',
  temple: 'a temple',
  mithril: 'the deepest mithril',
  circle: 'a standing-stone circle',
  maelstrom: 'a maelstrom',
};

/** Run the stage. `onStage` reports each stage's time (the progress card). */
export function buildMagic(inp: MagicInput, rawSettings: Partial<MagicSettings>, onStage?: (id: MagicStageId, ms: number) => void): MagicResult {
  const settings = normalizeMagicSettings(rawSettings);
  const seed = settings.seed >>> 0;
  const timings: MagicResult['timings'] = [];
  const stage = (id: MagicStageId, t0: number) => {
    const ms = now() - t0;
    timings.push({ id, ms });
    onStage?.(id, ms);
  };
  const { w, h } = inp;
  const c: Ctx = { inp, w, h, sx: inp.canvas.width / w, sy: inp.canvas.height / h, wrap: inp.wrapX, seed, P: new Float32Array(0) };
  const namer = new Namer(seed);
  const px = (gx: number) => round1(gx * c.sx);
  const py = (gy: number) => round1(gy * c.sy);
  const cellPx = (c.sx + c.sy) / 2;

  let t0 = now();
  c.P = potential(inp);
  stage('faults', t0);

  // ---- nexuses
  t0 = now();
  const { picks, spacing } = pickNexuses(c, nexusTarget(settings.ley));
  stage('nexuses', t0);

  // ---- ley lines
  t0 = now();
  const edges = edgesOf(c, picks, spacing);
  const degree = new Int32Array(picks.length);
  const rawLines: Array<{ a: number; b: number; pts: number[]; onFault: number }> = [];
  for (const [a, b] of edges) {
    const { pts, onFault } = leyPath(c, picks[a], picks[b]);
    const img: number[] = [];
    for (let k = 0; k < pts.length; k += 2) img.push(pts[k] * c.sx, pts[k + 1] * c.sy);
    const smooth = chaikin(simplify(img, cellPx * 0.75), 2).map(round1);
    rawLines.push({ a, b, pts: smooth, onFault });
    degree[a]++;
    degree[b]++;
  }
  // crossings away from the nexuses become nexuses of their own
  const W = inp.canvas.width;
  const crossings: Array<{ x: number; y: number; lines: Set<number> }> = [];
  const nearNexus = (x: number, y: number) => picks.some((p) => cellDist(c, p.gx, p.gy, x / c.sx, y / c.sy) < spacing * 0.45);
  const shifts = c.wrap ? [0, -W, W] : [0];
  const boxes = rawLines.map((l) => {
    let a = Infinity;
    let b = Infinity;
    let cc = -Infinity;
    let d = -Infinity;
    for (let k = 0; k < l.pts.length; k += 2) {
      a = Math.min(a, l.pts[k]);
      b = Math.min(b, l.pts[k + 1]);
      cc = Math.max(cc, l.pts[k]);
      d = Math.max(d, l.pts[k + 1]);
    }
    return [a, b, cc, d];
  });
  for (let i = 0; i < rawLines.length; i++)
    for (let j = i + 1; j < rawLines.length; j++)
      for (const sh of shifts) {
        const A = boxes[i];
        const B = boxes[j];
        if (A[0] > B[2] + sh || A[2] < B[0] + sh || A[1] > B[3] || A[3] < B[1]) continue;
        const pa = rawLines[i].pts;
        const pb = rawLines[j].pts;
        for (let u = 0; u + 3 < pa.length; u += 2)
          for (let v = 0; v + 3 < pb.length; v += 2) {
            const hit = segHit(pa[u], pa[u + 1], pa[u + 2], pa[u + 3], pb[v] + sh, pb[v + 1], pb[v + 2] + sh, pb[v + 3]);
            if (!hit) continue;
            let [x, y] = hit;
            if (c.wrap) x = ((x % W) + W) % W;
            if (nearNexus(x, y)) continue;
            const same = crossings.find((q) => Math.abs(dxCells(c, q.x / c.sx, x / c.sx)) * c.sx + Math.abs(q.y - y) < spacing * cellPx * 0.4);
            if (same) {
              same.lines.add(i).add(j);
            } else crossings.push({ x, y, lines: new Set([i, j]) });
          }
      }

  // nexus records
  const deposits = inp.deposits.filter((d) => d.ore === 'mithril');
  const nexuses: Nexus[] = [];
  const allN: Array<{ x: number; y: number; deg: number; cell: number }> = [
    ...picks.map((p, i) => ({ x: px(p.gx + 0.5), y: py(p.gy + 0.5), deg: degree[i], cell: p.cell })),
    ...crossings.map((q) => ({ x: round1(q.x), y: round1(q.y), deg: q.lines.size, cell: cellOf(c, q.x, q.y) })),
  ];
  const ranked = allN
    .map((n, i) => ({ i, rank: n.deg * 2 + c.P[n.cell] * 3 + (inp.land[n.cell] === 1 ? 1 : 0) + rnd(i, 21, seed) * 0.2 }))
    .sort((a, b) => b.rank - a.rank || a.i - b.i);
  const rankOf = new Int32Array(allN.length);
  ranked.forEach((r, k) => (rankOf[r.i] = k));
  const deepKinds = new Set<FaultKind>(['collision', 'rift', 'suture', 'transform', 'arc-cont']);
  let mithrilLeft = 1 + Math.floor(allN.length / 12);
  const order = ranked.map((r) => r.i);
  const kinds: NexusKind[] = new Array(allN.length);
  for (const i of order) {
    const n = allN[i];
    const onLand = inp.land[n.cell] === 1;
    const fault = FAULT_KINDS[inp.faultKind[n.cell]] ?? 'none';
    const hasOre = deposits.some((d) => Math.hypot(d.x - n.x, d.y - n.y) < spacing * cellPx * 0.6);
    let kind: NexusKind;
    if (!onLand) kind = 'maelstrom';
    else if (mithrilLeft > 0 && (hasOre || (n.deg >= 3 && deepKinds.has(fault) && c.P[n.cell] >= 0.45))) {
      kind = 'mithril';
      mithrilLeft--;
    } else if (n.deg >= 3) kind = rnd(i, 31, seed) < 0.5 ? 'tower' : 'temple';
    else kind = rnd(i, 33, seed) < 0.75 ? 'circle' : 'tower';
    kinds[i] = kind;
  }
  for (let i = 0; i < allN.length; i++) {
    const n = allN[i];
    const onLand = inp.land[n.cell] === 1;
    const fault = FAULT_KINDS[inp.faultKind[n.cell]] ?? 'none';
    const strong = c.P[n.cell] >= 0.6 ? 1 : 0;
    const power = Math.min(3, (n.deg >= 4 ? 3 : n.deg >= 3 ? 2 : 1) + strong);
    const kind = kinds[i];
    const isCrossing = i >= picks.length;
    const onWhat = fault === 'none' ? (onLand ? 'open ground' : 'the open sea') : `the ${FAULT_WORDS[fault]}`;
    const why = `${n.deg} ley line${n.deg === 1 ? '' : 's'} ${isCrossing ? 'cross' : 'meet'} on ${onWhat}${rankOf[i] === 0 ? ' - the strongest crossing on the map' : ''}; it holds ${NEXUS_WHY[kind]}.`;
    nexuses.push({ ref: `n${i}`, x: n.x, y: n.y, degree: n.deg, power, kind, fault, onLand, name: namer.name(kind, i), why });
  }
  // line records (a crossing raises a line's power where it passes through it)
  const leyLines: LeyLine[] = rawLines.map((l, k) => {
    const p = Math.max(1, Math.min(3, Math.round((nexuses[l.a].power + nexuses[l.b].power) / 2 + (l.onFault > 0.5 ? 0.5 : 0))));
    return { ref: `l${k}`, points: l.pts, from: nexuses[l.a].ref, to: nexuses[l.b].ref, power: p, onFault: Math.round(l.onFault * 100) / 100, name: namer.name('line', 1000 + k) };
  });
  stage('ley', t0);

  // ---- floating islands
  t0 = now();
  const islands: FloatingIsland[] = [];
  const longEdge = Math.max(inp.canvas.width, inp.canvas.height);
  const islandR = (k: number) => round1(longEdge * (c.wrap ? 0.009 : 0.013) * (1 + 0.9 * rnd(k, 51, seed)));
  const usedNexus = new Set<string>();
  const islandAt = (x: number, y: number, k: number, extra: Omit<FloatingIsland, 'ref' | 'x' | 'y' | 'radius' | 'outline' | 'altitudeM' | 'over' | 'name'>) => {
    if (c.wrap) x = ((x % W) + W) % W;
    y = Math.max(0, Math.min(inp.canvas.height, y));
    const r = islandR(k);
    const cell = cellOf(c, x, y);
    const over = inp.land[cell] === 1 ? 'land' : 'sea';
    const alt = Math.round((200 + rnd(k, 53, seed) * 2800) / 50) * 50;
    islands.push({ ref: `i${islands.length}`, x: round1(x), y: round1(y), radius: r, outline: blobOutline(x, y, r, seed, 900 + k, 24, 0.5), altitudeM: alt, over, name: namer.name('island', 2000 + k), ...extra });
  };
  const byPower = nexuses
    .map((n, i) => ({ n, i }))
    .sort((a, b) => b.n.degree - a.n.degree || b.n.power - a.n.power || rankOf[a.i] - rankOf[b.i]);
  for (const { n, i } of byPower) {
    if (islands.length >= settings.islands) break;
    if (islands.length >= Math.ceil(settings.islands * 0.6) && leyLines.length) break; // leave some to drift
    const ang = rnd(i, 55, seed);
    const off = spacing * cellPx * 0.3;
    islandAt(n.x + cosT(ang) * off, n.y + sinT(ang) * off, islands.length, { motion: 'anchored', heldBy: 'nexus', nexus: n.ref, why: `Held aloft above ${n.name}, where ${n.degree} ley line${n.degree === 1 ? '' : 's'} meet.` });
    usedNexus.add(n.ref);
  }
  for (let k = 0; islands.length < settings.islands && k < leyLines.length * 2; k++) {
    const line = leyLines[(k * 7 + (seed % 5)) % leyLines.length];
    const m = (line.points.length / 2) | 0;
    const at = (m & ~1) === m ? m : m - 1;
    const x = line.points[at] ?? line.points[0];
    const y = line.points[at + 1] ?? line.points[1];
    if (islands.some((q) => Math.hypot(q.x - x, q.y - y) < spacing * cellPx * 0.5)) continue;
    islandAt(x, y, islands.length, { motion: 'drifting', heldBy: 'ley-line', why: `Drifts back and forth along ${line.name}, a few miles a day.` });
  }
  if (islands.length < settings.islands) {
    // no ley web (or it ran out): lodestone islands over the highest ground
    const high: number[] = [];
    for (let i = 0; i < w * h; i++) if (inp.land[i] === 1) high.push(i);
    high.sort((a, b) => inp.elevM[b] - inp.elevM[a] || a - b);
    for (const i of high) {
      if (islands.length >= settings.islands) break;
      const gx = i % w;
      const gy = (i - gx) / w;
      const x = (gx + 0.5) * c.sx;
      const y = (gy + 0.5) * c.sy;
      if (islands.some((q) => Math.hypot(q.x - x, q.y - y) < Math.max(spacing * cellPx, longEdge * 0.08))) continue;
      islandAt(x, y, islands.length, { motion: 'anchored', heldBy: 'lodestone', why: `A lodestone core keeps it above the high ground it was torn from.` });
    }
  }
  stage('islands', t0);

  // ---- zones (RR30)
  t0 = now();
  const zones: MagicZone[] = [];
  const zoneSpacing = Math.max(spacing * cellPx * 0.9, longEdge * 0.03);
  const zoneR = (k: number, kind: string) => round1(longEdge * (c.wrap ? 0.02 : 0.028) * (kind === 'dead' ? 1.2 : kind === 'planar' ? 0.7 : 1) * (0.75 + 0.5 * rnd(k, 61, seed)));
  const free = (x: number, y: number) => !zones.some((z) => Math.hypot(dxCells(c, z.x / c.sx, x / c.sx) * c.sx, z.y - y) < zoneSpacing);
  const addZone = (kind: MagicZone['kind'], reason: ZoneReason, x: number, y: number, why: string, extra: { plane?: Plane; nexus?: string } = {}): boolean => {
    if (!free(x, y)) return false;
    const k = zones.length;
    const r = zoneR(k, kind);
    const nameKind = kind === 'planar' ? extra.plane! : kind;
    zones.push({ ref: `z${k}`, kind, ...(extra.plane ? { plane: extra.plane } : {}), reason, x: round1(x), y: round1(y), radius: r, outline: blobOutline(x, y, r, seed, 700 + k, 22, 0.45), name: namer.name(nameKind, 3000 + k), why, ...(extra.nexus ? { nexus: extra.nexus } : {}) });
    return true;
  };
  const LEVEL = [0, 2, 4, 7];
  const cellXY = (i: number): [number, number] => {
    const gx = i % w;
    return [(gx + 0.5) * c.sx, ((i - gx) / w + 0.5) * c.sy];
  };
  const faultCells = (kinds: FaultKind[], landOnly: boolean, minP = 0.5): number[] => {
    const out: number[] = [];
    for (let i = 0; i < w * h; i++) {
      if (landOnly && inp.land[i] !== 1) continue;
      if (c.P[i] < minP) continue;
      if (!kinds.includes(FAULT_KINDS[inp.faultKind[i]] ?? 'none')) continue;
      out.push(i);
    }
    out.sort((a, b) => c.P[b] - c.P[a] || rnd(a, 71, seed) - rnd(b, 71, seed) || a - b);
    return out;
  };
  const tangled = nexuses.filter((n) => n.degree >= 3).sort((a, b) => b.degree - a.degree || b.power - a.power || a.ref.localeCompare(b.ref));

  // dead magic: battlefields, under torn-out islands, ley deserts
  {
    const want = LEVEL[settings.dead];
    let got = 0;
    for (const b of inp.battlefields) {
      if (got >= want) break;
      if (addZone('dead', 'battlefield', b.x, b.y, `The battle at ${b.name} burned the magic out of the ground.`)) got++;
    }
    for (const isl of islands) {
      if (got >= want) break;
      if (isl.over !== 'land' || isl.heldBy === 'ley-line') continue;
      if (addZone('dead', 'island-scar', isl.x, isl.y, `${isl.name} was torn out of this ground; nothing magical has worked here since.`)) got++;
    }
    if (got < want) {
      // distance (cells) from every ley line - a multi-source BFS over the rasterised lines
      const far = new Float32Array(w * h).fill(Infinity);
      const q: number[] = [];
      for (const l of leyLines)
        for (let k = 0; k + 3 < l.points.length; k += 2) {
          const steps = Math.max(1, Math.ceil(Math.hypot(l.points[k + 2] - l.points[k], l.points[k + 3] - l.points[k + 1]) / cellPx));
          for (let s = 0; s <= steps; s++) {
            const i = cellOf(c, l.points[k] + ((l.points[k + 2] - l.points[k]) * s) / steps, l.points[k + 1] + ((l.points[k + 3] - l.points[k + 1]) * s) / steps);
            if (far[i] !== 0) {
              far[i] = 0;
              q.push(i);
            }
          }
        }
      for (let head = 0; head < q.length; head++) {
        const i = q[head];
        const gx = i % w;
        const gy = (i - gx) / w;
        for (const [ddx, ddy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          let nx = gx + ddx;
          const ny = gy + ddy;
          if (ny < 0 || ny >= h) continue;
          if (nx < 0 || nx >= w) {
            if (!c.wrap) continue;
            nx = (nx + w) % w;
          }
          const j = ny * w + nx;
          if (far[j] > far[i] + 1) {
            far[j] = far[i] + 1;
            q.push(j);
          }
        }
      }
      const cand: number[] = [];
      for (let i = 0; i < w * h; i++) if (inp.land[i] === 1 && (leyLines.length === 0 || far[i] >= spacing * 0.8)) cand.push(i);
      const score = (i: number) => (leyLines.length ? Math.min(far[i], 1e6) : 0) + rnd(i, 81, seed) * 3;
      cand.sort((a, b) => score(b) - score(a) || a - b);
      for (const i of cand) {
        if (got >= want) break;
        const [x, y] = cellXY(i);
        if (addZone('dead', 'ley-desert', x, y, leyLines.length ? 'A ley desert: no ley line comes within a long way of it, and magic gutters out.' : 'A ley desert: magic gutters out here for no reason anyone has found.')) got++;
      }
    }
  }
  // wild magic: tangled crossings, rift volcanoes, rifts
  {
    const want = LEVEL[settings.wild];
    let got = 0;
    for (const n of tangled) {
      if (got >= want) break;
      if (addZone('wild', 'crossing', n.x, n.y, `${n.degree} ley lines tangle at ${n.name}; spells cast here go astray.`, { nexus: n.ref })) got++;
    }
    for (const v of inp.volcanoes) {
      if (got >= want) break;
      if (!v.active) continue;
      if (inp.land[cellOf(c, v.x, v.y)] !== 1) continue;
      if (addZone('wild', 'volcano', v.x, v.y, 'An active volcano on a fault vents raw magic with its ash.')) got++;
    }
    for (const i of faultCells(['rift', 'transform'], true)) {
      if (got >= want) break;
      const [x, y] = cellXY(i);
      if (addZone('wild', 'rift', x, y, `The ground is tearing apart along a ${FAULT_WORDS[FAULT_KINDS[inp.faultKind[i]]]}, and magic leaks out of it.`)) got++;
    }
  }
  // planar thin places, round-robin over the rules
  {
    const want = LEVEL[settings.planar];
    let got = 0;
    const peaks: number[] = [];
    const forests: number[] = [];
    for (let i = 0; i < w * h; i++) {
      if (inp.land[i] !== 1) continue;
      if (inp.elevM[i] > 2500) peaks.push(i);
      if (inp.forest[i] >= 200) forests.push(i);
    }
    peaks.sort((a, b) => inp.elevM[b] - inp.elevM[a] || a - b);
    forests.sort((a, b) => inp.forest[b] - inp.forest[a] || rnd(a, 91, seed) - rnd(b, 91, seed) || a - b);
    const trenches = faultCells(['trench'], false, 0.4).filter((i) => inp.land[i] === 0);
    const rifts = faultCells(['rift'], true, 0.4);
    type Rule = () => boolean;
    const fromList = (list: readonly number[], plane: Plane, reason: ZoneReason, why: string): Rule => {
      let k = 0;
      return () => {
        while (k < list.length) {
          const [x, y] = cellXY(list[k++]);
          if (addZone('planar', reason, x, y, why, { plane })) return true;
        }
        return false;
      };
    };
    let tn = 0;
    let vn = 0;
    let bn = 0;
    const rules: Rule[] = [
      () => {
        while (tn < tangled.length) {
          const n = tangled[tn++];
          if (n.degree < 3) continue;
          if (addZone('planar', 'crossing', n.x, n.y, `Where ${n.degree} ley lines meet at ${n.name}, the Astral Sea shows through.`, { plane: 'astral', nexus: n.ref })) return true;
        }
        return false;
      },
      () => {
        while (vn < inp.volcanoes.length) {
          const v = inp.volcanoes[vn++];
          if (!v.active) continue;
          if (addZone('planar', 'volcano', v.x, v.y, 'The Plane of Fire is a hand-span away inside this active volcano.', { plane: 'fire' })) return true;
        }
        return false;
      },
      fromList(peaks, 'air', 'peak', 'On the highest peaks the Plane of Air leaks through in gales from nowhere.'),
      fromList(forests, 'feywild', 'forest', 'An old, deep forest where the Feywild lies close.'),
      fromList(trenches, 'water', 'trench', 'Over a deep trench the sea opens on to the Plane of Water.'),
      fromList(rifts, 'earth', 'rift', 'In the rift the Plane of Earth shows its face.'),
      () => {
        while (bn < inp.battlefields.length) {
          const b = inp.battlefields[bn++];
          if (addZone('planar', 'battlefield', b.x, b.y, `The dead of ${b.name} drew the Shadowfell close.`, { plane: 'shadowfell' })) return true;
        }
        return false;
      },
    ];
    const alive = rules.map(() => true);
    while (got < want && alive.some(Boolean)) {
      for (let r = 0; r < rules.length && got < want; r++) {
        if (!alive[r]) continue;
        if (rules[r]()) got++;
        else alive[r] = false;
      }
    }
  }
  stage('zones', t0);

  return { settings, nexuses, leyLines, zones, islands, timings };
}

/** FNV-1a fingerprint of a result's geometry and facts (timings left out): the stage's golden. */
export function magicFingerprint(r: MagicResult): string {
  const s = JSON.stringify({ n: r.nexuses, l: r.leyLines, z: r.zones, i: r.islands });
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}
