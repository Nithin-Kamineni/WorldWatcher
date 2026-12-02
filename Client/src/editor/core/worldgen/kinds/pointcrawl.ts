/** Plan 12 S13: point-crawl. Sites placed by hashed blue noise (on land when the map has land),
 * each with a kind (town, village, ruin, dungeon, lair, shrine, tower, camp, cave) and a seeded
 * name; trails = a degree-capped spanning tree (always connected) plus extra relative-neighbourhood
 * and Gabriel edges by the `links` setting, never more than 4 trails per site; travel time per
 * trail from its length in miles x a terrain factor (hills / mountains slower) at the chosen 5e pace
 * (8 travel hours a day).
 *
 * Pure, seeded, integer hashes; golden in `pointcrawl.test.ts`. */
import { cellIndexAt, fnv, halves, maxElev, rnd, round1, uniqueStems, type CrawlGrid } from './crawlCommon';

export const POINTCRAWL_KINDS = ['town', 'village', 'ruin', 'dungeon', 'lair', 'shrine', 'tower', 'camp', 'cave'] as const;
export type PointcrawlKind = (typeof POINTCRAWL_KINDS)[number];
export const POINTCRAWL_KIND_LABELS: Record<PointcrawlKind, string> = {
  town: 'Town',
  village: 'Village',
  ruin: 'Ruin',
  dungeon: 'Dungeon',
  lair: 'Lair',
  shrine: 'Shrine',
  tower: 'Tower',
  camp: 'Camp',
  cave: 'Cave',
};
const KIND_WEIGHTS: Record<PointcrawlKind, number> = { town: 1.2, village: 3, ruin: 2, dungeon: 1.5, lair: 1.2, shrine: 1.2, tower: 0.8, camp: 1.2, cave: 1.2 };

export const POINTCRAWL_PACES = ['slow', 'normal', 'fast'] as const;
export type PointcrawlPace = (typeof POINTCRAWL_PACES)[number];
/** 5e travel pace, miles per day (8 hours). */
export const PACE_MILES_PER_DAY: Record<PointcrawlPace, number> = { slow: 18, normal: 24, fast: 30 };
export const HOURS_PER_DAY = 8;
export const MAX_DEGREE = 4;
const sq = (v: number) => v * v;

export interface PointcrawlSettings {
  seed: number;
  /** Number of sites, 6..40. */
  sites: number;
  /** 0..1: 0 = a bare tree of trails, 1 = every Gabriel neighbour (degree <= 4). */
  links: number;
  pace: PointcrawlPace;
}

export const POINTCRAWL_DEFAULTS: PointcrawlSettings = { seed: 1, sites: 16, links: 0.5, pace: 'normal' };

export function normalizePointcrawl(raw: unknown): PointcrawlSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = POINTCRAWL_DEFAULTS;
  const n = (v: unknown, dv: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dv);
  return {
    seed: Math.round(n(o.seed, d.seed, 0, 2147483647)),
    sites: Math.round(n(o.sites, d.sites, 6, 40)),
    links: n(o.links, d.links, 0, 1),
    pace: (POINTCRAWL_PACES as readonly string[]).includes(o.pace as string) ? (o.pace as PointcrawlPace) : d.pace,
  };
}

export function pointcrawlSummary(s: PointcrawlSettings): string {
  const links = s.links < 0.25 ? 'few trails' : s.links < 0.7 ? 'some cross-trails' : 'many trails';
  return `${s.sites} sites, ${links}, ${s.pace} pace (${PACE_MILES_PER_DAY[s.pace]} mi a day; seed ${s.seed})`;
}

export interface PointcrawlNode {
  /** `n<i>` within the run; the writer maps it to a pin id. */
  ref: string;
  kind: PointcrawlKind;
  name: string;
  x: number;
  y: number;
}

export interface PointcrawlEdge {
  a: number;
  b: number;
  /** The trail, flat image px (a slight hashed bend at the middle). */
  points: number[];
  miles: number;
  hours: number;
  /** "6 h", "1 day", "1½ days". */
  text: string;
  /** Where the travel-time label goes. */
  mid: { x: number; y: number };
}

export interface PointcrawlResult {
  nodes: PointcrawlNode[];
  edges: PointcrawlEdge[];
  milesPerPx: number;
  /** True when the map had no real scale (a nominal 240 mi long edge was used). */
  scaleAssumed: boolean;
}

/** "3 h", "1 day", "1½ days" (days = 8 travel hours, to the half day). */
export function travelText(hours: number): string {
  if (hours < HOURS_PER_DAY - 0.5) return `${Math.max(1, Math.round(hours))} h`;
  const d = hours / HOURS_PER_DAY;
  const t = halves(d);
  return `${t} ${t === '1' ? 'day' : 'days'}`;
}

