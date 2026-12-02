/** Plan 12 S12: a building's interior as a battle map (contract: `InteriorSettings` /
 * `InteriorResult` in ./types.ts). PURE and seeded: integer hashes only (`hash3`), no
 * Math.random / Date, so the same settings always give the same floor plan (golden in
 * interior.test.ts - changing the layout rules changes every generated interior).
 *
 * Units are 5 ft squares. The footprint (clamped to 4..40 a side) sits at (margin, margin) on a
 * map of footprint + 2 x margin. Rooms are a binary split of the footprint: first a street-side
 * strip (the common room / nave / shop floor) where the use has one, then the back part split
 * longest side first at a hashed position (min room side 3). Rooms are named by the use's roles,
 * doors make a spanning tree from the front door (plus a loop door, a back door and a secret door
 * where they fit), walls are every room edge minus the door spans, merged into polylines. */
import { hash3 } from '../../atlas/childDetail';
import type { BuildingUse, InteriorResult, InteriorRoom, InteriorSettings } from './types';

type Side = InteriorSettings['doorSide'];
type LightKind = InteriorResult['lights'][number]['kind'];
type Door = InteriorResult['doors'][number];

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Role {
  name: string;
  /** Which unnamed room takes it. */
  pick: 'largest' | 'smallest' | 'first';
  /** Prefer rooms adjacent to the room that took this role name. */
  adj?: string;
  floor?: string;
  /** Only when the building has at least this many rooms. */
  minRooms?: number;
}

interface UsePlan {
  /** Square area per room (sets the target count). */
  areaPer: number;
  minRooms: number;
  maxRooms: number;
  /** Depth share of the street-side room (0 = no front strip, split the whole footprint). */
  frontShare: number;
  front: string;
  frontFloor: string;
  roles: Role[];
  /** Name for every room no role took (numbered when more than one). */
  rest: string;
  restFloor: string;
  /** Default floor for named roles that don't give one. */
  floor: string;
}

