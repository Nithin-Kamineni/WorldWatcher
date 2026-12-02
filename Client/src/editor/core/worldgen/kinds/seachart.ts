/** Plan 12 S13: sea chart. On the sea of any map (open sea included):
 *
 *   - soundings: depth numbers (fathoms or feet) on a jittered grid, deeper away from the coast
 *     (a chamfer distance transform of the land) times a seeded noise; SHOALS are seeded shallow
 *     patches far from the coast, noted "Shoal";
 *   - currents: a few streamlines of a smooth seeded vector field, deflected along coasts (the part
 *     of the flow pointing into land is removed near the shore), each with a "1½ kn" speed;
 *   - ports: on the coast where the most land wraps round the water (sheltered bays), named;
 *   - reefs: on shoals and shallow water away from the shore (the writer stamps ink-reef props);
 *   - a compass rose spot: the open water farthest from land.
 *
 * Pure, seeded, integer hashes; golden in `seachart.test.ts`. */
import { chamferDistance, fnv, halves, noise01, rnd, round1, uniqueStems, type CrawlGrid } from './crawlCommon';

export const SEA_UNITS = ['fathoms', 'feet'] as const;
export type SeaUnit = (typeof SEA_UNITS)[number];

export interface SeachartSettings {
  seed: number;
  /** 0..1 how many soundings (0 = none). */
  soundings: number;
  /** 0..5 current streamlines. */
  currents: number;
  /** 0..8 ports. */
  ports: number;
  unit: SeaUnit;
  /** A compass rose + rhumb lines on the open sea. */
  rose: boolean;
}

export const SEACHART_DEFAULTS: SeachartSettings = { seed: 1, soundings: 0.5, currents: 3, ports: 4, unit: 'fathoms', rose: true };

export function normalizeSeachart(raw: unknown): SeachartSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = SEACHART_DEFAULTS;
  const n = (v: unknown, dv: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dv);
  return {
    seed: Math.round(n(o.seed, d.seed, 0, 2147483647)),
    soundings: n(o.soundings, d.soundings, 0, 1),
    currents: Math.round(n(o.currents, d.currents, 0, 5)),
    ports: Math.round(n(o.ports, d.ports, 0, 8)),
    unit: o.unit === 'feet' ? 'feet' : o.unit === 'fathoms' ? 'fathoms' : d.unit,
    rose: typeof o.rose === 'boolean' ? o.rose : d.rose,
  };
}

export function seachartSummary(s: SeachartSettings): string {
  const dens = s.soundings <= 0 ? 'no soundings' : s.soundings < 0.35 ? 'sparse soundings' : s.soundings < 0.7 ? 'soundings' : 'dense soundings';
  return `${dens} in ${s.unit}, ${s.currents} current${s.currents === 1 ? '' : 's'}, up to ${s.ports} port${s.ports === 1 ? '' : 's'}${s.rose ? ', a compass rose' : ''} (seed ${s.seed})`;
}

export interface Sounding {
  x: number;
  y: number;
  /** In the settings' unit. */
  depth: number;
  shoal: boolean;
  /** Distance from the coast, grid cells (tests, info). */
  coastDist: number;
}

export interface Current {
  points: number[];
  knots: number;
  text: string;
  labelAt: { x: number; y: number };
}

export interface Port {
  x: number;
  y: number;
  name: string;
  /** 0..1 share of land round the water there. */
  shelter: number;
}

export interface SeachartResult {
  soundings: Sounding[];
  shoalNotes: Array<{ x: number; y: number }>;
  currents: Current[];
  ports: Port[];
  reefs: Array<{ x: number; y: number; variant: number; rot: number }>;
  rose: { x: number; y: number } | null;
  /** Typical spacing between soundings, image px (the writer sizes text and stamps by it). */
  spacing: number;
}

const DIRS: ReadonlyArray<[number, number]> = (() => {
  const h = Math.sqrt(0.5);
  return [
    [1, 0],
    [h, h],
    [0, 1],
    [-h, h],
    [-1, 0],
    [-h, -h],
    [0, -1],
    [h, -h],
  ];
})();

