/** Plan 12 S13: a natural cave battle map (contract: types.ts `CaveSettings` -> `BattleLayout`).
 * PURE and seeded: integer hashes only (`hash3`, value noise from atlas/childDetail.ts), no
 * Math.random / Date / trig, so the same settings always give the same cave (golden in
 * cave.test.ts - changing these rules changes every generated cave).
 *
 * - Structure: a cellular automaton (4-5 rule, outside = rock) on a grid of ONE cell per square,
 *   floor odds by `openness`, fewer smoothing passes the more `twistiness`; then upsampled to the
 *   fine grid (`C` = 2 cells per square), boundary cells flipped by hash (twistiness) and smoothed
 *   twice more there. A 1-square rock frame round the map is forced.
 * - One cave: the largest 4-connected floor region is kept; every other region of at least two
 *   squares is joined to it by a 1-square tunnel (BFS from the main region through rock), smaller
 *   ones are filled. Small rock specks become floor, and every diagonal-only contact (a "pinch")
 *   is opened, so the floor traces to exactly ONE outer loop plus a loop per rock pillar.
 * - `entrance`: a 2-square tunnel from the cave cell nearest a hashed map side out through the
 *   frame; the wall along the map edge there is left out (the opening).
 * - Walls = the traced loops (cell edges -> edge midpoints -> Douglas-Peucker -> Chaikin), split
 *   where they run along the map edge. Floor = the outer loop as a polygon; pillars = rock polygons
 *   on top. Pools = the lowest value-noise spots of the floor (share by `water`) away from walls;
 *   ledges = the highest spots of a second field, nested per level, cliff-bordered. */
import { hash3, valueNoise } from '../../atlas/childDetail';
import { signedArea, smoothLoop, traceLoops } from './gridWalls';
import { emptyFloor, type BattleArea, type BattleLabel, type BattleLayout, type BattleLight, type BattleNote, type BattleProp, type CaveSettings } from './types';

/** Fine cells per 5 ft square. */
export const CAVE_CELLS_PER_SQ = 2;
const C = CAVE_CELLS_PER_SQ;

const hs = (a: number, b: number, seed: number, salt: number) => hash3(a, b, (seed ^ Math.imul(salt, 0x5bd1e995)) | 0);
const clampInt = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(Number.isFinite(v) ? v : lo)));
const unit = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
/** 0..1 from a hash. */
const u01 = (h: number) => h / 4294967296;

const CHAMBER_NAMES = ['Dripping hall', 'Echoing chamber', 'Bone pit', 'Glittering grotto', 'Hollow of whispers', 'Bat roost', 'Collapsed vault', 'Crystal hollow', 'Old den', 'Sunken hall'];
const WET_NAMES = ['Still pool', 'Drowned hall', 'Weeping grotto'];
const FUNGUS_NAMES = ['Fungal garden', 'Glowcap hollow'];
const HAZARDS = ['Loose ceiling: falling rocks (DC 13 Dex)', 'Slick rock (DC 12 Acrobatics)', 'Bad air pocket (DC 12 Con)', 'Narrow squeeze: difficult terrain', 'Crumbling floor (DC 12 Dex)', 'Stalactites: falling spikes (DC 14 Dex)'];

/** One 4-5 cellular automaton pass (outside / `frame` = rock). grid: 1 = floor. */
function caStep(g: Uint8Array, W: number, H: number, frame: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(W * H);
  for (let y = frame; y < H - frame; y++) {
    for (let x = frame; x < W - frame; x++) {
      let rock = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H || g[yy * W + xx] === 0) rock++;
        }
      }
      const self = g[y * W + x];
      out[y * W + x] = rock >= 5 ? 0 : rock <= 3 ? 1 : self;
    }
  }
  return out;
}