const PLANS: Record<BuildingUse, UsePlan> = {
  inn: {
    areaPer: 32, minRooms: 3, maxRooms: 7, frontShare: 0.55,
    front: 'Common room', frontFloor: 'planks',
    roles: [
      { name: 'Kitchen', pick: 'largest', adj: 'Common room', floor: 'flagstone' },
      { name: 'Stairs', pick: 'smallest', adj: 'Common room', minRooms: 4 },
      { name: 'Storeroom', pick: 'smallest', adj: 'Kitchen' },
    ],
    rest: 'Private room', restFloor: 'planks', floor: 'planks',
  },
  shop: {
    areaPer: 20, minRooms: 2, maxRooms: 5, frontShare: 0.5,
    front: 'Shop floor', frontFloor: 'planks',
    roles: [
      { name: 'Workshop', pick: 'largest', adj: 'Shop floor' },
      { name: 'Store', pick: 'smallest' },
    ],
    rest: 'Living quarters', restFloor: 'planks', floor: 'planks',
  },
  house: {
    areaPer: 16, minRooms: 2, maxRooms: 6, frontShare: 0.5,
    front: 'Hall', frontFloor: 'planks',
    roles: [{ name: 'Kitchen', pick: 'largest', adj: 'Hall', floor: 'flagstone' }],
    rest: 'Bedroom', restFloor: 'planks', floor: 'planks',
  },
  temple: {
    areaPer: 45, minRooms: 2, maxRooms: 4, frontShare: 0.7,
    front: 'Nave', frontFloor: 'flagstone',
    roles: [
      { name: 'Sanctum', pick: 'largest', adj: 'Nave' },
      { name: 'Vestry', pick: 'smallest' },
    ],
    rest: 'Side chapel', restFloor: 'flagstone', floor: 'flagstone',
  },
  hall: {
    areaPer: 30, minRooms: 2, maxRooms: 7, frontShare: 0.6,
    front: 'Great hall', frontFloor: 'flagstone',
    roles: [{ name: 'Archive', pick: 'largest', minRooms: 3 }],
    rest: 'Office', restFloor: 'flagstone', floor: 'flagstone',
  },
  warehouse: {
    areaPer: 50, minRooms: 1, maxRooms: 4, frontShare: 0.7,
    front: 'Storage bays', frontFloor: 'cobble',
    roles: [{ name: 'Office', pick: 'smallest', floor: 'planks' }],
    rest: 'Bay', restFloor: 'cobble', floor: 'planks',
  },
  keep: {
    areaPer: 30, minRooms: 3, maxRooms: 9, frontShare: 0.5,
    front: 'Great hall', frontFloor: 'flagstone',
    roles: [
      { name: 'Guardroom', pick: 'largest', adj: 'Great hall' },
      { name: 'Stairs', pick: 'smallest', adj: 'Great hall' },
      { name: 'Armoury', pick: 'smallest', adj: 'Guardroom', minRooms: 4 },
      { name: 'Chapel', pick: 'largest', minRooms: 5 },
    ],
    rest: 'Chamber', restFloor: 'flagstone', floor: 'flagstone',
  },
  tower: {
    areaPer: 20, minRooms: 1, maxRooms: 3, frontShare: 0.6,
    front: 'Tower room', frontFloor: 'flagstone',
    roles: [{ name: 'Stairs', pick: 'smallest', adj: 'Tower room' }],
    rest: 'Store', restFloor: 'planks', floor: 'flagstone',
  },
  manor: {
    areaPer: 30, minRooms: 4, maxRooms: 10, frontShare: 0.4,
    front: 'Entrance hall', frontFloor: 'flagstone',
    roles: [
      { name: 'Dining room', pick: 'largest', adj: 'Entrance hall' },
      { name: 'Kitchen', pick: 'largest', adj: 'Dining room', floor: 'flagstone' },
      { name: 'Parlour', pick: 'largest', adj: 'Entrance hall' },
      { name: 'Study', pick: 'smallest', minRooms: 5 },
      { name: "Servants' room", pick: 'smallest', adj: 'Kitchen', minRooms: 6 },
    ],
    rest: 'Bedchamber', restFloor: 'planks', floor: 'planks',
  },
  farm: {
    areaPer: 24, minRooms: 2, maxRooms: 5, frontShare: 0.5,
    front: 'Living room', frontFloor: 'planks',
    roles: [
      { name: 'Byre', pick: 'largest', floor: 'dirt' },
      { name: 'Store', pick: 'smallest', floor: 'dirt' },
    ],
    rest: 'Bedroom', restFloor: 'planks', floor: 'planks',
  },
  stall: {
    areaPer: 10000, minRooms: 1, maxRooms: 1, frontShare: 0,
    front: 'Stall', frontFloor: 'cobble',
    roles: [], rest: 'Stall', restFloor: 'cobble', floor: 'cobble',
  },
};

const BACK_DOOR_USES: ReadonlySet<BuildingUse> = new Set(['inn', 'house', 'farm', 'manor', 'warehouse']);
const SECRET_USES: ReadonlySet<BuildingUse> = new Set(['keep', 'manor', 'temple']);
const MIN_SIDE = 3;

const clampInt = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(Number.isFinite(v) ? v : lo)));
const OPPOSITE: Record<Side, Side> = { n: 's', s: 'n', e: 'w', w: 'e' };

/** Salted hash in 0..2^32-1. */
const hs = (a: number, b: number, seed: number, salt: number) => hash3(a, b, (seed ^ Math.imul(salt, 0x5bd1e995)) | 0);

/** Cut position in a side of length s (both parts >= MIN_SIDE), near the middle. */
function cutAt(s: number, h: number, lo0 = 0.35, hi0 = 0.65): number {
  let lo = Math.max(MIN_SIDE, Math.round(s * lo0));
  let hi = Math.min(s - MIN_SIDE, Math.round(s * hi0));
  if (lo > hi) lo = hi = Math.max(MIN_SIDE, Math.min(s - MIN_SIDE, Math.round(s / 2)));
  return lo + (h % (hi - lo + 1));
}

/** Split `r` into up to `n` leaves, the largest splittable leaf first, along its longer side. */
function splitRect(r: Rect, n: number, seed: number, salt: number): Rect[] {
  const leaves: Rect[] = [r];
  let step = 0;
  while (leaves.length < n) {
    let best = -1;
    for (let i = 0; i < leaves.length; i++) {
      const l = leaves[i];
      if (Math.max(l.w, l.h) < 2 * MIN_SIDE) continue;
      if (best < 0 || l.w * l.h > leaves[best].w * leaves[best].h) best = i;
    }
    if (best < 0) break;
    const l = leaves[best];
    const h = hs(step, salt, seed, 0x51);
    step++;
    const alongX = l.w > l.h || (l.w === l.h && (h & 1) === 0);
    if (alongX) {
      const c = cutAt(l.w, h >>> 1);
      leaves.splice(best, 1, { x: l.x, y: l.y, w: c, h: l.h }, { x: l.x + c, y: l.y, w: l.w - c, h: l.h });
    } else {
      const c = cutAt(l.h, h >>> 1);
      leaves.splice(best, 1, { x: l.x, y: l.y, w: l.w, h: c }, { x: l.x, y: l.y + c, w: l.w, h: l.h - c });
    }
  }
  return leaves;
}

