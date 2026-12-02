/** Plan 12 S13: the Underdark generator - region-scale caverns (the New map "Underdark" kind, ~200 mi
 * across). Pure and seeded: integer hashes (`hash3`), value noise from whole-grid positions, only
 * + - * / floor sqrt - no Math.random / sin / cos / pow - so a seed always makes the same deeps.
 *
 * On a grid (<= 512 wide, the map's aspect):
 *   1. chamber clusters (seeded centres, spaced), each a noisy blob of open cells,
 *   2. cellular-automaton smoothing (4 rounds of "open when >= 5 of the 3x3 are open"),
 *   3. long winding tunnels along a spanning tree of the clusters (+ extra loops by `tunnels`),
 *   4. a connectivity pass: every leftover pocket is joined to the main network by the shortest
 *      carve (one BFS from the network), tiny specks are filled - ONE connected network, always,
 *   5. chambers = connected pieces of the cells >= 2 cells from rock; depth and a 'mineral' field
 *      are seeded low-frequency noise,
 *   6. lakes in the largest low chambers (their deep interior), fungus forests in other chambers,
 *   7. sites by rule, each with a `why` (drow city, duergar hold, myconid colony, aboleth lake,
 *      surface passages / sinkholes (RR5: where the surface connects), ruined dwarven gate,
 *      beholder lair at the far dead end).
 *
 * `underdarkMaskTile` turns the grid into land / freshwater mask tiles: bilinear over a 3x3-blurred
 * field + fine noise, each pixel from its own whole-map position, so any tile split is
 * byte-identical. ONE golden (`underdark.test.ts`). */
import { tileKey } from '../../../../engine/maskTiles';
import { fbm, hash3, valueNoise } from '../../atlas/childDetail';
import type { Grid } from '../people/grid';
import { Tracer } from '../people/trace';

// ------------------------------------------------------------------------------ settings

export interface UnderdarkSettings {
  seed: number;
  /** 0..1 openness: how many and how big the cavern clusters are. */
  caverns: number;
  /** 0..1 how winding the tunnels are and how many extra loops join the clusters. */
  tunnels: number;
  /** 0..1 underground lakes (0 = none, 1 = up to four). */
  lakes: number;
  /** 0..1 fungus forests (0 = none, 1 = up to five). */
  fungus: number;
  /** 0..1 how many sites (0 = none). */
  sites: number;
}

export const UNDERDARK_DEFAULTS: UnderdarkSettings = { seed: 1, caverns: 0.5, tunnels: 0.5, lakes: 0.5, fungus: 0.5, sites: 0.6 };

const unit = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d);

export function normalizeUnderdark(raw: unknown): UnderdarkSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const D = UNDERDARK_DEFAULTS;
  const seed = typeof r.seed === 'number' && Number.isFinite(r.seed) ? Math.min(2147483647, Math.max(0, Math.floor(r.seed))) : D.seed;
  return { seed, caverns: unit(r.caverns, D.caverns), tunnels: unit(r.tunnels, D.tunnels), lakes: unit(r.lakes, D.lakes), fungus: unit(r.fungus, D.fungus), sites: unit(r.sites, D.sites) };
}

// ------------------------------------------------------------------------------ result

export const UNDERDARK_SITE_KINDS = ['drow-city', 'duergar-hold', 'myconid-colony', 'aboleth-lake', 'surface-passage', 'sinkhole', 'dwarven-gate', 'beholder-lair'] as const;
export type UnderdarkSiteKind = (typeof UNDERDARK_SITE_KINDS)[number];

export const UNDERDARK_SITE_LABELS: Record<UnderdarkSiteKind, string> = {
  'drow-city': 'Drow city',
  'duergar-hold': 'Duergar hold',
  'myconid-colony': 'Myconid colony',
  'aboleth-lake': 'Aboleth lake',
  'surface-passage': 'Surface passage',
  sinkhole: 'Sinkhole',
  'dwarven-gate': 'Ruined dwarven gate',
  'beholder-lair': 'Beholder lair',
};

/** Lairs: GM-only pins and names. */
export const UNDERDARK_LAIRS: ReadonlySet<UnderdarkSiteKind> = new Set<UnderdarkSiteKind>(['aboleth-lake', 'beholder-lair']);

export interface UnderdarkSite {
  ref: string;
  kind: UnderdarkSiteKind;
  name: string;
  /** Image px. */
  x: number;
  y: number;
  /** Grid cell (always an open floor cell). */
  cell: number;
  why: string;
  gmOnly: boolean;
}

export interface UnderdarkChamber {
  ref: string;
  name: string;
  /** Core cells (>= 2 cells from rock). */
  area: number;
  /** Pole of inaccessibility, image px, and its grid cell. */
  x: number;
  y: number;
  cell: number;
  /** 0..1, higher = deeper. */
  depth: number;
  /** 0..1 mean of the mineral field over the chamber. */
  mineral: number;
  lake: boolean;
  fungus: boolean;
}

export interface UnderdarkLake {
  ref: string;
  chamber: string;
  name: string;
  cells: number;
  x: number;
  y: number;
}

export interface UnderdarkForest {
  ref: string;
  chamber: string;
  name: string;
  /** Closed outline, image px (the chamber's floor). */
  outline: number[];
  x: number;
  y: number;
}

