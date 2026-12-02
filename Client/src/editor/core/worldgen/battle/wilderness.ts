/** Plan 12 S13: an outdoor battle map - a clearing, a road ambush, a river crossing, a ruin or a
 * camp - in one of six biomes (contract: ./types.ts). PURE and seeded: integer hashes only
 * (`hash3`), polynomial trig (`sinT` / `cosT`), so the same settings always give the same map
 * (golden in wilderness.test.ts - changing the rules changes every generated clearing).
 *
 * Units are 5 ft squares; the map is widthSq x heightSq. The scene is laid first and registers
 * KEEP-OUT shapes (the open centre, the road, the river, the ruin, the tents); trees, undergrowth
 * and rocks are then scattered on a jittered grid with hashed thinning and never land in one.
 * Trees are cover, not walls - only a ruin has real walls (sight blockers). The grid cell grows
 * with the map so a 100 x 100 map stays under ~400 props. */
import { hash3 } from '../../atlas/childDetail';
import { cosT, sinT } from '../../props/math';
import { mergeWalls } from '../city/interior';
import { BIOME_LABELS, normalizeWildernessSettings, SCENE_LABELS } from './settings';
import { emptyFloor, type BattleArea, type BattleLayout, type BattleNote, type BattleProp, type WildernessBiome, type WildernessSettings } from './types';

const r2 = (v: number) => Math.round(v * 100) / 100;
const clampN = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

interface BiomeInfo {
  material: string;
  colour: string;
  /** Tree kinds with cumulative weights (0..1). */
  trees: [string, number][];
  undergrowth: string[];
  /** Tree cover multiplier. */
  density: number;
  /** Ground variation patches. */
  patches: [string, string][];
  note: { kind: BattleNote['kind']; text: string };
  /** Material of a clearing / camp floor. */
  open: string;
}

const BIOMES: Record<WildernessBiome, BiomeInfo> = {
  temperate: {
    material: 'grass', colour: '#5f7d3a', trees: [['tree-broadleaf', 0.8], ['tree-conifer', 1]], undergrowth: ['bush', 'shrub', 'leaf-litter'], density: 0.85,
    patches: [['dry-grass', '#8a8a4a'], ['dirt', '#7a6045']], note: { kind: 'feature', text: 'Fallen log - half cover' }, open: 'grass',
  },
  conifer: {
    material: 'forest-floor', colour: '#4a3f2a', trees: [['tree-conifer', 1]], undergrowth: ['fern', 'bush'], density: 0.9,
    patches: [['grass', '#5f7d3a'], ['rock', '#6d6a64']], note: { kind: 'hazard', text: 'Steep slope - difficult terrain' }, open: 'grass',
  },
  jungle: {
    material: 'grass', colour: '#3f6a2c', trees: [['tree-broadleaf', 0.7], ['tree-palm', 1]], undergrowth: ['fern', 'shrub', 'bush'], density: 1.05,
    patches: [['forest-floor', '#4a3f2a'], ['mud', '#5a4a34']], note: { kind: 'hazard', text: 'Strangling vines - DC 12 Strength or restrained' }, open: 'forest-floor',
  },
  desert: {
    material: 'sand', colour: '#d8c08a', trees: [['tree-palm', 1]], undergrowth: ['bush'], density: 0.22,
    patches: [['dirt', '#a8865a'], ['rock', '#9a8a70']], note: { kind: 'hazard', text: 'Quicksand - DC 13 Strength save or sink' }, open: 'dry-grass',
  },
  swamp: {
    material: 'swamp', colour: '#4b5a3a', trees: [['tree-dead', 0.6], ['tree-broadleaf', 1]], undergrowth: ['fern', 'mushrooms', 'fern'], density: 0.6,
    patches: [['mud', '#5a4a34'], ['water', '#3d5a4a']], note: { kind: 'hazard', text: 'Sinking mud - difficult terrain' }, open: 'mud',
  },
  snow: {
    material: 'snow', colour: '#e8eef2', trees: [['tree-conifer', 0.85], ['tree-dead', 1]], undergrowth: ['bush'], density: 0.7,
    patches: [['ice', '#bcd8e6'], ['rock', '#7a7a80']], note: { kind: 'hazard', text: 'Thin ice - breaks under a heavy step' }, open: 'snow',
  },
};