/** Local frame: u along the street, v = depth from the street (v = 0 on the street). */
function toMap(r: Rect, side: Side, W: number, H: number, m: number): Rect {
  switch (side) {
    case 'n': return { x: m + r.x, y: m + r.y, w: r.w, h: r.h };
    case 's': return { x: m + r.x, y: m + H - r.y - r.h, w: r.w, h: r.h };
    case 'w': return { x: m + r.y, y: m + r.x, w: r.h, h: r.w };
    case 'e': return { x: m + W - r.y - r.h, y: m + r.x, w: r.h, h: r.w };
  }
}

interface Shared {
  a: number;
  b: number;
  /** Line coordinate; horizontal: y = line, x in [a, b]; vertical: x = line, y in [a, b]. */
  line: number;
  horizontal: boolean;
}

function sharedEdge(A: Rect, B: Rect): Shared | null {
  if (A.x + A.w === B.x || B.x + B.w === A.x) {
    const a = Math.max(A.y, B.y);
    const b = Math.min(A.y + A.h, B.y + B.h);
    if (b - a >= 1) return { a, b, line: A.x + A.w === B.x ? B.x : A.x, horizontal: false };
  }
  if (A.y + A.h === B.y || B.y + B.h === A.y) {
    const a = Math.max(A.x, B.x);
    const b = Math.min(A.x + A.w, B.x + B.w);
    if (b - a >= 1) return { a, b, line: A.y + A.h === B.y ? B.y : A.y, horizontal: true };
  }
  return null;
}

/** The part of a room's edge on the footprint side `side`, or null when it doesn't touch it. */
function outerEdge(r: Rect, side: Side, o: Rect): Shared | null {
  switch (side) {
    case 'n': return r.y === o.y ? { a: r.x, b: r.x + r.w, line: o.y, horizontal: true } : null;
    case 's': return r.y + r.h === o.y + o.h ? { a: r.x, b: r.x + r.w, line: o.y + o.h, horizontal: true } : null;
    case 'w': return r.x === o.x ? { a: r.y, b: r.y + r.h, line: o.x, horizontal: false } : null;
    case 'e': return r.x + r.w === o.x + o.w ? { a: r.y, b: r.y + r.h, line: o.x + o.w, horizontal: false } : null;
  }
}

/** A 1-square door on the edge; `centred` keeps it near the middle (front doors). */
function doorOn(e: Shared, h: number, centred: boolean): [number, number, number, number] {
  const L = e.b - e.a;
  let lo = e.a;
  let hi = e.b - 1;
  if (L >= 3) {
    lo = e.a + 1;
    hi = e.b - 2;
  }
  let p: number;
  if (centred) {
    const mid = e.a + Math.floor((L - 1) / 2);
    p = Math.max(lo, Math.min(hi, mid + ((h % 3) - 1)));
  } else {
    p = lo + (h % (hi - lo + 1));
  }
  return e.horizontal ? [p, e.line, p + 1, e.line] : [e.line, p, e.line, p + 1];
}

const area = (r: Rect) => r.w * r.h;