export function buildSeachart(grid: CrawlGrid, settings: SeachartSettings): SeachartResult {
  const s = normalizeSeachart(settings);
  const { w, h } = grid;
  const { width, height } = grid.canvas;
  const longEdge = Math.max(width, height);
  const cx = width / w;
  const cy = height / h;
  const isSea = (i: number) => grid.land[i] === 0;
  const dist = chamferDistance(w, h, (i) => grid.land[i] !== 0);
  const far = Math.max(4, w * 0.18);
  const cellOf = (x: number, y: number) => Math.min(h - 1, Math.max(0, Math.floor(y / cy))) * w + Math.min(w - 1, Math.max(0, Math.floor(x / cx)));
  const dAt = (i: number) => Math.min(dist[i], far);
  const toUnit = (f: number) => (s.unit === 'feet' ? f * 6 : f);

  // --- soundings
  const soundings: Sounding[] = [];
  const shoalNotes: Array<{ x: number; y: number }> = [];
  const spacing = longEdge / (12 + 48 * s.soundings);
  const shoalCell = longEdge / 10;
  if (s.soundings > 0) {
    const cols = Math.ceil(width / spacing);
    const rows = Math.ceil(height / spacing);
    for (let gy = 0; gy < rows; gy++)
      for (let gx = 0; gx < cols; gx++) {
        if (soundings.length >= 2500) break;
        const x = (gx + 0.2 + 0.6 * rnd(s.seed, 21, gx, gy)) * spacing;
        const y = (gy + 0.2 + 0.6 * rnd(s.seed, 22, gx, gy)) * spacing;
        if (x >= width - 2 || y >= height - 2) continue;
        const i = cellOf(x, y);
        if (!isSea(i) || dist[i] < 1.5) continue;
        const dN = dAt(i) / far;
        let fathoms = 1 + 99 * dN * (2 - dN);
        fathoms *= 0.8 + 0.4 * noise01(x, y, longEdge / 24, s.seed ^ 0x1f83d9ab);
        const sh = noise01(x, y, shoalCell, s.seed ^ 0x5be0cd19);
        let shoal = false;
        if (dN > 0.3 && sh > 0.8) {
          fathoms = 2 + (1 - sh) * 15; // 2..5 fathoms
          shoal = true;
        }
        const depth = Math.max(1, Math.round(toUnit(fathoms)));
        soundings.push({ x: round1(x), y: round1(y), depth, shoal, coastDist: Math.round(dist[i] * 10) / 10 });
      }
    for (const so of soundings) {
      if (!so.shoal || shoalNotes.length >= 6) continue;
      if (shoalNotes.every((n) => (n.x - so.x) * (n.x - so.x) + (n.y - so.y) * (n.y - so.y) > shoalCell * shoalCell)) shoalNotes.push({ x: so.x, y: round1(so.y + spacing * 0.35) });
    }
  }

  // --- currents
  const currents: Current[] = [];
  if (s.currents > 0) {
    const d0 = DIRS[rnd(s.seed, 31, 0, 0) * 8 | 0];
    const fieldCell = longEdge / 5;
    const grad = (i: number): [number, number] => {
      const x = i % w;
      const y = (i / w) | 0;
      const gx = dAt(y * w + Math.min(w - 1, x + 1)) - dAt(y * w + Math.max(0, x - 1));
      const gy = dAt(Math.min(h - 1, y + 1) * w + x) - dAt(Math.max(0, y - 1) * w + x);
      const l = Math.sqrt(gx * gx + gy * gy);
      return l > 1e-6 ? [gx / l, gy / l] : [0, 0];
    };
    const vel = (x: number, y: number): [number, number] => {
      let u = d0[0] * 0.7 + (noise01(x, y, fieldCell, s.seed ^ 0x3c6ef372) - 0.5) * 1.8;
      let v = d0[1] * 0.7 + (noise01(x, y, fieldCell, s.seed ^ 0x510e527f) - 0.5) * 1.8;
      const i = cellOf(x, y);
      if (dist[i] < 5) {
        const [gx, gy] = grad(i);
        const dot = u * gx + v * gy;
        if (dot < 0) {
          u -= dot * gx;
          v -= dot * gy;
        }
      }
      const l = Math.sqrt(u * u + v * v);
      return l > 1e-6 ? [u / l, v / l] : [d0[0], d0[1]];
    };
    // seeds: a coarse hashed grid over open water, spaced
    const cands: Array<{ x: number; y: number; p: number }> = [];
    for (let gy = 0; gy < 5; gy++)
      for (let gx = 0; gx < 7; gx++) {
        const x = ((gx + 0.25 + 0.5 * rnd(s.seed, 32, gx, gy)) / 7) * width;
        const y = ((gy + 0.25 + 0.5 * rnd(s.seed, 33, gx, gy)) / 5) * height;
        const i = cellOf(x, y);
        if (isSea(i) && dist[i] >= 2) cands.push({ x, y, p: rnd(s.seed, 34, gx, gy) });
      }
    cands.sort((a, b) => a.p - b.p);
    const step = longEdge / 90;
    const minSep = longEdge / 4;
    const starts: Array<{ x: number; y: number }> = [];
    for (const c of cands) {
      if (starts.length >= s.currents) break;
      if (starts.every((o) => (o.x - c.x) * (o.x - c.x) + (o.y - c.y) * (o.y - c.y) >= minSep * minSep)) starts.push(c);
    }
    starts.forEach((st, k) => {
      const pts: number[] = [round1(st.x), round1(st.y)];
      let x = st.x;
      let y = st.y;
      for (let n = 0; n < 36; n++) {
        const [u, v] = vel(x, y);
        const nx = x + u * step;
        const ny = y + v * step;
        if (nx < step || ny < step || nx > width - step || ny > height - step) break;
        if (!isSea(cellOf(nx, ny))) break;
        x = nx;
        y = ny;
        pts.push(round1(x), round1(y));
      }
      if (pts.length < 10) return;
      const knots = 0.5 + 2.5 * rnd(s.seed, 35, k, 0);
      const t = halves(knots);
      const mid = (((pts.length / 2) | 0) >> 1) << 1;
      currents.push({ points: pts, knots: Math.max(1, Math.round(knots * 2)) / 2, text: `${t} kn`, labelAt: { x: pts[mid], y: round1(pts[mid + 1] - spacing * 0.3) } });
    });
  }

  // --- ports: coastal sea cells with the most land round them (integral image of "not sea")
  const ports: Port[] = [];
  const stems = uniqueStems(s.seed, 8, 9);
  if (s.ports > 0) {
    const ii = new Int32Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) ii[(y + 1) * (w + 1) + x + 1] = (grid.land[y * w + x] !== 0 ? 1 : 0) + ii[y * (w + 1) + x + 1] + ii[(y + 1) * (w + 1) + x] - ii[y * (w + 1) + x];
    const r = Math.max(3, Math.round(w / 40));
    const cands: Array<{ i: number; land: number; score: number }> = [];
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!isSea(i)) continue;
        const nb = [i - 1, i + 1, i - w, i + w].find((j) => grid.land[j] === 1);
        if (nb === undefined) continue;
        const x0 = Math.max(0, x - r);
        const y0 = Math.max(0, y - r);
        const x1 = Math.min(w, x + r + 1);
        const y1 = Math.min(h, y + r + 1);
        const sum = ii[y1 * (w + 1) + x1] - ii[y0 * (w + 1) + x1] - ii[y1 * (w + 1) + x0] + ii[y0 * (w + 1) + x0];
        const score = sum / ((x1 - x0) * (y1 - y0));
        if (score >= 0.4 && score <= 0.92) cands.push({ i, land: nb, score: score + rnd(s.seed, 41, x, y) * 0.01 });
      }
    cands.sort((a, b) => b.score - a.score || a.i - b.i);
    const minSep = longEdge / 7;
    for (const c of cands) {
      if (ports.length >= s.ports) break;
      const px = ((c.land % w) + 0.5) * cx;
      const py = (((c.land / w) | 0) + 0.5) * cy;
      if (!ports.every((p) => (p.x - px) * (p.x - px) + (p.y - py) * (p.y - py) >= minSep * minSep)) continue;
      const n = ports.length;
      const stem = stems[n];
      const form = rnd(s.seed, 42, n, 0);
      const name = form < 0.35 ? `${stem} Haven` : form < 0.6 ? `Port ${stem}` : form < 0.8 ? `${stem} Harbour` : stem;
      ports.push({ x: round1(px), y: round1(py), name, shelter: Math.round(c.score * 100) / 100 });
    }
  }

  // --- reefs: shoals and shallow water off the shore, spaced
  const reefs: SeachartResult['reefs'] = [];
  const shallowF = s.unit === 'feet' ? 30 : 5;
  const reefSep = spacing * 1.6;
  for (const so of soundings) {
    if (reefs.length >= 24) break;
    if (so.depth > shallowF || so.coastDist < 2) continue;
    const k = reefs.length;
    if (!so.shoal && rnd(s.seed, 51, so.x | 0, so.y | 0) > 0.4) continue;
    if (!reefs.every((r) => (r.x - so.x) * (r.x - so.x) + (r.y - so.y) * (r.y - so.y) >= reefSep * reefSep)) continue;
    reefs.push({ x: round1(so.x + spacing * 0.3), y: so.y, variant: 1 + (hashVariant(s.seed, k) % 8), rot: Math.round((rnd(s.seed, 52, k, 0) - 0.5) * 2 * 1000) / 1000 });
  }

  // --- compass rose: open water farthest from land, away from the edges
  let rose: SeachartResult['rose'] = null;
  if (s.rose) {
    let best = -1;
    let bi = -1;
    const mxC = Math.ceil(w * 0.12);
    const myC = Math.ceil(h * 0.12);
    for (let y = myC; y < h - myC; y++)
      for (let x = mxC; x < w - mxC; x++) {
        const i = y * w + x;
        if (!isSea(i)) continue;
        const d = Math.min(dist[i], w);
        if (d > best) {
          best = d;
          bi = i;
        }
      }
    if (bi >= 0 && best >= 3) rose = { x: round1(((bi % w) + 0.5) * cx), y: round1((((bi / w) | 0) + 0.5) * cy) };
  }
  return { soundings, shoalNotes, currents, ports, reefs, rose, spacing: round1(spacing) };
}

function hashVariant(seed: number, k: number): number {
  return Math.floor(rnd(seed, 53, k, 0) * 8);
}

export function seachartFingerprint(r: SeachartResult): string {
  return fnv(
    [
      r.soundings.map((s) => `${s.x},${s.y}:${s.depth}${s.shoal ? 's' : ''}`).join(';'),
      r.currents.map((c) => `${c.points.length}:${c.points[0]},${c.points[1]}:${c.text}`).join(';'),
      r.ports.map((p) => `${p.x},${p.y}:${p.name}`).join(';'),
      r.reefs.map((p) => `${p.x},${p.y}:${p.variant}`).join(';'),
      r.rose ? `${r.rose.x},${r.rose.y}` : '-',
    ].join('|'),
  );
}