export interface UnderdarkStats {
  chambers: number;
  tunnels: number;
  lakes: number;
  forests: number;
  sites: number;
  /** Share of the map that is floor, %. */
  floorPct: number;
}

export interface UnderdarkResult {
  settings: UnderdarkSettings;
  width: number;
  height: number;
  /** Grid size and image px per cell. */
  w: number;
  h: number;
  sx: number;
  sy: number;
  /** 1 = floor (tunnel or chamber), 0 = rock. */
  open: Uint8Array;
  /** 1 = underground lake (always inside a chamber's core). */
  lake: Uint8Array;
  /** Chamber index per cell for core cells, -1 elsewhere. */
  chamberOf: Int32Array;
  chambers: UnderdarkChamber[];
  lakes: UnderdarkLake[];
  forests: UnderdarkForest[];
  sites: UnderdarkSite[];
  /** Tunnel centre lines, image px (information: the floor already contains them). */
  tunnels: number[][];
  stats: UnderdarkStats;
}

export interface UnderdarkInput {
  width: number;
  height: number;
  /** Grid width (default 320, capped at 512 and the map width). */
  gridW?: number;
}

// ------------------------------------------------------------------------------ helpers

const S_FILL = 0x1a2b;
const S_WARP = 0x2c3d;
const S_CLUSTER = 0x3e4f;
const S_TUNNEL = 0x4a5b;
const S_DEPTH = 0x5c6d;
const S_MINERAL = 0x6e7f;
const S_FUNGUS = 0x7a8b;
const S_NAME = 0x8c9d;

const rnd = (a: number, b: number, seed: number): number => hash3(a, b, seed) / 4294967296;
const sq = (v: number): number => v * v;

function pick<T>(list: readonly T[], a: number, b: number, seed: number): T {
  return list[hash3(a, b, seed) % list.length];
}

const CHAMBER_ADJ = ['Whispering', 'Sunless', 'Weeping', 'Hollow', 'Shattered', 'Glimmering', 'Silent', 'Drowned', 'Black', 'Echoing', 'Crystal', 'Bone', 'Ashen', 'Dripping', 'Starless', 'Pale', 'Gloaming', 'Broken', 'Salt', 'Iron'];
const CHAMBER_NOUN = ['Vault', 'Hall', 'Gulf', 'Grotto', 'Chasm', 'Deep', 'Cavern', 'Dome', 'Reach', 'Maw', 'Gallery', 'Pit', 'Hollows', 'Nave'];
const LAKE_ADJ = ['Still', 'Black', 'Mirror', 'Sunless', 'Cold', 'Silver', 'Drowned', 'Glass', 'Quiet', 'Lightless'];
const LAKE_NOUN = ['Mere', 'Lake', 'Pool', 'Water', 'Tarn'];
const FOREST_ADJ = ['Glowcap', 'Shrieker', 'Puffball', 'Violet', 'Ghostlight', 'Barrelstalk', 'Zurkhwood', 'Bluecap', 'Tallshroom', 'Spore'];
const FOREST_NOUN = ['Wood', 'Thicket', 'Forest', 'Grove', 'Stand', 'Tangle'];
const DROW_A = ['Ch', 'Ul', 'Ses', 'Er', 'Gul', 'Vel', 'Sz', 'Ny', 'Ma', 'Il', 'Q', 'Xan'];
const DROW_B = ['ar', 'ith', 'yl', 'ae', 'orr', 'ul', 'en', 'ys', 'ir', 'aun'];
const DROW_C = ['dra', 'thar', 'lith', 'vrin', 'zar', 'nost', 'dyn', 'mae', 'rath', 'ssyn'];
const DWARF_A = ['Grim', 'Kar', 'Dun', 'Gor', 'Thrag', 'Bar', 'Mor', 'Khel', 'Bal', 'Dur'];
const DWARF_B = ['dun', 'gar', 'grund', 'kul', 'mar', 'zad', 'drum', 'thol'];
const MYCONID = ['Sporemother Circle', 'The Bloom Court', 'Capcircle', 'The Mycelium Ring', 'The Melding Hall', 'Sovereign Spore'];
const ABOLETH = ['The Drowned Mind', 'The Sunless Deep', 'The Dreaming Water', 'The Slime Throne', 'The Eldest Pool'];
const BEHOLDER = ["The Eye's Hollow", 'Lair of the Gazing One', 'The Many-Eyed Vault', 'The Staring Dark', 'The Orb Den'];
const PASSAGE = ['Long', 'Winding', 'Broken', 'Hidden', 'Weeping', 'Old', 'Root', 'Bat'];
const PASSAGE_NOUN = ['Stair', 'Climb', 'Way', 'Chimney', 'Ascent'];
const SINKHOLE = ['Swallow', 'Gaping', 'Falling', 'Moss', 'Rain', 'Owl'];

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

class Names {
  private used = new Set<string>();
  private seed: number;
  constructor(seed: number) {
    this.seed = seed;
  }
  take(make: (k: number) => string, a: number): string {
    for (let k = 0; k < 12; k++) {
      const n = make(k);
      if (!this.used.has(n)) {
        this.used.add(n);
        return n;
      }
    }
    const n = `${make(0)} ${a + 2}`;
    this.used.add(n);
    return n;
  }
  get s(): number {
    return this.seed;
  }
}