export function buildInterior(input: InteriorSettings): InteriorResult {
  const W = clampInt(input.widthSq, 4, 40);
  const H = clampInt(input.heightSq, 4, 40);
  const m = clampInt(input.margin ?? 2, 0, 40);
  const seed = input.seed | 0;
  const side: Side = input.doorSide in OPPOSITE ? input.doorSide : 's';
  const use: BuildingUse = input.use in PLANS ? input.use : 'house';
  const plan = PLANS[use];
  const settings: InteriorSettings = { ...input, use, doorSide: side, widthSq: W, heightSq: H, margin: m };
  const outline: Rect = { x: m, y: m, w: W, h: H };

  // --- Rooms (local frame), then map coordinates.
  const U = side === 'n' || side === 's' ? W : H;
  const V = side === 'n' || side === 's' ? H : W;
  const target = clampInt((W * H) / plan.areaPer, plan.minRooms, plan.maxRooms);
  let local: Rect[];
  if (target >= 2 && plan.frontShare > 0 && V >= 2 * MIN_SIDE) {
    const fd = Math.max(MIN_SIDE, Math.min(V - MIN_SIDE, Math.round(V * plan.frontShare) + ((hs(U, V, seed, 0x11) % 3) - 1)));
    let front: Rect[] = [{ x: 0, y: 0, w: U, h: fd }];
    let backCount = target - 1;
    // A manor's street front is wide enough for a second room beside the entrance hall.
    if (use === 'manor' && target >= 5 && U >= 12) {
      const c = cutAt(U, hs(U, fd, seed, 0x12), 0.4, 0.6);
      front = [{ x: 0, y: 0, w: c, h: fd }, { x: c, y: 0, w: U - c, h: fd }];
      backCount--;
    }
    local = [...front, ...splitRect({ x: 0, y: fd, w: U, h: V - fd }, backCount, seed, 0x13)];
  } else {
    local = splitRect({ x: 0, y: 0, w: U, h: V }, target, seed, 0x14);
  }
  const rects = local.map((r) => toMap(r, side, W, H, m));
  rects.sort((a, b) => a.y - b.y || a.x - b.x);
  const n = rects.length;

  // Adjacency.
  const adj: (Shared | null)[][] = rects.map((A) => rects.map((B) => (A === B ? null : sharedEdge(A, B))));
  const isAdj = (i: number, j: number) => adj[i][j] !== null;

  // --- Names. Front = the largest room on the street side.
  const names: (string | null)[] = new Array(n).fill(null);
  const floors: string[] = new Array(n).fill(plan.restFloor);
  let frontIdx = 0;
  for (let i = 0; i < n; i++) {
    if (!outerEdge(rects[i], side, outline)) continue;
    if (!outerEdge(rects[frontIdx], side, outline) || area(rects[i]) > area(rects[frontIdx])) frontIdx = i;
  }
  names[frontIdx] = plan.front;
  floors[frontIdx] = plan.frontFloor;
  const indexOf = (name: string) => names.indexOf(name);
  for (const role of plan.roles) {
    if (role.minRooms && n < role.minRooms) continue;
    const free = names.map((nm, i) => (nm === null ? i : -1)).filter((i) => i >= 0);
    if (free.length === 0) break;
    const anchor = role.adj ? indexOf(role.adj) : -1;
    const near = anchor >= 0 ? free.filter((i) => isAdj(i, anchor)) : [];
    const pool = near.length > 0 ? near : free;
    let pick = pool[0];
    for (const i of pool) {
      if (role.pick === 'largest' && area(rects[i]) > area(rects[pick])) pick = i;
      if (role.pick === 'smallest' && area(rects[i]) < area(rects[pick])) pick = i;
    }
    names[pick] = role.name;
    floors[pick] = role.floor ?? plan.floor;
  }
  const restCount = names.filter((nm) => nm === null).length;
  let restNo = 0;
  for (let i = 0; i < n; i++) {
    if (names[i] !== null) continue;
    restNo++;
    names[i] = restCount > 1 ? `${plan.rest} ${restNo}` : plan.rest;
    floors[i] = plan.restFloor;
  }

  const rooms: InteriorRoom[] = rects.map((r, i) => ({ ref: `r${i + 1}`, name: names[i] as string, x: r.x, y: r.y, w: r.w, h: r.h, floor: floors[i] }));

  // --- Doors. Front door first, then a spanning tree (BFS from the front room).
  const doors: Door[] = [];
  const front = outerEdge(rects[frontIdx], side, outline) as Shared;
  doors.push({ points: doorOn(front, hs(W, H, seed, 0x21), true), exterior: true });

  const inTree: boolean[] = new Array(n).fill(false);
  const treeEdge = new Set<string>();
  const key = (i: number, j: number) => (i < j ? `${i}-${j}` : `${j}-${i}`);
  inTree[frontIdx] = true;
  const queue = [frontIdx];
  while (queue.length > 0) {
    const i = queue.shift() as number;
    // Neighbours in a hashed order so the tree is not always the same shape for a footprint.
    const nb: number[] = [];
    for (let j = 0; j < n; j++) if (!inTree[j] && isAdj(i, j)) nb.push(j);
    nb.sort((a, b) => hs(i, a, seed, 0x22) - hs(i, b, seed, 0x22) || a - b);
    for (const j of nb) {
      inTree[j] = true;
      treeEdge.add(key(i, j));
      queue.push(j);
      doors.push({ points: doorOn(adj[i][j] as Shared, hs(i, j, seed, 0x23), false) });
    }
  }

  // Non-tree adjacencies (candidates for a loop door and a secret door), in hashed order.
  const extra: [number, number][] = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (isAdj(i, j) && !treeEdge.has(key(i, j))) extra.push([i, j]);
  extra.sort((p, q) => hs(p[0], p[1], seed, 0x24) - hs(q[0], q[1], seed, 0x24) || p[0] - q[0] || p[1] - q[1]);
  if (n >= 5) {
    const k = extra.findIndex(([i, j]) => {
      const e = adj[i][j] as Shared;
      return e.b - e.a >= 3;
    });
    if (k >= 0) {
      const [i, j] = extra[k];
      doors.push({ points: doorOn(adj[i][j] as Shared, hs(i, j, seed, 0x25), false) });
      extra.splice(k, 1);
    }
  }

  // Back door on the opposite side, into the kitchen / store / largest room touching it.
  if (BACK_DOOR_USES.has(use) && Math.min(W, H) >= 6 && W * H >= 48) {
    const back = OPPOSITE[side];
    let best = -1;
    const rank = (i: number) => {
      const nm = names[i] as string;
      if (nm.startsWith('Kitchen')) return 3;
      if (nm.startsWith('Store') || nm.startsWith('Byre')) return 2;
      return 1;
    };
    for (let i = 0; i < n; i++) {
      if (!outerEdge(rects[i], back, outline)) continue;
      if (best < 0 || rank(i) > rank(best) || (rank(i) === rank(best) && area(rects[i]) > area(rects[best]))) best = i;
    }
    if (best >= 0) doors.push({ points: doorOn(outerEdge(rects[best], back, outline) as Shared, hs(best, W + H, seed, 0x26), false), exterior: true });
  }

  // One secret door: a hidden way between two rooms not otherwise joined.
  if (SECRET_USES.has(use) && n >= 3 && extra.length > 0) {
    const [i, j] = extra[0];
    doors.push({ points: doorOn(adj[i][j] as Shared, hs(i, j, seed, 0x27), false), secret: true });
  }

  // --- Walls: every room edge as unit edges, minus the door spans, merged into polylines.
  const edges = new Set<string>();
  const hKey = (x: number, y: number) => `h${x},${y}`;
  const vKey = (x: number, y: number) => `v${x},${y}`;
  for (const r of rects) {
    for (let x = r.x; x < r.x + r.w; x++) {
      edges.add(hKey(x, r.y));
      edges.add(hKey(x, r.y + r.h));
    }
    for (let y = r.y; y < r.y + r.h; y++) {
      edges.add(vKey(r.x, y));
      edges.add(vKey(r.x + r.w, y));
    }
  }
  for (const d of doors) {
    const [x1, y1, x2] = d.points;
    edges.delete(y1 === d.points[3] ? hKey(Math.min(x1, x2), y1) : vKey(x1, Math.min(y1, d.points[3])));
  }
  const walls = mergeWalls(edges, outline);

  // --- Lights and labels.
  const lights: InteriorResult['lights'] = [];
  const half = (v: number) => Math.round(v * 2) / 2;
  for (let i = 0; i < n; i++) {
    const r = rects[i];
    const nm = names[i] as string;
    const kind = lightKind(use, nm);
    const cx = half(r.x + r.w / 2);
    const cy = half(r.y + r.h / 2);
    if (kind === 'hearth') {
      // A hearth 1 square in from the room's longer wall, away from where the label sits.
      if (r.w >= r.h) lights.push({ x: cx, y: r.y + 1, kind });
      else lights.push({ x: r.x + 1, y: cy, kind });
    }
    const extraKind: LightKind = kind === 'hearth' ? (use === 'keep' ? 'torch' : 'lantern') : kind;
    const a = area(r);
    if (a >= 30) {
      // Two (or four) lights at the quarter points of a big room.
      const qx = [half(r.x + r.w / 4), half(r.x + (3 * r.w) / 4)];
      const qy = [half(r.y + r.h / 4), half(r.y + (3 * r.h) / 4)];
      if (a >= 70) for (const y of qy) for (const x of qx) lights.push({ x, y, kind: extraKind });
      else if (r.w >= r.h) for (const x of qx) lights.push({ x, y: cy, kind: extraKind });
      else for (const y of qy) lights.push({ x: cx, y, kind: extraKind });
    } else if (kind !== 'hearth') {
      // Off the label, still well inside the room (rooms are >= 3 squares a side).
      lights.push({ x: cx, y: cy - 0.5, kind });
    }
  }
  const labels = rooms.map((r) => ({ text: r.name, x: r.x + r.w / 2, y: r.y + r.h / 2 }));

  return { settings, mapW: W + 2 * m, mapH: H + 2 * m, outline, rooms, walls, doors, lights, labels };
}