/** 4-connected components of cells where `g[c] === v`; returns labels (-1 elsewhere) and sizes. */
function components(g: Uint8Array, W: number, H: number, v: number): { label: Int32Array; sizes: number[] } {
  const label = new Int32Array(W * H).fill(-1);
  const sizes: number[] = [];
  const stack: number[] = [];
  for (let s = 0; s < W * H; s++) {
    if (g[s] !== v || label[s] >= 0) continue;
    const id = sizes.length;
    let size = 0;
    label[s] = id;
    stack.push(s);
    while (stack.length > 0) {
      const c = stack.pop() as number;
      size++;
      const x = c % W;
      const y = (c / W) | 0;
      if (x > 0 && g[c - 1] === v && label[c - 1] < 0) { label[c - 1] = id; stack.push(c - 1); }
      if (x < W - 1 && g[c + 1] === v && label[c + 1] < 0) { label[c + 1] = id; stack.push(c + 1); }
      if (y > 0 && g[c - W] === v && label[c - W] < 0) { label[c - W] = id; stack.push(c - W); }
      if (y < H - 1 && g[c + W] === v && label[c + W] < 0) { label[c + W] = id; stack.push(c + W); }
    }
    sizes.push(size);
  }
  return { label, sizes };
}

/** Manhattan distance (cells) of every cell to the nearest cell where `src(c)`. */
function distanceFrom(W: number, H: number, src: (c: number) => boolean): Int32Array {
  const d = new Int32Array(W * H).fill(-1);
  const q = new Int32Array(W * H);
  let qh = 0;
  let qt = 0;
  for (let c = 0; c < W * H; c++) if (src(c)) { d[c] = 0; q[qt++] = c; }
  while (qh < qt) {
    const c = q[qh++];
    const x = c % W;
    const y = (c / W) | 0;
    const nd = d[c] + 1;
    if (x > 0 && d[c - 1] < 0) { d[c - 1] = nd; q[qt++] = c - 1; }
    if (x < W - 1 && d[c + 1] < 0) { d[c + 1] = nd; q[qt++] = c + 1; }
    if (y > 0 && d[c - W] < 0) { d[c - W] = nd; q[qt++] = c - W; }
    if (y < H - 1 && d[c + W] < 0) { d[c + W] = nd; q[qt++] = c + W; }
  }
  return d;
}

/** Drop components of `mask` smaller than `min` cells (in place). */
function dropSmall(mask: Uint8Array, W: number, H: number, min: number): void {
  const { label, sizes } = components(mask, W, H, 1);
  for (let c = 0; c < W * H; c++) if (label[c] >= 0 && sizes[label[c]] < min) mask[c] = 0;
}

/** Make every floor cell part of an all-floor 2 x 2 block (passages at least one square wide, so
 * smoothing can never squeeze a passage shut). Returns whether anything changed. */
function widenPassages(g: Uint8Array, W: number, H: number, inFrame: (x: number, y: number) => boolean, seed: number): boolean {
  let changed = false;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (g[y * W + x] !== 1) continue;
      let bestX = -1;
      let bestY = -1;
      let bestScore = -1;
      let ok = false;
      for (let by = y - 1; by <= y && !ok; by++) {
        for (let bx = x - 1; bx <= x; bx++) {
          if (bx < 0 || by < 0 || bx + 1 >= W || by + 1 >= H) continue;
          const f = g[by * W + bx] + g[by * W + bx + 1] + g[(by + 1) * W + bx] + g[(by + 1) * W + bx + 1];
          if (f === 4) {
            ok = true;
            break;
          }
          if (inFrame(bx, by) || inFrame(bx + 1, by + 1)) continue;
          const score = f * 4 + (hs(bx, by, seed, 0x205) & 3);
          if (score > bestScore) {
            bestScore = score;
            bestX = bx;
            bestY = by;
          }
        }
      }
      if (ok || bestX < 0) continue;
      g[bestY * W + bestX] = 1;
      g[bestY * W + bestX + 1] = 1;
      g[(bestY + 1) * W + bestX] = 1;
      g[(bestY + 1) * W + bestX + 1] = 1;
      changed = true;
    }
  }
  return changed;
}