// ------------------------------------------------------------------------------ build

export function buildUnderdark(input: UnderdarkInput, raw: Partial<UnderdarkSettings> | UnderdarkSettings = {}): UnderdarkResult {
  const settings = normalizeUnderdark({ ...UNDERDARK_DEFAULTS, ...raw });
  const { seed, caverns, tunnels: tw } = settings;
  const width = Math.max(16, input.width);
  const height = Math.max(16, input.height);
  const gw = Math.max(32, Math.min(512, Math.floor(input.gridW ?? 320), Math.floor(width)));
  const gh = Math.max(24, Math.min(512, Math.round((gw * height) / width)));
  const n = gw * gh;
  const sx = width / gw;
  const sy = height / gh;
  const inner = (x: number, y: number) => x >= 2 && y >= 2 && x < gw - 2 && y < gh - 2;

  // 1. clusters
  const scaleF = Math.sqrt(n / 76800);
  const K = Math.max(5, Math.min(48, Math.round((7 + 9 * caverns) * scaleF)));
  const per = Math.sqrt(n / K);
  let sp = per * 0.8;
  const cx: number[] = [];
  const cy: number[] = [];
  const cr: number[] = [];
  const mx = gw * 0.08;
  const my = gh * 0.08;
  let fails = 0;
  for (let t = 0; t < K * 200 && cx.length < K; t++) {
    const x = mx + rnd(t, 1, seed ^ S_CLUSTER) * (gw - 2 * mx);
    const y = my + rnd(t, 2, seed ^ S_CLUSTER) * (gh - 2 * my);
    let ok = true;
    for (let k = 0; k < cx.length && ok; k++) {
      const dx = cx[k] - x;
      const dy = cy[k] - y;
      if (dx * dx + dy * dy < sp * sp) ok = false;
    }
    if (!ok) {
      if (++fails > 30) {
        sp *= 0.9;
        fails = 0;
      }
      continue;
    }
    cx.push(x);
    cy.push(y);
    cr.push(per * (0.26 + 0.14 * caverns) * (0.75 + 0.5 * rnd(t, 3, seed ^ S_CLUSTER)));
  }
  const C = cx.length;

  // initial fill
  let open = new Uint8Array(n);
  for (let y = 0; y < gh; y++)
    for (let x = 0; x < gw; x++) {
      if (!inner(x, y)) continue;
      let d = Infinity;
      for (let k = 0; k < C; k++) {
        const dx = x - cx[k];
        const dy = y - cy[k];
        const v = Math.sqrt(dx * dx + dy * dy) / cr[k];
        if (v < d) d = v;
      }
      d += valueNoise(x, y, 7, seed ^ S_WARP) * 0.35;
      const p = 0.7 + 0.1 * caverns - 0.42 * d;
      if (rnd(x, y, seed ^ S_FILL) < p) open[y * gw + x] = 1;
    }
  // 2. cellular automaton
  for (let it = 0; it < 4; it++) {
    const next = new Uint8Array(n);
    for (let y = 2; y < gh - 2; y++)
      for (let x = 2; x < gw - 2; x++) {
        let c = 0;
        for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) c += open[(y + j) * gw + x + i];
        if (c >= 5) next[y * gw + x] = 1;
      }
    open = next;
  }

  const carve = (fx: number, fy: number, r: number) => {
    const x0 = Math.floor(fx - r);
    const x1 = Math.ceil(fx + r);
    const y0 = Math.floor(fy - r);
    const y1 = Math.ceil(fy + r);
    const ccx = Math.floor(fx) + 0.5;
    const ccy = Math.floor(fy) + 0.5;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        if (x < 1 || y < 1 || x >= gw - 1 || y >= gh - 1) continue;
        const dx = x + 0.5 - ccx;
        const dy = y + 0.5 - ccy;
        if (dx * dx + dy * dy <= r * r + 1e-9) open[y * gw + x] = 1;
      }
  };

  // 3. tunnels: Prim's tree over the clusters + extra loops
  const edges: Array<[number, number]> = [];
  if (C > 1) {
    const inTree = new Uint8Array(C);
    const best = new Float64Array(C).fill(Infinity);
    const from = new Int32Array(C).fill(-1);
    inTree[0] = 1;
    for (let k = 1; k < C; k++) {
      best[k] = sq(cx[k] - cx[0]) + sq(cy[k] - cy[0]);
      from[k] = 0;
    }
    for (let step = 1; step < C; step++) {
      let m = -1;
      for (let k = 0; k < C; k++) if (!inTree[k] && (m < 0 || best[k] < best[m])) m = k;
      inTree[m] = 1;
      edges.push([from[m], m]);
      for (let k = 0; k < C; k++) {
        if (inTree[k]) continue;
        const d = sq(cx[k] - cx[m]) + sq(cy[k] - cy[m]);
        if (d < best[k]) {
          best[k] = d;
          from[k] = m;
        }
      }
    }
    const extra = Math.round(tw * C * 0.4);
    if (extra > 0) {
      const has = new Set(edges.map(([a, b]) => (a < b ? a * 64 + b : b * 64 + a)));
      const cand: Array<[number, number, number]> = [];
      for (let a = 0; a < C; a++) for (let b = a + 1; b < C; b++) if (!has.has(a * 64 + b)) cand.push([sq(cx[a] - cx[b]) + sq(cy[a] - cy[b]), a, b]);
      cand.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
      const maxL = sq(gw * 0.6);
      for (let i = 0, added = 0; i < cand.length && added < extra; i++) {
        if (cand[i][0] > maxL) break;
        edges.push([cand[i][1], cand[i][2]]);
        added++;
      }
    }
  }
  const tunnelLines: number[][] = [];
  edges.forEach(([a, b], e) => {
    const dx = cx[b] - cx[a];
    const dy = cy[b] - cy[a];
    const L = Math.sqrt(dx * dx + dy * dy);
    if (L < 1) return;
    const nx = -dy / L;
    const ny = dx / L;
    const amp = L * (0.1 + 0.22 * tw);
    const r = 1 + (hash3(e, 5, seed ^ S_TUNNEL) % 3 === 0 ? 0.5 : 0);
    const steps = Math.ceil(L * 2);
    const line: number[] = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const env = 4 * t * (1 - t);
      const off = amp * env * valueNoise(t * L, e * 131 + 17, Math.max(4, L / 3), seed ^ S_TUNNEL);
      const px = cx[a] + dx * t + nx * off;
      const py = cy[a] + dy * t + ny * off;
      carve(px, py, r);
      if (s % 8 === 0 || s === steps) line.push(Math.round(px * sx * 10) / 10, Math.round(py * sy * 10) / 10);
    }
    tunnelLines.push(line);
  });

  // 4. connectivity: label 4-connected pieces, fill specks, join the rest to the largest
  const comp = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n);
  const label = (): number[] => {
    comp.fill(-1);
    const sizes: number[] = [];
    for (let s = 0; s < n; s++) {
      if (!open[s] || comp[s] >= 0) continue;
      const id = sizes.length;
      let qh = 0;
      let qt = 0;
      queue[qt++] = s;
      comp[s] = id;
      while (qh < qt) {
        const i = queue[qh++];
        const x = i % gw;
        const nb = [x > 0 ? i - 1 : -1, x < gw - 1 ? i + 1 : -1, i >= gw ? i - gw : -1, i + gw < n ? i + gw : -1];
        for (const j of nb)
          if (j >= 0 && open[j] && comp[j] < 0) {
            comp[j] = id;
            queue[qt++] = j;
          }
      }
      sizes.push(qt);
    }
    return sizes;
  };
  let sizes = label();
  for (let s = 0; s < n; s++) if (open[s] && sizes[comp[s]] < 8) open[s] = 0;
  sizes = label();
  if (!sizes.length) {
    // nothing survived (tiny grid / openness 0): one central chamber
    carve(gw / 2, gh / 2, Math.max(3, Math.min(gw, gh) * 0.12));
    sizes = label();
  }
  if (sizes.length > 1) {
    let main = 0;
    for (let k = 1; k < sizes.length; k++) if (sizes[k] > sizes[main]) main = k;
    // BFS from the main network across rock, with parents
    const dist = new Int32Array(n).fill(-1);
    const parent = new Int32Array(n).fill(-1);
    let qh = 0;
    let qt = 0;
    for (let s = 0; s < n; s++)
      if (comp[s] === main) {
        dist[s] = 0;
        queue[qt++] = s;
      }
    while (qh < qt) {
      const i = queue[qh++];
      const x = i % gw;
      const y = (i / gw) | 0;
      const nb = [x > 1 ? i - 1 : -1, x < gw - 2 ? i + 1 : -1, y > 1 ? i - gw : -1, y < gh - 2 ? i + gw : -1];
      for (const j of nb)
        if (j >= 0 && dist[j] < 0) {
          dist[j] = dist[i] + 1;
          parent[j] = i;
          queue[qt++] = j;
        }
    }
    const bestCell = new Int32Array(sizes.length).fill(-1);
    for (let s = 0; s < n; s++) {
      const c = comp[s];
      if (c < 0 || c === main || dist[s] < 0) continue;
      if (bestCell[c] < 0 || dist[s] < dist[bestCell[c]]) bestCell[c] = s;
    }
    for (let c = 0; c < sizes.length; c++) {
      let i = bestCell[c];
      while (i >= 0 && dist[i] > 0) {
        carve((i % gw) + 0.5, ((i / gw) | 0) + 0.5, 1);
        i = parent[i];
      }
    }
    sizes = label();
  }

  // 5. chamfer distance to rock (3 / 4), chambers = pieces of cells >= 2 cells from rock
  const dt = new Int32Array(n);
  const BIG = 1 << 28;
  for (let i = 0; i < n; i++) dt[i] = open[i] ? BIG : 0;
  for (let y = 1; y < gh - 1; y++)
    for (let x = 1; x < gw - 1; x++) {
      const i = y * gw + x;
      if (!dt[i]) continue;
      dt[i] = Math.min(dt[i], dt[i - 1] + 3, dt[i - gw] + 3, dt[i - gw - 1] + 4, dt[i - gw + 1] + 4);
    }
  for (let y = gh - 2; y >= 1; y--)
    for (let x = gw - 2; x >= 1; x--) {
      const i = y * gw + x;
      if (!dt[i]) continue;
      dt[i] = Math.min(dt[i], dt[i + 1] + 3, dt[i + gw] + 3, dt[i + gw + 1] + 4, dt[i + gw - 1] + 4);
    }
  const segment = (T: number): { lab: Int32Array; cells: number[][] } => {
    const lab = new Int32Array(n).fill(-1);
    const cells: number[][] = [];
    const seen = new Uint8Array(n);
    for (let s = 0; s < n; s++) {
      if (dt[s] < T || seen[s]) continue;
      let qh = 0;
      let qt = 0;
      queue[qt++] = s;
      seen[s] = 1;
      while (qh < qt) {
        const i = queue[qh++];
        const x = i % gw;
        const nb = [x > 0 ? i - 1 : -1, x < gw - 1 ? i + 1 : -1, i >= gw ? i - gw : -1, i + gw < n ? i + gw : -1];
        for (const j of nb)
          if (j >= 0 && !seen[j] && dt[j] >= T) {
            seen[j] = 1;
            queue[qt++] = j;
          }
      }
      if (qt >= 6) cells.push(Array.from(queue.subarray(0, qt)));
    }
    cells.sort((a, b) => b.length - a.length || a[0] - b[0]);
    cells.forEach((list, k) => {
      for (const i of list) lab[i] = k;
    });
    return { lab, cells };
  };
  let seg = segment(6);
  if (!seg.cells.length) seg = segment(3);
  const chamberOf = seg.lab;
  const depthAt = (x: number, y: number) => 0.5 + 0.5 * fbm(x, y, Math.max(8, gw / 4), 3, seed ^ S_DEPTH);
  const mineralAt = (x: number, y: number) => 0.5 + 0.5 * fbm(x, y, Math.max(6, gw / 6), 3, seed ^ S_MINERAL);
  const px = (i: number) => Math.round(((i % gw) + 0.5) * sx * 10) / 10;
  const py = (i: number) => Math.round((((i / gw) | 0) + 0.5) * sy * 10) / 10;
  const names = new Names(seed ^ S_NAME);
  const NS = names.s;

  const chambers: UnderdarkChamber[] = seg.cells.map((list, k) => {
    let pole = list[0];
    let mineral = 0;
    for (const i of list) {
      if (dt[i] > dt[pole] || (dt[i] === dt[pole] && i < pole)) pole = i;
      mineral += mineralAt(i % gw, (i / gw) | 0);
    }
    const name = names.take((t) => `The ${pick(CHAMBER_ADJ, k, t, NS)} ${pick(CHAMBER_NOUN, k, t + 50, NS)}`, k);
    return { ref: `c${k}`, name, area: list.length, x: px(pole), y: py(pole), cell: pole, depth: Math.round(depthAt(pole % gw, (pole / gw) | 0) * 1000) / 1000, mineral: Math.round((mineral / list.length) * 1000) / 1000, lake: false, fungus: false };
  });
  const Cn = chambers.length;

  // drow city: the largest deep chamber
  let drow = -1;
  for (let k = 0; k < Cn; k++) {
    const sc = chambers[k].area * (0.6 + 0.8 * chambers[k].depth);
    if (drow < 0 || sc > chambers[drow].area * (0.6 + 0.8 * chambers[drow].depth)) drow = k;
  }

  // 6. lakes in the largest low chambers
  const lake = new Uint8Array(n);
  const lakes: UnderdarkLake[] = [];
  const nLakes = Math.min(Math.round(settings.lakes * 4), Math.max(0, Cn - (Cn > 1 ? 1 : 0)));
  if (nLakes > 0) {
    const cand = chambers.map((_c, k) => k).filter((k) => !(Cn > 1 && k === drow) && chambers[k].area >= 8);
    cand.sort((a, b) => chambers[b].area * (0.3 + chambers[b].depth) - chambers[a].area * (0.3 + chambers[a].depth) || a - b);
    for (const k of cand.slice(0, nLakes)) {
      const c = chambers[k];
      const maxD = dt[c.cell];
      const thr = Math.max(6, Math.round(maxD * 0.5));
      let cells = 0;
      for (const i of seg.cells[k])
        if (dt[i] >= thr) {
          lake[i] = 1;
          cells++;
        }
      c.lake = true;
      const big = cells > 200;
      const name = names.take((t) => (big ? `The ${pick(LAKE_ADJ, k, t, NS ^ 3)} Sea` : `The ${pick(LAKE_ADJ, k, t, NS ^ 3)} ${pick(LAKE_NOUN, k, t + 9, NS ^ 3)}`), k);
      lakes.push({ ref: `l${lakes.length}`, chamber: c.ref, name, cells, x: c.x, y: c.y });
    }
  }

  // fungus forests in other chambers (hashed choice among the roomy ones)
  const forests: UnderdarkForest[] = [];
  const nForests = Math.round(settings.fungus * 5);
  if (nForests > 0) {
    const cand = chambers
      .map((_c, k) => k)
      .filter((k) => !chambers[k].lake && !(Cn > 2 && k === drow) && chambers[k].area >= 10)
      .sort((a, b) => hash3(a, 7, seed ^ S_FUNGUS) - hash3(b, 7, seed ^ S_FUNGUS) || a - b)
      .slice(0, nForests);
    if (cand.length) {
      const grid: Grid = { w: gw, h: gh, n, wrapX: false, sx, sy, cosLat: new Float32Array(gh).fill(1), cellKm: 1, kmKnown: false, widthKm: gw };
      const tracer = new Tracer(grid);
      const boxes = Tracer.boxes(grid, chamberOf, Cn);
      for (const k of cand.sort((a, b) => a - b)) {
        const shape = tracer.trace(chamberOf, k, boxes.subarray(4 * k, 4 * k + 4), 2);
        if (!shape || !shape.rings.length || shape.rings[0].length < 6) continue;
        const c = chambers[k];
        c.fungus = true;
        const name = names.take((t) => `The ${pick(FOREST_ADJ, k, t, NS ^ 5)} ${pick(FOREST_NOUN, k, t + 3, NS ^ 5)}`, k);
        forests.push({ ref: `f${forests.length}`, chamber: c.ref, name, outline: shape.rings[0].map((v) => Math.round(v * 10) / 10), x: c.x, y: c.y });
      }
    }
  }

  // 7. sites by rule
  const sites: UnderdarkSite[] = [];
  const s = settings.sites;
  const usedChamber = new Set<number>();
  const dryPole = (k: number): number => {
    let best = -1;
    for (const i of seg.cells[k]) if (!lake[i] && (best < 0 || dt[i] > dt[best] || (dt[i] === dt[best] && i < best))) best = i;
    return best >= 0 ? best : chambers[k].cell;
  };
  const add = (kind: UnderdarkSiteKind, cell: number, name: string, why: string) => {
    sites.push({ ref: `s${sites.length}`, kind, name, x: px(cell), y: py(cell), cell, why, gmOnly: UNDERDARK_LAIRS.has(kind) });
  };
  const depthWord = (d: number) => (d > 0.66 ? 'among the deepest of the network' : d > 0.4 ? 'well down in the deeps' : 'nearer the surface than most');
  if (s > 0 && Cn > 0 && drow >= 0) {
    const c = chambers[drow];
    usedChamber.add(drow);
    const nm = names.take((t) => cap(pick(DROW_A, 1, t, NS ^ 7).toLowerCase() + pick(DROW_B, 2, t, NS ^ 7) + pick(DROW_C, 3, t, NS ^ 7)), 0);
    add('drow-city', dryPole(drow), nm, `The largest cavern of the network (${c.name}), ${depthWord(c.depth)} - room for a city of spires.`);
  }
  if (s >= 0.25 && Cn > 1) {
    let k = -1;
    for (let j = 0; j < Cn; j++) if (!usedChamber.has(j) && (k < 0 || chambers[j].mineral > chambers[k].mineral)) k = j;
    if (k >= 0) {
      usedChamber.add(k);
      const nm = names.take((t) => `${pick(DWARF_A, 4, t, NS ^ 11)}${pick(DWARF_B, 5, t, NS ^ 11)} Hold`, 1);
      add('duergar-hold', dryPole(k), nm, `The richest ore in the deeps runs through ${chambers[k].name} (mineral ${Math.round(chambers[k].mineral * 100)}%) - the duergar mine it.`);
    }
  }
  if (s >= 0.25 && forests.length) {
    let f = forests[0];
    const area = (fr: UnderdarkForest) => chambers[Number(fr.chamber.slice(1))].area;
    for (const fr of forests) if (area(fr) > area(f)) f = fr;
    const k = Number(f.chamber.slice(1));
    usedChamber.add(k);
    add('myconid-colony', chambers[k].cell, names.take((t) => pick(MYCONID, 6, t, NS ^ 13), 2), `In the heart of ${f.name}, the largest fungus forest - food, shade and spores for a colony.`);
  }
  if (s >= 0.25 && lakes.length) {
    let l = lakes[0];
    for (const x of lakes) if (x.cells > l.cells) l = x;
    const k = Number(l.chamber.slice(1));
    usedChamber.add(k);
    add('aboleth-lake', chambers[k].cell, names.take((t) => pick(ABOLETH, 7, t, NS ^ 17), 3), `${l.name} is the largest underground lake - deep, still water that has never seen the sun.`);
  }
  if (s >= 0.5 && Cn > 2) {
    let k = -1;
    for (let j = 0; j < Cn; j++) if (!usedChamber.has(j) && (k < 0 || chambers[j].mineral > chambers[k].mineral)) k = j;
    if (k >= 0) {
      usedChamber.add(k);
      const nm = names.take((t) => `Ruined Gate of ${pick(DWARF_A, 8, t, NS ^ 19)}${pick(DWARF_B, 9, t, NS ^ 19)}`, 4);
      add('dwarven-gate', dryPole(k), nm, `An old dwarven road followed the ore down to ${chambers[k].name}; the gate was abandoned when the deeps grew too dangerous.`);
    }
  }
  // geodesic distance from the drow city (or the first chamber) over the floor
  const geo = new Int32Array(n).fill(-1);
  const root = sites.length ? sites[0].cell : Cn ? chambers[0].cell : -1;
  if (root >= 0) {
    let qh = 0;
    let qt = 0;
    queue[qt++] = root;
    geo[root] = 0;
    while (qh < qt) {
      const i = queue[qh++];
      const x = i % gw;
      const nb = [x > 0 ? i - 1 : -1, x < gw - 1 ? i + 1 : -1, i >= gw ? i - gw : -1, i + gw < n ? i + gw : -1];
      for (const j of nb)
        if (j >= 0 && open[j] && geo[j] < 0) {
          geo[j] = geo[i] + 1;
          queue[qt++] = j;
        }
    }
  }
  if (s >= 0.5 && root >= 0) {
    let far = -1;
    for (let i = 0; i < n; i++) if (geo[i] > 0 && !lake[i] && (far < 0 || geo[i] > geo[far])) far = i;
    if (far >= 0) add('beholder-lair', far, names.take((t) => pick(BEHOLDER, 10, t, NS ^ 23), 5), `The far end of the network's longest passage - a dead end ${geo[far]} cells of tunnel from ${sites[0]?.name ?? 'anywhere'}, where nothing comes by chance.`);
  }
  // surface passages at the edges, sinkholes spread out (RR5: where the surface connects)
  const ways = s > 0 ? 1 + Math.round(s * 4) : 0;
  if (ways > 0) {
    const passages = Math.ceil(ways / 2);
    const band = Math.max(3, Math.round(Math.min(gw, gh) * 0.12));
    const spread = (cell: number) => {
      let d = Infinity;
      const x = cell % gw;
      const y = (cell / gw) | 0;
      for (const st of sites) {
        const dx = (st.cell % gw) - x;
        const dy = ((st.cell / gw) | 0) - y;
        const v = dx * dx + dy * dy;
        if (v < d) d = v;
      }
      return d;
    };
    const choose = (edgeOnly: boolean): number => {
      let best = -1;
      let bd = -1;
      for (let i = 0; i < n; i++) {
        if (!open[i] || lake[i]) continue;
        const x = i % gw;
        const y = (i / gw) | 0;
        if (edgeOnly && x >= band && y >= band && x < gw - band && y < gh - band) continue;
        const d = sites.length ? spread(i) : sq(x - gw / 2) + sq(y - gh / 2);
        const jitter = rnd(x, y, seed ^ 0x9e1) * 0.5;
        if (d + jitter > bd) {
          bd = d + jitter;
          best = i;
        }
      }
      return best;
    };
    for (let k = 0; k < ways; k++) {
      const edge = k < passages;
      let cell = choose(edge);
      if (cell < 0 && edge) cell = choose(false);
      if (cell < 0) break;
      const x = cell % gw;
      const y = (cell / gw) | 0;
      if (edge) {
        const dN = y;
        const dS = gh - 1 - y;
        const dW = x;
        const dE = gw - 1 - x;
        const m = Math.min(dN, dS, dW, dE);
        const side = m === dN ? 'north' : m === dS ? 'south' : m === dW ? 'west' : 'east';
        add('surface-passage', cell, names.take((t) => `The ${pick(PASSAGE, 11 + k, t, NS ^ 29)} ${pick(PASSAGE_NOUN, 12 + k, t, NS ^ 29)}`, 6 + k), `A passage climbs to the surface near the map's ${side} edge - one of the ways the world above connects to the deeps.`);
      } else {
        add('sinkhole', cell, names.take((t) => `${pick(SINKHOLE, 13 + k, t, NS ^ 31)} Sinkhole`, 6 + k), 'A sinkhole opens to the surface here, far from every other way up - rain, roots and the odd lost traveller fall in.');
      }
    }
  }

  let floor = 0;
  for (let i = 0; i < n; i++) floor += open[i];
  return {
    settings,
    width,
    height,
    w: gw,
    h: gh,
    sx,
    sy,
    open,
    lake,
    chamberOf,
    chambers,
    lakes,
    forests,
    sites,
    tunnels: tunnelLines,
    stats: { chambers: Cn, tunnels: tunnelLines.length, lakes: lakes.length, forests: forests.length, sites: sites.length, floorPct: Math.round((floor / n) * 1000) / 10 },
  };
}