function lightKind(use: BuildingUse, name: string): LightKind {
  if (name === 'Kitchen') return 'hearth';
  if ((use === 'inn' && name === 'Common room') || (use === 'house' && name === 'Hall') || (use === 'manor' && name === 'Dining room')) return 'hearth';
  if (use === 'keep' || use === 'warehouse' || use === 'tower') return 'torch';
  if (use === 'temple') return 'candle';
  if (/^(Bedroom|Private room|Bedchamber|Servants' room|Study)/.test(name)) return 'candle';
  return 'lantern';
}

/** Unit edges -> maximal straight runs -> polylines chained through vertices where exactly two
 * runs meet (corners), so the outer wall comes out as a few long polylines. Edge keys are
 * `h<x>,<y>` (the unit edge from (x, y) to (x + 1, y)) and `v<x>,<y>` ((x, y) to (x, y + 1));
 * only edges inside `o` are read. Exported for the S13 battle generators (building, ruins). */
export function mergeWalls(edges: Set<string>, o: Rect): number[][] {
  const runs: [number, number, number, number][] = [];
  // Horizontal runs, row by row.
  for (let y = o.y; y <= o.y + o.h; y++) {
    let start = -1;
    for (let x = o.x; x <= o.x + o.w; x++) {
      const on = x < o.x + o.w && edges.has(`h${x},${y}`);
      if (on && start < 0) start = x;
      if (!on && start >= 0) {
        runs.push([start, y, x, y]);
        start = -1;
      }
    }
  }
  for (let x = o.x; x <= o.x + o.w; x++) {
    let start = -1;
    for (let y = o.y; y <= o.y + o.h; y++) {
      const on = y < o.y + o.h && edges.has(`v${x},${y}`);
      if (on && start < 0) start = y;
      if (!on && start >= 0) {
        runs.push([x, start, x, y]);
        start = -1;
      }
    }
  }
  const at = new Map<string, number[]>();
  const vk = (x: number, y: number) => `${x},${y}`;
  runs.forEach((r, i) => {
    for (const k of [vk(r[0], r[1]), vk(r[2], r[3])]) {
      const list = at.get(k);
      if (list) list.push(i);
      else at.set(k, [i]);
    }
  });
  const used: boolean[] = new Array(runs.length).fill(false);
  const other = (i: number, x: number, y: number): [number, number] => (runs[i][0] === x && runs[i][1] === y ? [runs[i][2], runs[i][3]] : [runs[i][0], runs[i][1]]);
  /** Extend from (x, y) away from run `from` while the vertex joins exactly two runs. */
  const walk = (from: number, x: number, y: number): number[] => {
    const pts: number[] = [];
    let cur = from;
    let px = x;
    let py = y;
    for (;;) {
      const list = at.get(vk(px, py)) as number[];
      if (list.length !== 2) break;
      const next = list[0] === cur ? list[1] : list[0];
      if (used[next]) break;
      used[next] = true;
      [px, py] = other(next, px, py);
      pts.push(px, py);
      cur = next;
    }
    return pts;
  };
  const out: number[][] = [];
  for (let i = 0; i < runs.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const r = runs[i];
    const fwd = walk(i, r[2], r[3]);
    const bwd = walk(i, r[0], r[1]);
    const pts: number[] = [];
    for (let k = bwd.length - 2; k >= 0; k -= 2) pts.push(bwd[k], bwd[k + 1]);
    pts.push(r[0], r[1], r[2], r[3], ...fwd);
    out.push(pts);
  }
  return out;
}