/** Open every diagonal-only contact (a 2x2 block with floor on one diagonal, rock on the other)
 * by turning one of its rock cells to floor - the one off the frame, else by hash. Returns whether
 * anything changed. */
function openPinches(g: Uint8Array, W: number, H: number, inFrame: (x: number, y: number) => boolean, seed: number): boolean {
  let any = false;
  for (let round = 0; round < 20; round++) {
    let changed = false;
    for (let y = 0; y < H - 1; y++) {
      for (let x = 0; x < W - 1; x++) {
        const a = g[y * W + x];
        const b = g[y * W + x + 1];
        const c = g[(y + 1) * W + x];
        const d = g[(y + 1) * W + x + 1];
        if (a !== d || b !== c || a === b) continue;
        const r1: [number, number] = a === 0 ? [x, y] : [x + 1, y];
        const r2: [number, number] = a === 0 ? [x + 1, y + 1] : [x, y + 1];
        const pickFirst = inFrame(r2[0], r2[1]) || (!inFrame(r1[0], r1[1]) && (hs(x, y, seed, 0x204) & 1) === 0);
        const [px, py] = pickFirst ? r1 : r2;
        g[py * W + px] = 1;
        changed = true;
      }
    }
    if (!changed) break;
    any = true;
  }
  return any;
}

/** Cells of `mask` (value 1) whose noise is in the lowest `share` of them. */
function lowestShare(cells: number[], noise: Float64Array, share: number): Set<number> {
  if (share <= 0 || cells.length === 0) return new Set();
  const vals = Float64Array.from(cells.map((c) => noise[c])).sort();
  const t = vals[Math.min(vals.length - 1, Math.floor(share * vals.length))];
  return new Set(cells.filter((c) => noise[c] < t));
}