// ------------------------------------------------------------------------------ connectivity (tests)

/** Number of 4-connected pieces of floor. */
export function underdarkPieces(r: Pick<UnderdarkResult, 'open' | 'w' | 'h'>): number {
  const { open, w, h } = r;
  const n = w * h;
  const seen = new Uint8Array(n);
  const q = new Int32Array(n);
  let pieces = 0;
  for (let s = 0; s < n; s++) {
    if (!open[s] || seen[s]) continue;
    pieces++;
    let qh = 0;
    let qt = 0;
    q[qt++] = s;
    seen[s] = 1;
    while (qh < qt) {
      const i = q[qh++];
      const x = i % w;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i + w < n ? i + w : -1];
      for (const j of nb)
        if (j >= 0 && open[j] && !seen[j]) {
          seen[j] = 1;
          q[qt++] = j;
        }
    }
  }
  return pieces;
}

// ------------------------------------------------------------------------------ masks

export interface UnderdarkMaskGeometry {
  width: number;
  height: number;
  /** Mask px per image px. */
  scale: number;
  tileSize: number;
}

const blurCache = new WeakMap<Uint8Array, Float32Array>();

function blurred(src: Uint8Array, w: number, h: number): Float32Array {
  let f = blurCache.get(src);
  if (f) return f;
  f = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let j = -1; j <= 1; j++)
        for (let i = -1; i <= 1; i++) {
          const xx = x + i < 0 ? 0 : x + i >= w ? w - 1 : x + i;
          const yy = y + j < 0 ? 0 : y + j >= h ? h - 1 : y + j;
          s += src[yy * w + xx];
        }
      f[y * w + x] = s / 9;
    }
  blurCache.set(src, f);
  return f;
}