const ROAD_COLOUR = '#8a6f4e';
const RAIL_COLOUR = '#5a3b22';

type Keep =
  | { k: 'poly'; pts: number[]; pad: number }
  | { k: 'line'; pts: number[]; r: number }
  | { k: 'rect'; x0: number; y0: number; x1: number; y1: number }
  | { k: 'disc'; x: number; y: number; r: number };

function distSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const L = dx * dx + dy * dy;
  let t = L > 0 ? ((px - ax) * dx + (py - ay) * dy) / L : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = ax + t * dx - px;
  const ey = ay + t * dy - py;
  return Math.sqrt(ex * ex + ey * ey);
}

function distLine(px: number, py: number, pts: number[], closed: boolean): number {
  let d = Infinity;
  const n = pts.length / 2;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % n;
    d = Math.min(d, distSeg(px, py, pts[2 * i], pts[2 * i + 1], pts[2 * j], pts[2 * j + 1]));
  }
  return d;
}

function inPoly(px: number, py: number, pts: number[]): boolean {
  let inside = false;
  const n = pts.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[2 * i];
    const yi = pts[2 * i + 1];
    const xj = pts[2 * j];
    const yj = pts[2 * j + 1];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function blockedBy(ks: Keep[], x: number, y: number, extra: number): boolean {
  for (const k of ks) {
    if (k.k === 'rect') {
      if (x > k.x0 - extra && x < k.x1 + extra && y > k.y0 - extra && y < k.y1 + extra) return true;
    } else if (k.k === 'disc') {
      const dx = x - k.x;
      const dy = y - k.y;
      if (dx * dx + dy * dy < (k.r + extra) * (k.r + extra)) return true;
    } else if (k.k === 'line') {
      if (distLine(x, y, k.pts, false) < k.r + extra) return true;
    } else if (inPoly(x, y, k.pts) || distLine(x, y, k.pts, true) < k.pad + extra) return true;
  }
  return false;
}

/** Interpolate a polyline's coordinate `c` (0 = x, 1 = y) at the other coordinate's value v. */
function along(pts: number[], c: 0 | 1, v: number): number {
  const o = 1 - c;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const a = pts[i + o];
    const b = pts[i + 2 + o];
    if ((v >= a && v <= b) || (v >= b && v <= a)) {
      const t = b === a ? 0 : (v - a) / (b - a);
      return pts[i + c] + t * (pts[i + 2 + c] - pts[i + c]);
    }
  }
  return pts[c];
}