export function buildCave(input: CaveSettings): BattleLayout {
  const W = clampInt(input.widthSq, 12, 120);
  const H = clampInt(input.heightSq, 12, 120);
  const seed = input.seed | 0;
  const openness = unit(input.openness);
  const twist = unit(input.twistiness);
  const water = unit(input.water);
  const levels = clampInt(input.levels, 0, 3);
  const fungus = unit(input.fungus);
  const entrance = input.entrance !== false;
  const settings: CaveSettings = { ...input, widthSq: W, heightSq: H, openness, twistiness: twist, water, levels, fungus, entrance };

  // --- Coarse automaton, one cell per square.
  let coarse = new Uint8Array(W * H);
  const pFloor = 0.4 + 0.18 * openness;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) coarse[y * W + x] = u01(hs(x, y, seed, 0x201)) < pFloor ? 1 : 0;
  const passes = 5 - Math.round(2 * twist);
  for (let i = 0; i < passes; i++) coarse = caStep(coarse, W, H, 1);

  // --- Fine grid: upsample, ragged by twistiness, smooth.
  const GW = W * C;
  const GH = H * C;
  const N = GW * GH;
  let g = new Uint8Array(N);
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) g[y * GW + x] = coarse[((y / C) | 0) * W + ((x / C) | 0)];
  const flip = 0.15 + 0.35 * twist;
  for (let y = C; y < GH - C; y++) {
    for (let x = C; x < GW - C; x++) {
      const c = y * GW + x;
      const edge = g[c] !== g[c - 1] || g[c] !== g[c + 1] || g[c] !== g[c - GW] || g[c] !== g[c + GW];
      if (edge && u01(hs(x, y, seed, 0x202)) < flip) g[c] ^= 1;
    }
  }
  g = caStep(g, GW, GH, C);
  g = caStep(g, GW, GH, C);
  const inFrame = (x: number, y: number) => x < C || y < C || x >= GW - C || y >= GH - C;

  // --- One cave: keep the largest region, tunnel the others to it.
  {
    const { label, sizes } = components(g, GW, GH, 1);
    let main = 0;
    for (let i = 1; i < sizes.length; i++) if (sizes[i] > sizes[main]) main = i;
    if (sizes.length === 0) {
      // Nothing survived: open a chamber in the middle.
      for (let y = (GH >> 2); y < GH - (GH >> 2); y++) for (let x = (GW >> 2); x < GW - (GW >> 2); x++) g[y * GW + x] = 1;
    } else if (sizes.length > 1) {
      // BFS from the main region through everything but the frame.
      const parent = new Int32Array(N).fill(-1);
      const dist = new Int32Array(N).fill(-1);
      const q = new Int32Array(N);
      let qh = 0;
      let qt = 0;
      for (let c = 0; c < N; c++) if (label[c] === main) { dist[c] = 0; q[qt++] = c; }
      while (qh < qt) {
        const c = q[qh++];
        const x = c % GW;
        const y = (c / GW) | 0;
        const step = (nc: number, nx: number, ny: number) => {
          if (inFrame(nx, ny) || dist[nc] >= 0) return;
          dist[nc] = dist[c] + 1;
          parent[nc] = c;
          q[qt++] = nc;
        };
        if (x > 0) step(c - 1, x - 1, y);
        if (x < GW - 1) step(c + 1, x + 1, y);
        if (y > 0) step(c - GW, x, y - 1);
        if (y < GH - 1) step(c + GW, x, y + 1);
      }
      const nearest = new Int32Array(sizes.length).fill(-1);
      for (let c = 0; c < N; c++) {
        const l = label[c];
        if (l < 0 || l === main) continue;
        if (nearest[l] < 0 || dist[c] < dist[nearest[l]]) nearest[l] = c;
      }
      const carve = (c: number) => {
        const x = c % GW;
        const y = (c / GW) | 0;
        for (let dy = 0; dy < C; dy++) for (let dx = 0; dx < C; dx++) if (!inFrame(x + dx, y + dy)) g[(y + dy) * GW + x + dx] = 1;
      };
      // Fill the specks first: a tunnel may run through one, and must not be cut by it after.
      for (let c = 0; c < N; c++) if (label[c] >= 0 && label[c] !== main && sizes[label[c]] < 2 * C * C) g[c] = 0;
      for (let l = 0; l < sizes.length; l++) {
        if (l === main || sizes[l] < 2 * C * C) continue;
        for (let c = nearest[l]; c >= 0 && dist[c] > 0; c = parent[c]) carve(c);
      }
    }
  }

  // --- Entrance tunnel, 2 squares wide on the square grid, out through the frame.
  let opening: { side: number; a: number; b: number } | null = null;
  if (entrance) {
    const side = hs(W, H, seed, 0x203) % 4;
    let best = -1;
    let bestKey = Infinity;
    for (let c = 0; c < N; c++) {
      if (g[c] === 0) continue;
      const x = c % GW;
      const y = (c / GW) | 0;
      const d = side === 0 ? y : side === 1 ? GW - 1 - x : side === 2 ? GH - 1 - y : x;
      const off = side === 0 || side === 2 ? Math.abs(2 * x - GW) : Math.abs(2 * y - GH);
      const key = d * 4 * (GW + GH) + off;
      if (key < bestKey) {
        bestKey = key;
        best = c;
      }
    }
    const bx = best % GW;
    const by = (best / GW) | 0;
    const along = side === 0 || side === 2 ? bx : by;
    const limit = side === 0 || side === 2 ? W : H;
    // Two squares, snapped to whole squares, inside the frame.
    const s0 = Math.max(1, Math.min(limit - 3, Math.floor(along / C) - (along % C < C / 2 ? 1 : 0)));
    const a = s0 * C;
    const b = (s0 + 2) * C;
    for (let t = a; t < b; t++) {
      if (side === 0) for (let y = 0; y <= by; y++) g[y * GW + t] = 1;
      else if (side === 2) for (let y = by; y < GH; y++) g[y * GW + t] = 1;
      else if (side === 3) for (let x = 0; x <= bx; x++) g[t * GW + x] = 1;
      else for (let x = bx; x < GW; x++) g[t * GW + x] = 1;
    }
    // The tunnel row / column reaches the cave cell, so its whole width joins it.
    if (side === 0 || side === 2) for (let t = a; t < b; t++) g[by * GW + t] = 1;
    else for (let t = a; t < b; t++) g[t * GW + bx] = 1;
    opening = { side, a: s0, b: s0 + 2 };
  }

  // --- Clean up: fill rock specks inside the cave, open every pinch (opening one can leave a
  // new speck, so round again while pinches were opened).
  for (let pass = 0; pass < 3; pass++) {
    const { label, sizes } = components(g, GW, GH, 0);
    const touches = new Uint8Array(sizes.length);
    for (let c = 0; c < N; c++) {
      const x = c % GW;
      const y = (c / GW) | 0;
      if (label[c] >= 0 && (x === 0 || y === 0 || x === GW - 1 || y === GH - 1)) touches[label[c]] = 1;
    }
    for (let c = 0; c < N; c++) if (label[c] >= 0 && !touches[label[c]] && sizes[label[c]] < 2 * C * C) g[c] = 1;
    const widened = widenPassages(g, GW, GH, inFrame, seed);
    // Pinches last: the loops traced below rely on there being none.
    const pinched = openPinches(g, GW, GH, inFrame, seed);
    if (!widened && !pinched) break;
  }
  openPinches(g, GW, GH, inFrame, seed);

  // --- Fields for pools, ledges and chambers.
  const floorCells: number[] = [];
  for (let c = 0; c < N; c++) if (g[c] === 1) floorCells.push(c);
  const wallDist = distanceFrom(GW, GH, (c) => g[c] === 0);
  const noiseA = new Float64Array(N);
  const noiseB = new Float64Array(N);
  for (const c of floorCells) {
    const x = c % GW;
    const y = (c / GW) | 0;
    noiseA[c] = valueNoise(x, y, 8 * C, seed ^ 0x3a1) + 0.4 * valueNoise(x, y, 3 * C, seed ^ 0x3a2);
    noiseB[c] = valueNoise(x, y, 10 * C, seed ^ 0x3b1) + 0.35 * valueNoise(x, y, 4 * C, seed ^ 0x3b2);
  }

  // Pools: lowest spots, at least one cell off the walls.
  const poolMask = new Uint8Array(N);
  if (water > 0) {
    const cand = floorCells.filter((c) => wallDist[c] >= 2);
    for (const c of lowestShare(cand, noiseA, water * 0.22)) poolMask[c] = 1;
    dropSmall(poolMask, GW, GH, 3 * C * C);
  }
  const poolDist = distanceFrom(GW, GH, (c) => poolMask[c] === 1);

  // Ledges: highest spots of the second field, nested per level, clear of the pools.
  const ledgeMasks: Uint8Array[] = [];
  const LEDGE_SHARE = [0.3, 0.14, 0.06];
  let ledgePool = floorCells.filter((c) => poolMask[c] === 0 && (poolDist[c] < 0 || poolDist[c] > 2));
  for (let k = 0; k < levels; k++) {
    const neg = new Float64Array(N);
    for (const c of ledgePool) neg[c] = -noiseB[c];
    const m = new Uint8Array(N);
    for (const c of lowestShare(ledgePool, neg, LEDGE_SHARE[k] / (k === 0 ? 1 : LEDGE_SHARE[k - 1]))) m[c] = 1;
    dropSmall(m, GW, GH, 3 * C * C);
    ledgeMasks.push(m);
    ledgePool = ledgePool.filter((c) => m[c] === 1);
    if (ledgePool.length === 0) break;
  }

  // --- Outlines.
  const onBorder = (x: number, y: number) => x <= 1e-9 || y <= 1e-9 || x >= W - 1e-9 || y >= H - 1e-9;
  const tol = 0.2 - 0.08 * twist;
  const rounds = twist > 0.6 ? 1 : 2;
  const loops = traceLoops(g, GW, GH);
  const areas: BattleArea[] = [];
  const walls: number[][] = [];
  const floorMat = water > 0.5 ? { material: 'dirt', colour: '#5f5244' } : { material: 'rock', colour: '#6d655a' };
  let pillarN = 0;
  let caveN = 0;
  const outerLoops: number[][] = [];
  for (const loop of loops) {
    const outer = signedArea(loop) < 0;
    const p = smoothLoop(loop, C, tol, rounds, onBorder);
    if (outer) {
      outerLoops.push(p);
      areas.push({ ref: `cave-${++caveN}`, shape: 'polygon', points: p, material: floorMat.material, colour: floorMat.colour, z: 0 });
    } else {
      areas.push({ ref: `pillar-${++pillarN}`, shape: 'polygon', points: p, material: 'rock', colour: '#3a362f', z: 8 });
    }
    walls.push(...splitAtBorder(p, W, H));
  }
  // Pools (their islands drawn as floor again on top).
  let poolN = 0;
  for (const loop of traceLoops(poolMask, GW, GH)) {
    const outer = signedArea(loop) < 0;
    const p = smoothLoop(loop, C, 0.25, 2);
    if (outer) areas.push({ ref: `pool-${++poolN}`, name: 'Pool', shape: 'polygon', points: p, material: 'water', colour: '#2f5a6e', opacity: 0.85, z: 2 });
    else areas.push({ ref: `pool-isle-${poolN}-${areas.length}`, shape: 'polygon', points: p, material: floorMat.material, colour: floorMat.colour, z: 3 });
  }
  // Ledges.
  const LEDGE_COLOURS = ['#857b6c', '#9a8f7e', '#ada291'];
  ledgeMasks.forEach((m, k) => {
    let i = 0;
    for (const loop of traceLoops(m, GW, GH)) {
      const outer = signedArea(loop) < 0;
      const p = smoothLoop(loop, C, 0.25, 2);
      if (outer) areas.push({ ref: `ledge-${k + 1}-${++i}`, name: k === 0 ? 'Ledge' : `Ledge (level ${k + 1})`, shape: 'polygon', points: p, material: 'rock', colour: LEDGE_COLOURS[k], z: 4 + k, border: { style: 'cliff', colour: '#2e2a24', widthSq: 0.3 } });
      else areas.push({ ref: `ledge-${k + 1}-hole-${++i}`, shape: 'polygon', points: p, material: k === 0 ? floorMat.material : 'rock', colour: k === 0 ? floorMat.colour : LEDGE_COLOURS[k - 1], z: 4 + k });
    }
  });

  // --- Chambers: the widest spots, spaced apart.
  const sq = (c: number): [number, number] => [((c % GW) + 0.5) / C, (((c / GW) | 0) + 0.5) / C];
  const byOpen = floorCells.slice().sort((a, b) => wallDist[b] - wallDist[a] || hs(a, b, seed, 0) - hs(b, a, seed, 0) || a - b);
  const chambers: number[] = [];
  const spacing = 8 * C;
  for (const c of byOpen) {
    if (chambers.length >= 4 || wallDist[c] < 2 * C) break;
    const x = c % GW;
    const y = (c / GW) | 0;
    if (chambers.some((o) => Math.abs((o % GW) - x) + Math.abs(((o / GW) | 0) - y) < spacing)) continue;
    chambers.push(c);
  }
  const labels: BattleLabel[] = [];
  const usedNames = new Set<string>();
  chambers.forEach((c, i) => {
    const [x, y] = sq(c);
    const nearPool = poolDist[c] >= 0 && poolDist[c] < 4 * C;
    const list = nearPool ? WET_NAMES : fungus > 0.5 && i === 0 ? FUNGUS_NAMES : CHAMBER_NAMES;
    let name = list[hs(c, i, seed, 0x210) % list.length];
    for (let k = 0; usedNames.has(name) && k < CHAMBER_NAMES.length; k++) name = CHAMBER_NAMES[(hs(c, i, seed, 0x211) + k) % CHAMBER_NAMES.length];
    usedNames.add(name);
    labels.push({ text: name, x: Math.round(x * 2) / 2, y: Math.round(y * 2) / 2, size: 'room' });
  });

  // --- Props and lights.
  const props: BattleProp[] = [];
  const lights: BattleLight[] = [];
  const floorSq = floorCells.length / (C * C);
  const ordered = floorCells.slice().sort((a, b) => hs(a % GW, (a / GW) | 0, seed, 0x220) - hs(b % GW, (b / GW) | 0, seed, 0x220) || a - b);
  const taken: number[] = [];
  const free = (c: number, gap: number) => !taken.some((o) => Math.abs((o % GW) - (c % GW)) + Math.abs(((o / GW) | 0) - ((c / GW) | 0)) < gap);
  const place = (want: number, ok: (c: number) => boolean, gap: number, put: (c: number, k: number) => void) => {
    let k = 0;
    for (const c of ordered) {
      if (k >= want) break;
      if (!ok(c) || !free(c, gap)) continue;
      taken.push(c);
      put(c, k++);
    }
  };
  const dry = (c: number) => poolMask[c] === 0 && (poolDist[c] < 0 || poolDist[c] > 1);
  const chamberClear = (c: number) => !chambers.some((o) => Math.abs((o % GW) - (c % GW)) + Math.abs(((o / GW) | 0) - ((c / GW) | 0)) < 2 * C);
  const mushrooms = Math.round(fungus * floorSq / 30);
  place(mushrooms, (c) => dry(c) && wallDist[c] >= C && wallDist[c] <= 3 * C && chamberClear(c), 3 * C, (c, k) => {
    const [x, y] = sq(c);
    props.push({ prop: 'mushrooms', seed: 1 + (hs(c, k, seed, 0x221) % 8), x, y, sizeSq: 1 });
    if (k % 2 === 0) lights.push({ x, y, kind: 'fungus' });
  });
  place(Math.round(floorSq / 90), (c) => dry(c) && wallDist[c] === C && chamberClear(c), 4 * C, (c, k) => {
    const [x, y] = sq(c);
    props.push({ prop: 'rock-cluster', seed: 1 + (hs(c, k, seed, 0x222) % 8), x, y, sizeSq: 1.5, rot: hs(c, k, seed, 0x223) % 360 });
  });
  place(water > 0 ? Math.round(water * floorSq / 120) : 0, (c) => dry(c) && poolDist[c] >= 0 && poolDist[c] <= 3 * C && wallDist[c] >= C, 4 * C, (c, k) => {
    const [x, y] = sq(c);
    props.push({ prop: 'puddle', seed: 1 + (hs(c, k, seed, 0x224) % 8), x, y, sizeSq: 1 });
  });

  // --- Notes.
  const notes: BattleNote[] = [];
  if (opening) {
    const mid = opening.a + 1;
    const p: [number, number] = opening.side === 0 ? [mid, 0.5] : opening.side === 2 ? [mid, H - 0.5] : opening.side === 3 ? [0.5, mid] : [W - 0.5, mid];
    notes.push({ kind: 'entrance', x: p[0], y: p[1], text: 'Cave mouth' });
  }
  const hazardN = 1 + (floorSq > 500 ? 1 : 0);
  place(hazardN, (c) => dry(c) && wallDist[c] >= C, 10 * C, (c, k) => {
    const [x, y] = sq(c);
    notes.push({ kind: 'hazard', x, y, text: HAZARDS[(hs(c, k, seed, 0x230) % HAZARDS.length)] });
  });
  if (poolN > 0) {
    let deep = -1;
    for (const c of floorCells) if (poolMask[c] && (deep < 0 || wallDistIn(poolMask, c, GW) > wallDistIn(poolMask, deep, GW))) deep = c;
    const [x, y] = sq(deep);
    notes.push({ kind: 'hazard', x, y, text: 'Deep pool: swim (DC 12 Athletics)' });
  }
  if (ledgeMasks.length > 0) {
    const m = ledgeMasks[0];
    const edgeCell = ordered.find((c) => m[c] === 1 && (m[c - 1] === 0 || m[c + 1] === 0 || m[c - GW] === 0 || m[c + GW] === 0));
    if (edgeCell !== undefined) {
      const [x, y] = sq(edgeCell);
      notes.push({ kind: 'feature', x, y, text: 'Ledge: 10 ft climb (DC 12 Athletics)' });
    }
  }

  const floor = emptyFloor('f1', 'Cave');
  floor.areas = areas;
  floor.walls = walls;
  floor.lights = lights;
  floor.labels = labels;
  floor.props = props;
  floor.notes = notes;
  const parts = [`${Math.round(floorSq)} squares of cave`];
  if (chambers.length) parts.push(`${chambers.length} ${chambers.length === 1 ? 'chamber' : 'chambers'}`);
  if (poolN) parts.push(`${poolN} ${poolN === 1 ? 'pool' : 'pools'}`);
  if (ledgeMasks.length) parts.push(`${ledgeMasks.length} ${ledgeMasks.length === 1 ? 'level' : 'levels'} of ledges`);
  if (pillarN) parts.push(`${pillarN} ${pillarN === 1 ? 'pillar' : 'pillars'}`);
  return { kind: 'cave', settings, mapW: W, mapH: H, ground: { material: 'rock', colour: '#3a362f' }, floors: [floor], summary: parts.join(', ') };
}