/** Every tile key of a mask over the map. */
export function underdarkTileKeys(g: UnderdarkMaskGeometry): number[] {
  const keys: number[] = [];
  const tx = Math.ceil(Math.ceil(g.width * g.scale) / g.tileSize);
  const ty = Math.ceil(Math.ceil(g.height * g.scale) / g.tileSize);
  for (let y = 0; y < ty; y++) for (let x = 0; x < tx; x++) keys.push(tileKey(x, y));
  return keys;
}

/** One R8 mask tile of the floor ('land') or the lakes ('lake'), or null when empty. Each pixel
 * is computed from its whole-map position only (bilinear over the blurred grid + fine noise), so
 * tile splits are byte-identical. */
export function underdarkMaskTile(r: UnderdarkResult, field: 'land' | 'lake', g: UnderdarkMaskGeometry, key: number): Uint8Array | null {
  const ts = g.tileSize;
  const tx = key % 65536;
  const ty = Math.floor(key / 65536);
  const maskW = Math.ceil(g.width * g.scale);
  const maskH = Math.ceil(g.height * g.scale);
  const f = blurred(field === 'land' ? r.open : r.lake, r.w, r.h);
  const cellMask = Math.max(0.5, r.sx * g.scale);
  const k = cellMask * 320;
  const nCell = r.sx * 0.9;
  const seed = r.settings.seed ^ (field === 'land' ? 0x11f0 : 0x22e0);
  const t = new Uint8Array(ts * ts);
  let any = false;
  for (let y = 0; y < ts; y++) {
    const my = ty * ts + y;
    if (my >= maskH) break;
    const iy = (my + 0.5) / g.scale;
    let gy = iy / r.sy - 0.5;
    if (gy < 0) gy = 0;
    if (gy > r.h - 1) gy = r.h - 1;
    const y0 = Math.floor(gy);
    const y1 = y0 + 1 < r.h ? y0 + 1 : y0;
    const fy = gy - y0;
    for (let x = 0; x < ts; x++) {
      const mx = tx * ts + x;
      if (mx >= maskW) break;
      const ix = (mx + 0.5) / g.scale;
      let gx = ix / r.sx - 0.5;
      if (gx < 0) gx = 0;
      if (gx > r.w - 1) gx = r.w - 1;
      const x0 = Math.floor(gx);
      const x1 = x0 + 1 < r.w ? x0 + 1 : x0;
      const fx = gx - x0;
      const a = f[y0 * r.w + x0];
      const b = f[y0 * r.w + x1];
      const c = f[y1 * r.w + x0];
      const d = f[y1 * r.w + x1];
      let v = a + (b - a) * fx + (c + (d - c) * fx - (a + (b - a) * fx)) * fy;
      if (v <= 0 || v >= 1) {
        // far from any edge: no noise needed
        const o = v <= 0 ? 0 : 255;
        t[y * ts + x] = o;
        if (o) any = true;
        continue;
      }
      v += valueNoise(ix, iy, nCell, seed) * 0.16 + valueNoise(ix, iy, nCell * 0.3, seed ^ 0x5a5a) * 0.06;
      const s = 128 + (v - 0.5) * k;
      const o = s <= 0 ? 0 : s >= 255 ? 255 : Math.round(s);
      t[y * ts + x] = o;
      if (o) any = true;
    }
  }
  return any ? t : null;
}