export function buildWilderness(input: WildernessSettings): BattleLayout {
  const s = normalizeWildernessSettings(input);
  const W = s.widthSq;
  const H = s.heightSq;
  const seed = s.seed | 0;
  const hs = (a: number, b: number, salt: number) => hash3(a, b, (seed ^ Math.imul(salt, 0x5bd1e995)) | 0);
  const u = (a: number, b: number, salt: number) => hs(a, b, salt) / 4294967296;
  const bi = BIOMES[s.biome];
  const f = emptyFloor('f1', 'Ground');
  const keep: Keep[] = [];
  const props: BattleProp[] = [];
  const cx = W / 2;
  const cy = H / 2;
  const inMap = (x: number, y: number, pad: number) => x >= pad && x <= W - pad && y >= pad && y <= H - pad;
  const clampX = (x: number) => r2(clampN(x, 0.5, W - 0.5));
  const clampY = (y: number) => r2(clampN(y, 0.5, H - 0.5));
  const blob = (bx: number, by: number, rx: number, ry: number, n: number, jitter: number, salt: number) => {
    const pts: number[] = [];
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const k = 1 + jitter * (u(i, n, salt) * 2 - 1);
      pts.push(clampX(bx + rx * k * cosT(t)), clampY(by + ry * k * sinT(t)));
    }
    return pts;
  };
  /** A wobbly line across the map along x (horizontal) or y, at `pos` on the other axis. */
  const crossing = (horizontal: boolean, pos: number, amp: number, salt: number) => {
    const len = horizontal ? W : H;
    const other = horizontal ? H : W;
    const k = Math.max(4, Math.round(len / 5));
    const pts: number[] = [];
    for (let i = 0; i <= k; i++) {
      const a = (len * i) / k;
      const edge = i === 0 || i === k ? 0.5 : 1;
      const b = clampN(pos + amp * edge * (u(i, k, salt) * 2 - 1), 2, other - 2);
      if (horizontal) pts.push(r2(a), r2(b));
      else pts.push(r2(b), r2(a));
    }
    return pts;
  };
  const notes: BattleNote[] = f.notes;

  // --- Ground patches (variation; swamp pools are water and keep trees out).
  const nPatch = clampN(Math.round((W * H) / 250), 2, 8);
  for (let i = 0; i < nPatch; i++) {
    const [mat, col] = bi.patches[hs(i, 1, 0x31) % bi.patches.length];
    const w = r2(2 + u(i, 2, 0x31) * Math.min(8, W / 4));
    const h = r2(2 + u(i, 3, 0x31) * Math.min(8, H / 4));
    const x = r2(u(i, 4, 0x31) * (W - w));
    const y = r2(u(i, 5, 0x31) * (H - h));
    f.areas.push({ ref: `patch${i + 1}`, shape: 'ellipse', x, y, w, h, material: mat, colour: col, opacity: 0.6, z: 0 });
    if (mat === 'water') keep.push({ k: 'disc', x: x + w / 2, y: y + h / 2, r: Math.max(w, h) / 2 });
  }

  // --- Scene.
  let ringBoost: ((x: number, y: number) => number) | null = null;
  let label: string | null = null;
  switch (s.scene) {
    case 'clearing': {
      const rx = Math.max(3, W * 0.28);
      const ry = Math.max(3, H * 0.28);
      const pts = blob(cx, cy, rx, ry, 14, 0.22, 0x41);
      f.areas.push({ ref: 'clearing', name: 'Clearing', shape: 'polygon', points: pts, material: bi.open, colour: '#6f8a44', opacity: 0.85, z: 1 });
      keep.push({ k: 'poly', pts, pad: 0.3 });
      if (s.biome === 'desert') {
        // An oasis: a pool in the open ground, palms round it.
        const pw = Math.max(2, Math.round(rx * 0.6));
        const ph = Math.max(2, Math.round(ry * 0.6));
        f.areas.push({ ref: 'oasis', name: 'Oasis', shape: 'ellipse', x: r2(cx - pw / 2), y: r2(cy - ph / 2), w: pw, h: ph, material: 'water', colour: '#3d6f8a', z: 2 });
        notes.push({ kind: 'feature', x: r2(cx), y: r2(cy), text: 'Oasis - fresh water' });
      } else {
        notes.push({ kind: 'feature', x: r2(cx), y: r2(cy), text: 'Open clearing - no cover' });
      }
      ringBoost = (x, y) => {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        const rho = Math.sqrt(dx * dx + dy * dy);
        return rho >= 1 && rho <= 1.6 ? 1.8 : 1;
      };
      break;
    }
    case 'road': {
      const horizontal = W >= H;
      const pts = crossing(horizontal, horizontal ? cy : cx, Math.min(3, (horizontal ? H : W) * 0.15), 0x42);
      const width = W * H > 2500 ? 3 : 2;
      f.paths.push({ points: pts, style: 'road', widthSq: width, colour: ROAD_COLOUR });
      keep.push({ k: 'line', pts, r: width / 2 + 0.6 });
      // Two ambush spots, either side of the road: boulders and a fallen log.
      for (let i = 0; i < 2; i++) {
        const t = i === 0 ? 0.3 : 0.7;
        const a = (horizontal ? W : H) * t;
        const onRoad = horizontal ? along(pts, 1, a) : along(pts, 0, a);
        const side = (hs(i, 7, 0x43) & 1) === 0 ? -1 : 1;
        const off = side * (width / 2 + 2);
        const x = r2(horizontal ? a : onRoad + off);
        const y = r2(horizontal ? onRoad + off : a);
        if (i === 0) {
          props.push({ prop: 'rock-cluster', seed: 1 + (hs(i, 8, 0x43) % 8), x, y, sizeSq: 2 });
          notes.push({ kind: 'feature', x, y, text: 'Ambush - half cover behind the boulders' });
        } else {
          props.push({ prop: 'tree-dead', seed: 1 + (hs(i, 8, 0x43) % 8), x, y, sizeSq: 3, rot: horizontal ? 0 : 90 });
          notes.push({ kind: 'feature', x, y, text: 'Ambush - fallen log, half cover' });
        }
        keep.push({ k: 'disc', x, y, r: 1.2 });
      }
      // Cover crowds the verges.
      ringBoost = (x, y) => (distLine(x, y, pts, false) < width / 2 + 4 ? 1.6 : 1);
      break;
    }
    case 'river-crossing': {
      // Frame: a along the crossing (the map's long side), b along the river.
      const horizontal = W >= H;
      const LA = horizontal ? W : H;
      const LB = horizontal ? H : W;
      const P = (a: number, b: number): [number, number] => (horizontal ? [r2(a), r2(b)] : [r2(b), r2(a)]);
      const rw = 3 + (hs(0, 0, 0x44) % 4);
      const k = Math.max(4, Math.round(LB / 4));
      const centre: number[] = [];
      for (let i = 0; i <= k; i++) centre.push(LA / 2 + Math.min(3, LA * 0.08) * (u(i, k, 0x45) * 2 - 1), (LB * i) / k);
      const bank = (extra: number) => {
        const left: number[] = [];
        const right: number[] = [];
        for (let i = 0; i <= k; i++) {
          const half = rw / 2 + extra + 0.5 * (u(i, k, 0x46) - 0.5);
          left.push(...P(centre[2 * i] - half, centre[2 * i + 1]));
          right.push(...P(centre[2 * i] + half, centre[2 * i + 1]));
        }
        const out = [...left];
        for (let i = k; i >= 0; i--) out.push(right[2 * i], right[2 * i + 1]);
        return out;
      };
      f.areas.push({ ref: 'banks', name: 'River bank', shape: 'polygon', points: bank(0.9), material: 'mud', colour: '#5a4a34', opacity: 0.8, z: 1 });
      f.areas.push({ ref: 'river', name: 'River', shape: 'polygon', points: bank(0), material: 'water', colour: '#3d6f8a', z: 2 });
      const centrePts: number[] = [];
      for (let i = 0; i <= k; i++) centrePts.push(...P(centre[2 * i], centre[2 * i + 1]));
      keep.push({ k: 'line', pts: centrePts, r: rw / 2 + 1 });
      // The crossing, mid-river.
      const bMid = Math.round(LB / 2);
      const aRiver = along(centre, 0, bMid);
      const a0 = Math.max(0, Math.round(aRiver - rw / 2 - 1.5));
      const a1 = Math.min(LA, Math.round(aRiver + rw / 2 + 1.5));
      const bridge = (hs(1, 1, 0x47) & 1) === 0;
      const rect = (ref: string, name: string, aa: number, bb: number, la: number, lb: number, material: string, colour: string, opacity?: number): BattleArea => {
        const [x, y] = P(aa, bb);
        const [w, h] = horizontal ? [la, lb] : [lb, la];
        return { ref, name, shape: 'rect', x, y, w: r2(w), h: r2(h), material, colour, ...(opacity !== undefined ? { opacity } : {}), z: 3 };
      };
      if (bridge) {
        f.areas.push(rect('bridge', 'Wooden bridge', a0, bMid - 1, a1 - a0, 2, 'planks', '#8a6a44'));
        for (const b of [bMid - 1, bMid + 1]) f.paths.push({ points: [...P(a0, b), ...P(a1, b)], style: 'solid', widthSq: 0.15, colour: RAIL_COLOUR, sharp: true, overObjects: true });
        const [nx, ny] = P(aRiver, bMid);
        notes.push({ kind: 'feature', x: nx, y: ny, text: 'Wooden bridge - two abreast' });
      } else {
        f.areas.push(rect('ford', 'Ford', a0, bMid - 1.5, a1 - a0, 3, 'sand', '#b8a27a', 0.7));
        for (let i = 0; i < 3; i++) {
          const [x, y] = P(aRiver - rw / 2 + ((i + 0.5) * rw) / 3, bMid + (u(i, 2, 0x48) - 0.5));
          props.push({ prop: 'rock-cluster', seed: 1 + (hs(i, 3, 0x48) % 8), x, y, sizeSq: 0.8 });
        }
        const [nx, ny] = P(aRiver, bMid);
        notes.push({ kind: 'feature', x: nx, y: ny, text: 'Ford - knee-deep, difficult terrain' });
      }
      const [hx, hy] = P(aRiver, Math.max(1.5, LB * 0.2));
      notes.push({ kind: 'hazard', x: hx, y: hy, text: 'Strong current - DC 12 Athletics to swim' });
      // The track to the crossing from both edges.
      for (const [from, to] of [[0, a0], [a1, LA]]) {
        if (to - from < 1) continue;
        const pts = [...P(from, bMid), ...P(to, bMid)];
        f.paths.push({ points: pts, style: 'road', widthSq: 2, colour: ROAD_COLOUR });
        keep.push({ k: 'line', pts, r: 1.6 });
      }
      const [lx, ly] = P(aRiver, Math.max(1, LB * 0.12));
      label = 'River';
      f.labels.push({ text: label, x: lx, y: ly, size: 'room' });
      break;
    }
    case 'ruin': {
      const fw = clampN(Math.round(W * 0.4), 6, 24);
      const fh = clampN(Math.round(H * 0.4), 6, 20);
      const fx = clampN(Math.floor((W - fw) / 2) + ((hs(0, 1, 0x51) % 5) - 2), 2, W - fw - 2);
      const fy = clampN(Math.floor((H - fh) / 2) + ((hs(0, 2, 0x51) % 5) - 2), 2, H - fh - 2);
      f.areas.push({ ref: 'ruin-floor', name: 'Ruin', shape: 'rect', x: fx, y: fy, w: fw, h: fh, material: 'flagstone', colour: '#8a8378', opacity: 0.75, z: 1 });
      keep.push({ k: 'rect', x0: fx - 1, y0: fy - 1, x1: fx + fw + 1, y1: fy + fh + 1 });
      // The toppled tower stands on one corner of the ruin.
      const corner = hs(0, 3, 0x52) % 4;
      const tx = corner === 0 || corner === 3 ? fx : fx + fw;
      const ty = corner < 2 ? fy : fy + fh;
      const R = fw >= 10 && fh >= 10 ? 3 : 2.5;
      const inTower = (x: number, y: number) => (x - tx) * (x - tx) + (y - ty) * (y - ty) < R * R;
      // Perimeter + one partition as unit edges; gaps (breaches) and crumbled single edges cut out.
      const edges = new Set<string>();
      const perim: string[] = [];
      for (let x = fx; x < fx + fw; x++) perim.push(`h${x},${fy}`);
      for (let y = fy; y < fy + fh; y++) perim.push(`v${fx + fw},${y}`);
      for (let x = fx + fw - 1; x >= fx; x--) perim.push(`h${x},${fy + fh}`);
      for (let y = fy + fh - 1; y >= fy; y--) perim.push(`v${fx},${y}`);
      const P = perim.length;
      const cut = new Set<number>();
      const gaps = 3 + (hs(1, 1, 0x53) % 3);
      const gapAt: number[] = [];
      for (let g = 0; g < gaps; g++) {
        const start = Math.floor(((g + u(g, 1, 0x53) * 0.6) * P) / gaps);
        const len = 1 + (hs(g, 2, 0x53) % 3);
        for (let i = 0; i < len; i++) cut.add((start + i) % P);
        gapAt.push((start + Math.floor(len / 2)) % P);
      }
      perim.forEach((e, i) => {
        if (!cut.has(i) && u(i, 9, 0x54) > 0.07) edges.add(e);
      });
      const px = fx + clampN(Math.round(fw * (0.35 + 0.3 * u(2, 2, 0x55))), 3, fw - 3);
      const pGap = fy + 1 + (hs(2, 3, 0x55) % Math.max(1, fh - 3));
      for (let y = fy; y < fy + fh; y++) if (y !== pGap && y !== pGap + 1) edges.add(`v${px},${y}`);
      // The tower takes the ruin's corner: drop the grid edges inside its circle.
      for (const e of [...edges]) {
        const [a, b] = e.slice(1).split(',').map(Number);
        const mx = e[0] === 'h' ? a + 0.5 : a;
        const my = e[0] === 'h' ? b : b + 0.5;
        if (inTower(mx, my)) edges.delete(e);
      }
      f.walls.push(...mergeWalls(edges, { x: 0, y: 0, w: W, h: H }));
      // Tower wall: 12-sided, broken on the side it fell towards (away from the ruin's centre).
      const fallX = tx === fx ? -1 : 1;
      const fallY = ty === fy ? -1 : 1;
      const fallT = fallX > 0 ? (fallY > 0 ? 0.125 : 0.875) : fallY > 0 ? 0.375 : 0.625;
      const segs = 12;
      let run: number[] = [];
      const flush = () => {
        if (run.length >= 4) f.walls.push(run);
        run = [];
      };
      for (let i = 0; i <= segs; i++) {
        const t = i / segs;
        let dt = t - fallT;
        dt -= Math.floor(dt + 0.5);
        const broken = Math.abs(dt) < 0.13 && i < segs;
        const bx = r2(tx + R * cosT(t));
        const by = r2(ty + R * sinT(t));
        if (inMap(bx, by, 0)) run.push(bx, by);
        else flush();
        if (broken) flush();
      }
      flush();
      f.areas.push({ ref: 'tower-floor', name: 'Tower', shape: 'polygon', points: blob(tx, ty, R, R, 12, 0, 0x5a), material: 'flagstone', colour: '#7d776c', opacity: 0.8, z: 2 });
      keep.push({ k: 'disc', x: tx, y: ty, r: R + 0.8 });
      // Its rubble, in a line where it fell.
      const dir = 0.7071;
      const line: number[] = [tx, ty];
      for (let i = 0; i < 4; i++) {
        const d = R + 0.8 + i * 1.5;
        const x = r2(tx + fallX * dir * d);
        const y = r2(ty + fallY * dir * d);
        if (!inMap(x, y, 0.8)) break;
        props.push({ prop: 'rubble', seed: 1 + (hs(i, 1, 0x56) % 8), x, y, sizeSq: 2 - i * 0.2, rot: hs(i, 2, 0x56) % 360 });
        line.push(x, y);
      }
      if (line.length >= 4) keep.push({ k: 'line', pts: line, r: 1.2 });
      notes.push({ kind: 'feature', x: r2(clampN(tx + fallX * (R + 1.5) * dir, 0.5, W - 0.5)), y: r2(clampN(ty + fallY * (R + 1.5) * dir, 0.5, H - 0.5)), text: 'Toppled tower - rubble is difficult terrain' });
      // Rubble at the breaches, cracks on the floor.
      const perimPoint = (i: number): [number, number] => {
        const e = perim[i];
        const [a, b] = e.slice(1).split(',').map(Number);
        return e[0] === 'h' ? [a + 0.5, b] : [a, b + 0.5];
      };
      gapAt.forEach((i, g) => {
        const [x, y] = perimPoint(i);
        const ox = x <= fx ? -0.7 : x >= fx + fw ? 0.7 : 0;
        const oy = y <= fy ? -0.7 : y >= fy + fh ? 0.7 : 0;
        if (!inTower(x, y)) props.push({ prop: 'rubble', seed: 1 + (hs(g, 4, 0x57) % 8), x: r2(x + ox), y: r2(y + oy), sizeSq: 1.5, rot: hs(g, 5, 0x57) % 360 });
      });
      const nCracks = 1 + (hs(3, 3, 0x58) % 2);
      for (let i = 0; i < nCracks; i++) {
        props.push({ prop: 'cracks', seed: 1 + (hs(i, 6, 0x58) % 8), x: r2(fx + 1.5 + u(i, 7, 0x58) * (fw - 3)), y: r2(fy + 1.5 + u(i, 8, 0x58) * (fh - 3)), sizeSq: 2, rot: hs(i, 9, 0x58) % 360 });
      }
      const [wx, wy] = perimPoint(gapAt[0] === 0 ? Math.floor(P / 2) : 0);
      notes.push({ kind: 'hazard', x: r2(wx), y: r2(wy), text: 'Unstable wall - collapses on a 1 in 6' });
      const names = ['Ruined chapel', 'Old watchtower', 'Fallen manor', 'Broken shrine'];
      label = names[hs(4, 4, 0x59) % names.length];
      f.labels.push({ text: label, x: r2(fx + fw / 2), y: r2(fy + fh / 2), size: 'room' });
      break;
    }
    case 'camp': {
      const n = 3 + (hs(0, 1, 0x61) % 3);
      const R = Math.max(2.5, 1 + n * 0.75);
      const rx = Math.min(Math.max(R + 3, Math.min(W, H) * 0.28), W / 2 - 0.5);
      const ry = Math.min(Math.max(R + 3, Math.min(W, H) * 0.28), H / 2 - 0.5);
      const pts = blob(cx, cy, rx, ry, 12, 0.15, 0x62);
      f.areas.push({ ref: 'camp', name: 'Camp', shape: 'polygon', points: pts, material: s.biome === 'snow' ? 'snow' : 'dirt', colour: '#7a6045', opacity: 0.85, z: 1 });
      keep.push({ k: 'poly', pts, pad: 0.3 });
      f.areas.push({ ref: 'campfire', name: 'Campfire', shape: 'ellipse', x: r2(cx - 0.5), y: r2(cy - 0.5), w: 1, h: 1, material: 'rock', colour: '#55504a', z: 3 });
      f.lights.push({ x: r2(cx), y: r2(cy), kind: 'campfire' });
      notes.push({ kind: 'feature', x: r2(cx), y: r2(cy + 0.5), text: 'Campfire - bright light 20 ft' });
      const tentCols = ['#b59a6a', '#8f7a55', '#a35b3c', '#6b7a4f'];
      const t0 = u(0, 2, 0x63);
      for (let i = 0; i < n; i++) {
        const t = t0 + i / n;
        const tw = 2 + (hs(i, 3, 0x63) % 2);
        const th = 3 - (hs(i, 3, 0x63) % 2);
        const x = clampN(Math.round(cx + R * 1.25 * cosT(t) - tw / 2), 0, W - tw);
        const y = clampN(Math.round(cy + R * sinT(t) - th / 2), 0, H - th);
        f.areas.push({ ref: `tent${i + 1}`, name: 'Tent', shape: 'rect', x, y, w: tw, h: th, material: null, colour: tentCols[hs(i, 4, 0x63) % tentCols.length], z: 4, border: { style: 'solid', colour: '#4a3a28', widthSq: 0.1 } });
        // A bedroll between each tent and the fire.
        const bt = t + 0.5 / n;
        f.areas.push({ ref: `bedroll${i + 1}`, name: 'Bedroll', shape: 'rect', x: r2(cx + R * 0.6 * cosT(bt) - 0.4), y: r2(cy + R * 0.6 * sinT(bt) - 0.9), w: 0.8, h: 1.8, material: null, colour: '#7a5a3a', z: 3 });
      }
      const st = t0 + 0.5 / n + 0.5;
      notes.push({ kind: 'feature', x: clampX(cx + (rx + 0.5) * cosT(st)), y: clampY(cy + (ry + 0.5) * sinT(st)), text: 'Sentry post' });
      break;
    }
  }

  // --- The biome's note on a free spot.
  for (let k = 0; k < 24; k++) {
    const x = r2(2 + u(k, 1, 0x71) * (W - 4));
    const y = r2(2 + u(k, 2, 0x71) * (H - 4));
    if (blockedBy(keep, x, y, 1)) continue;
    notes.push({ kind: bi.note.kind, x, y, text: bi.note.text });
    if (s.biome === 'temperate') props.push({ prop: 'tree-dead', seed: 1 + (hs(k, 3, 0x71) % 8), x, y, sizeSq: 3, rot: 90 });
    keep.push({ k: 'disc', x, y, r: 1.5 });
    break;
  }

  // --- Rocks on a coarse jittered grid first, then trees and undergrowth on a finer one that
  // keeps clear of them (a boulder under a canopy reads as clutter).
  const c = Math.max(2, Math.ceil(Math.sqrt((W * H) / 240)));
  const rocks: BattleProp[] = [];
  const rc = 2 * c;
  const rockP = s.rocks * (s.biome === 'desert' || s.biome === 'snow' ? 0.8 : 0.6);
  const rockKeep: Keep[] = [];
  for (let gy = 0; gy < Math.ceil(H / rc); gy++) {
    for (let gx = 0; gx < Math.ceil(W / rc); gx++) {
      const x = r2((gx + 0.5 + (u(gx, gy, 0x91) - 0.5) * 0.7) * rc);
      const y = r2((gy + 0.5 + (u(gx, gy, 0x92) - 0.5) * 0.7) * rc);
      if (!inMap(x, y, 1) || u(gx, gy, 0x93) >= rockP || blockedBy(keep, x, y, 0.8)) continue;
      const size = r2(1.5 + (hs(gx, gy, 0x94) % 4) * 0.5);
      rocks.push({ prop: 'rock-cluster', seed: 1 + (hs(gx, gy, 0x95) % 8), x, y, sizeSq: size, rot: hs(gx, gy, 0x96) % 360 });
      rockKeep.push({ k: 'disc', x, y, r: size * 0.4 });
    }
  }
  const gw = Math.ceil(W / c);
  const gh = Math.ceil(H / c);
  const dens = s.trees * bi.density;
  const trees: BattleProp[] = [];
  const under: BattleProp[] = [];
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const x = r2((gx + 0.5 + (u(gx, gy, 0x81) - 0.5) * 0.6) * c);
      const y = r2((gy + 0.5 + (u(gx, gy, 0x82) - 0.5) * 0.6) * c);
      const boost = ringBoost ? ringBoost(x, y) : 1;
      if (inMap(x, y, 0.6) && u(gx, gy, 0x83) < Math.min(0.95, dens * boost) && !blockedBy(keep, x, y, 1) && !blockedBy(rockKeep, x, y, 0.8)) {
        const pick = u(gx, gy, 0x84);
        const kind = (bi.trees.find(([, w]) => pick < w) ?? bi.trees[bi.trees.length - 1])[0];
        const big = kind === 'tree-broadleaf' ? 3.5 : 3;
        trees.push({ prop: kind, seed: 1 + (hs(gx, gy, 0x85) % 8), x, y, sizeSq: r2(Math.min(big, 2 + (hs(gx, gy, 0x86) % 4) * 0.5)), rot: hs(gx, gy, 0x87) % 360 });
      }
      // Undergrowth on the half-offset grid.
      const ux = r2((gx + 1 + (u(gx, gy, 0x88) - 0.5) * 0.6) * c);
      const uy = r2((gy + 1 + (u(gx, gy, 0x89) - 0.5) * 0.6) * c);
      const ub = ringBoost ? ringBoost(ux, uy) : 1;
      if (inMap(ux, uy, 0.5) && u(gx, gy, 0x8a) < Math.min(0.9, s.trees * 0.45 * ub * (s.biome === 'desert' ? 0.3 : 1)) && !blockedBy(keep, ux, uy, 0.4) && !blockedBy(rockKeep, ux, uy, 0.3)) {
        under.push({ prop: bi.undergrowth[hs(gx, gy, 0x8b) % bi.undergrowth.length], seed: 1 + (hs(gx, gy, 0x8c) % 8), x: ux, y: uy, sizeSq: r2(1 + (hs(gx, gy, 0x8d) % 3) * 0.25), rot: hs(gx, gy, 0x8e) % 360 });
      }
    }
  }
  f.props.push(...props, ...rocks, ...under, ...trees);

  const treeCount = trees.length;
  const title = s.scene === 'ruin' && label ? label : SCENE_LABELS[s.scene];
  return {
    kind: 'wilderness',
    settings: s,
    mapW: W,
    mapH: H,
    ground: { material: bi.material, colour: bi.colour },
    floors: [f],
    summary: `${title} · ${BIOME_LABELS[s.biome].toLowerCase()} · ${treeCount} ${treeCount === 1 ? 'tree' : 'trees'}, ${rocks.length} ${rocks.length === 1 ? 'rock' : 'rocks'}`,
  };
}