/** Terrain slow-down for one point: 1 lowland, 1.5 hills, 2 mountains (relative to the map's peak). */
function terrainFactor(grid: CrawlGrid, peak: number, x: number, y: number): number {
  if (peak <= 0) return 1;
  const i = cellIndexAt(grid, x, y);
  if (grid.land[i] !== 1) return 1;
  const rel = grid.elevM[i] / peak;
  return rel >= 0.6 ? 2 : rel >= 0.33 ? 1.5 : 1;
}

function kindFor(r: number): PointcrawlKind {
  let total = 0;
  for (const k of POINTCRAWL_KINDS) total += KIND_WEIGHTS[k];
  let acc = 0;
  for (const k of POINTCRAWL_KINDS) {
    acc += KIND_WEIGHTS[k] / total;
    if (r < acc) return k;
  }
  return 'cave';
}

function siteName(kind: PointcrawlKind, stem: string, r: number): string {
  const pick = (xs: string[]) => xs[Math.floor(r * xs.length) % xs.length];
  switch (kind) {
    case 'town':
    case 'village':
      return stem;
    case 'ruin':
      return pick([`Ruins of ${stem}`, `Old ${stem}`, `${stem} Ruins`]);
    case 'dungeon':
      return pick([`The ${stem} Delve`, `${stem} Vaults`, `Halls of ${stem}`]);
    case 'lair':
      return pick([`${stem} Den`, `The ${stem} Lair`, `${stem} Nest`]);
    case 'shrine':
      return pick([`Shrine of ${stem}`, `${stem} Chapel`, `${stem} Stones`]);
    case 'tower':
      return pick([`${stem} Tower`, `${stem} Spire`]);
    case 'camp':
      return pick([`${stem} Camp`, `${stem} Waystation`]);
    case 'cave':
      return pick([`${stem} Caves`, `${stem} Hollow`, `${stem} Grotto`]);
  }
}

/** Blue-noise site positions: hashed jittered candidates, accepted in hash order at a minimum
 * spacing that relaxes until `count` fit. On land when the map has any. */
function placeSites(grid: CrawlGrid, count: number, seed: number): Array<{ x: number; y: number }> {
  const { width, height } = grid.canvas;
  let landCells = 0;
  for (let i = 0; i < grid.land.length; i++) if (grid.land[i] === 1) landCells++;
  const onLand = landCells > grid.land.length * 0.02;
  const usable = onLand ? (landCells / grid.land.length) * width * height : width * height;
  const want = count * 14;
  const cols = Math.max(2, Math.ceil(Math.sqrt((want * width) / height)));
  const rows = Math.max(2, Math.ceil(want / cols));
  const mx = width * 0.05;
  const my = height * 0.05;
  const cw = (width - 2 * mx) / cols;
  const ch = (height - 2 * my) / rows;
  const cands: Array<{ x: number; y: number; p: number }> = [];
  for (let gy = 0; gy < rows; gy++)
    for (let gx = 0; gx < cols; gx++) {
      const x = mx + (gx + 0.15 + 0.7 * rnd(seed, 1, gx, gy)) * cw;
      const y = my + (gy + 0.15 + 0.7 * rnd(seed, 2, gx, gy)) * ch;
      if (onLand && grid.land[cellIndexAt(grid, x, y)] !== 1) continue;
      cands.push({ x, y, p: rnd(seed, 3, gx, gy) });
    }
  cands.sort((a, b) => a.p - b.p || a.x - b.x || a.y - b.y);
  let minD = Math.sqrt(usable / count) * 0.75;
  let out: Array<{ x: number; y: number }> = [];
  for (let attempt = 0; attempt < 12; attempt++) {
    out = [];
    const m2 = minD * minD;
    for (const c of cands) {
      if (out.length >= count) break;
      if (out.every((o) => (o.x - c.x) * (o.x - c.x) + (o.y - c.y) * (o.y - c.y) >= m2)) out.push({ x: c.x, y: c.y });
    }
    if (out.length >= count) break;
    minD *= 0.82;
  }
  return out.map((p) => ({ x: round1(p.x), y: round1(p.y) }));
}