// ------------------------------------------------------------------------------ record / summary

/** What the writer keeps in the Sites layer's `params.underdark`. */
export interface UnderdarkRecord {
  settings: UnderdarkSettings;
  sites: Array<{ kind: UnderdarkSiteKind; name: string; x: number; y: number; why: string; pinId?: string }>;
  stats: UnderdarkStats;
  chambers?: Array<{ name: string; x: number; y: number; lake?: boolean; fungus?: boolean }>;
}

export function underdarkSummary(r: Pick<UnderdarkResult, 'stats'> | Pick<UnderdarkRecord, 'stats'>): string {
  const s = r.stats;
  const parts = [`${s.chambers} chamber${s.chambers === 1 ? '' : 's'}`, `${s.tunnels} tunnel${s.tunnels === 1 ? '' : 's'}`];
  if (s.lakes) parts.push(`${s.lakes} lake${s.lakes === 1 ? '' : 's'}`);
  if (s.forests) parts.push(`${s.forests} fungus forest${s.forests === 1 ? '' : 's'}`);
  if (s.sites) parts.push(`${s.sites} site${s.sites === 1 ? '' : 's'}`);
  return `${parts.join(', ')} (${s.floorPct}% floor)`;
}

/** A stable digest of a result (the golden). */
export function underdarkFingerprint(r: UnderdarkResult): string {
  let h = 2166136261;
  const eat = (v: number) => {
    h = Math.imul(h ^ (v & 255), 16777619);
  };
  for (let i = 0; i < r.open.length; i++) eat(r.open[i] | (r.lake[i] << 1));
  const text = JSON.stringify({ c: r.chambers, l: r.lakes, f: r.forests, s: r.sites, t: r.tunnels, st: r.stats });
  for (let i = 0; i < text.length; i++) eat(text.charCodeAt(i));
  return (h >>> 0).toString(16).padStart(8, '0');
}