/** Cells to the nearest non-mask cell along the 4 axes (cheap "depth" for one cell). */
function wallDistIn(mask: Uint8Array, c: number, GW: number): number {
  let best = Infinity;
  for (const step of [1, -1, GW, -GW]) {
    let k = 0;
    let p = c;
    while (mask[p] === 1 && k < 64) {
      p += step;
      k++;
    }
    best = Math.min(best, k);
  }
  return best;
}

/** A closed outline -> wall polylines, leaving out the stretches that run along the map edge
 * (the entrance opening). Closed loops repeat their first point at the end. */
function splitAtBorder(p: number[], W: number, H: number): number[][] {
  const n = p.length / 2;
  const onSame = (i: number, j: number) => {
    const ax = p[2 * i];
    const ay = p[2 * i + 1];
    const bx = p[2 * j];
    const by = p[2 * j + 1];
    return (ax <= 1e-9 && bx <= 1e-9) || (ay <= 1e-9 && by <= 1e-9) || (ax >= W - 1e-9 && bx >= W - 1e-9) || (ay >= H - 1e-9 && by >= H - 1e-9);
  };
  let firstCut = -1;
  for (let i = 0; i < n; i++) if (onSame(i, (i + 1) % n)) {
    firstCut = i;
    break;
  }
  if (firstCut < 0) return [[...p, p[0], p[1]]];
  const out: number[][] = [];
  let cur: number[] = [];
  for (let k = 1; k <= n; k++) {
    const i = (firstCut + k) % n;
    const j = (i + 1) % n;
    if (cur.length === 0) cur.push(p[2 * i], p[2 * i + 1]);
    if (onSame(i, j)) {
      if (cur.length >= 4) out.push(cur);
      cur = [];
    } else cur.push(p[2 * j], p[2 * j + 1]);
  }
  if (cur.length >= 4) out.push(cur);
  return out;
}