export function buildPointcrawl(grid: CrawlGrid, settings: PointcrawlSettings): PointcrawlResult {
  const s = normalizePointcrawl(settings);
  const { width, height } = grid.canvas;
  const pts = placeSites(grid, s.sites, s.seed);
  const n = pts.length;
  const stems = uniqueStems(s.seed, n, 3);
  // The site nearest the middle is the town everything hangs off.
  let hub = 0;
  let hubD = Infinity;
  pts.forEach((p, i) => {
    const d = sq(p.x - width / 2) + sq(p.y - height / 2);
    if (d < hubD) {
      hubD = d;
      hub = i;
    }
  });
  const nodes: PointcrawlNode[] = pts.map((p, i) => {
    const kind = i === hub ? 'town' : kindFor(rnd(s.seed, 4, i, 0));
    return { ref: `n${i}`, kind, name: siteName(kind, stems[i], rnd(s.seed, 5, i, 0)), x: p.x, y: p.y };
  });

  // Candidate pairs, shortest first.
  const d2 = (i: number, j: number) => sq(pts[i].x - pts[j].x) + sq(pts[i].y - pts[j].y);
  const pairs: Array<{ a: number; b: number; d: number; gabriel: boolean; rng: boolean }> = [];
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const dij = d2(i, j);
      const mx = (pts[i].x + pts[j].x) / 2;
      const my = (pts[i].y + pts[j].y) / 2;
      let gabriel = true;
      let rng = true;
      for (let k = 0; k < n && (gabriel || rng); k++) {
        if (k === i || k === j) continue;
        if (sq(pts[k].x - mx) + sq(pts[k].y - my) < dij / 4) gabriel = false;
        if (Math.max(d2(i, k), d2(j, k)) < dij) rng = false;
      }
      pairs.push({ a: i, b: j, d: dij, gabriel, rng });
    }
  pairs.sort((p, q) => p.d - q.d || p.a - q.a || p.b - q.b);

  // 1) a degree-capped spanning tree (Kruskal; Gabriel pairs first, then any pair). A tree always
  //    has a leaf, so two components can always be joined under the cap.
  const parent = pts.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const deg = new Array<number>(n).fill(0);
  const chosen = new Set<number>();
  const take = (idx: number) => {
    const p = pairs[idx];
    chosen.add(idx);
    deg[p.a]++;
    deg[p.b]++;
  };
  for (const pass of [true, false])
    pairs.forEach((p, idx) => {
      if (chosen.has(idx) || (pass && !p.gabriel) || deg[p.a] >= MAX_DEGREE || deg[p.b] >= MAX_DEGREE) return;
      const ra = find(p.a);
      const rb = find(p.b);
      if (ra === rb) return;
      parent[ra] = rb;
      take(idx);
    });
  // 2) extra trails: RNG pairs with p = 2 links, Gabriel-only pairs with p = 2 links - 1.
  const pRng = Math.min(1, s.links * 2);
  const pGab = Math.max(0, s.links * 2 - 1);
  pairs.forEach((p, idx) => {
    if (chosen.has(idx) || !p.gabriel || deg[p.a] >= MAX_DEGREE || deg[p.b] >= MAX_DEGREE) return;
    const r = rnd(s.seed, 6, p.a, p.b);
    if (r < (p.rng ? pRng : pGab)) take(idx);
  });

  const scaleAssumed = !(grid.kmPerPx && grid.kmPerPx > 0);
  const milesPerPx = scaleAssumed ? 240 / Math.max(width, height) : grid.kmPerPx! / 1.609344;
  const peak = maxElev(grid);
  const edges: PointcrawlEdge[] = [...chosen]
    .sort((x, y) => x - y)
    .map((idx) => {
      const { a, b, d } = pairs[idx];
      const A = pts[a];
      const Bp = pts[b];
      const len = Math.sqrt(d);
      let f = 0;
      const STEPS = 8;
      for (let k = 0; k < STEPS; k++) {
        const t = (k + 0.5) / STEPS;
        f += terrainFactor(grid, peak, A.x + (Bp.x - A.x) * t, A.y + (Bp.y - A.y) * t);
      }
      f /= STEPS;
      const miles = len * milesPerPx * f;
      const hours = (miles / PACE_MILES_PER_DAY[s.pace]) * HOURS_PER_DAY;
      // a slight bend: the midpoint pushed sideways by up to 6% of the length
      const bend = (rnd(s.seed, 7, a, b) - 0.5) * 0.12;
      const mx = (A.x + Bp.x) / 2 + (-(Bp.y - A.y) * bend);
      const my = (A.y + Bp.y) / 2 + (Bp.x - A.x) * bend;
      return {
        a,
        b,
        points: [A.x, A.y, round1(mx), round1(my), Bp.x, Bp.y],
        miles: Math.round(miles * 10) / 10,
        hours: Math.round(hours * 10) / 10,
        text: travelText(hours),
        mid: { x: round1(mx), y: round1(my) },
      };
    });
  return { nodes, edges, milesPerPx, scaleAssumed };
}

/** Is the graph connected? (tests, info) */
export function pointcrawlConnected(r: Pick<PointcrawlResult, 'nodes' | 'edges'>): boolean {
  const n = r.nodes.length;
  if (n <= 1) return true;
  const adj: number[][] = r.nodes.map(() => []);
  for (const e of r.edges) {
    adj[e.a].push(e.b);
    adj[e.b].push(e.a);
  }
  const seen = new Set<number>([0]);
  const stack = [0];
  while (stack.length)
    for (const j of adj[stack.pop()!])
      if (!seen.has(j)) {
        seen.add(j);
        stack.push(j);
      }
  return seen.size === n;
}

export function pointcrawlFingerprint(r: PointcrawlResult): string {
  return fnv(r.nodes.map((n) => `${n.x},${n.y}:${n.kind}:${n.name}`).join(';') + '|' + r.edges.map((e) => `${e.a}-${e.b}:${e.hours}`).join(';'));
}
