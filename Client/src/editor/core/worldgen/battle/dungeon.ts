/** Plan 12 S13: a dungeon battle map (contract: types.ts `DungeonSettings` -> `BattleLayout`).
 * PURE and seeded: integer hashes only (`hash3`), no Math.random / Date / trig, so the same
 * settings always give the same dungeon (golden in dungeon.test.ts - changing these rules changes
 * every generated dungeon).
 *
 * Everything is laid on a cell grid of ONE cell per 5 ft square:
 * - Rooms are non-overlapping rects with a gap of at least 2 squares (so a corridor fits between
 *   two rooms with a wall either side), placed by seeded attempts inside a 1-square rock frame;
 *   fewer when they don't fit.
 * - A minimum spanning tree over the room centres (Manhattan) joins them, plus the shortest
 *   non-tree pairs as loops (`loops` x 0.6 x rooms of them). Each joint is a 1-square corridor
 *   walked from a cell inside one room to a cell inside the other: straight = one straight run
 *   when the rooms share a row / column span, else an L; bent = a Z with a hashed elbow; winding
 *   = short runs toward the goal with hashed side jogs. A corridor may pass through a third room.
 * - A door is exactly the unit edge where a corridor walk steps between a corridor cell and a room
 *   cell, so every walk is walkable and every room is reachable from the entrance.
 * - Walls = every unit edge between a floor cell and rock / the map's outside / another class
 *   (room i vs corridor), minus the door and entrance edges, merged into polylines.
 *
 * Secret door rule: only doors that no spanning-tree corridor uses (loop doors) may be secret,
 * then - when more are asked for - the single door of a dead-end room (a hidden vault), never one
 * into the entrance room. So with every secret door shut the whole dungeon except those hidden
 * dead-end rooms is still reachable from the entrance.
 *
 * The entrance is the room nearest a hashed map edge: within 8 squares of it, a straight corridor
 * runs out to an opening in the map edge; otherwise the room holds the stairs. */
import { hash3 } from '../../atlas/childDetail';
import { dropCollinear, emptyOpenEdges, openEdge, regionWalls, signedArea, traceLoops } from './gridWalls';
import { emptyFloor, type BattleArea, type BattleDoor, type BattleLayout, type BattleLight, type BattleNote, type BattleProp, type DungeonSettings, type DungeonStyle } from './types';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type Cell = [number, number];

const CORR = 1 << 20;
const ROOM_GAP = 2;
const ENTRANCE_REACH = 8;

/** Salted hash in 0..2^32-1. */
const hs = (a: number, b: number, seed: number, salt: number) => hash3(a, b, (seed ^ Math.imul(salt, 0x5bd1e995)) | 0);
const clampInt = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(Number.isFinite(v) ? v : lo)));
const unit = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

const SIZE_RANGE: Record<DungeonSettings['roomSize'], [number, number]> = { small: [3, 5], medium: [4, 8], large: [6, 11] };

const FLOOR: Record<DungeonStyle, { room: string; corridor: string; roomColour: string; corridorColour: string }> = {
  stone: { room: 'flagstone', corridor: 'flagstone', roomColour: '#8a8478', corridorColour: '#7f796e' },
  crypt: { room: 'flagstone', corridor: 'flagstone', roomColour: '#77756f', corridorColour: '#6d6b65' },
  ruin: { room: 'cobble', corridor: 'dirt', roomColour: '#7d776c', corridorColour: '#6e5a44' },
  mine: { room: 'dirt', corridor: 'dirt', roomColour: '#6e5a44', corridorColour: '#665240' },
};

const PROPS: Record<DungeonStyle, { prop: string; size: number }[]> = {
  stone: [{ prop: 'cracks', size: 2 }, { prop: 'puddle', size: 1.5 }, { prop: 'rubble', size: 1 }],
  crypt: [{ prop: 'bones', size: 1 }, { prop: 'bones', size: 1.5 }, { prop: 'cracks', size: 2 }],
  ruin: [{ prop: 'rubble', size: 1.5 }, { prop: 'cracks', size: 2 }, { prop: 'rubble', size: 2 }],
  mine: [{ prop: 'rock-cluster', size: 1.5 }, { prop: 'rubble', size: 1.5 }, { prop: 'puddle', size: 1 }],
};

const TRAPS = ['Pit trap (DC 15)', 'Poison needle (DC 13)', 'Falling block (DC 14 Dex)', 'Pressure plate: darts (DC 13)', 'Glyph of warding (DC 15)', 'Collapsing floor (DC 12)', 'Scything blade (DC 14)', 'Poison gas vent (DC 13 Con)'];
const TREASURE = ['Treasure cache', 'Hidden hoard', 'Locked chest', 'Forgotten reliquary'];

interface DoorInfo {
  points: [number, number, number, number];
  tree: boolean;
  room: number;
}

export function buildDungeon(input: DungeonSettings): BattleLayout {
  const W = clampInt(input.widthSq, 12, 120);
  const H = clampInt(input.heightSq, 12, 120);
  const seed = input.seed | 0;
  const style: DungeonStyle = input.style in FLOOR ? input.style : 'stone';
  const roomSize = input.roomSize in SIZE_RANGE ? input.roomSize : 'medium';
  const corridors = input.corridors === 'straight' || input.corridors === 'winding' ? input.corridors : 'bent';
  const want = clampInt(input.rooms, 2, 40);
  const loops = unit(input.loops);
  const secretShare = unit(input.secretDoors);
  const trapLevel = clampInt(input.traps, 0, 3);
  const lit = unit(input.lit);
  const settings: DungeonSettings = { ...input, widthSq: W, heightSq: H, style, roomSize, corridors, rooms: want, loops, secretDoors: secretShare, traps: trapLevel, lit };

  // --- Rooms.
  const [lo0, hi0] = SIZE_RANGE[roomSize];
  const maxSide = Math.max(3, Math.floor(Math.min(W, H) / 3));
  const lo = Math.min(lo0, maxSide);
  const hi = Math.max(lo, Math.min(hi0, maxSide));
  const placed: Rect[] = [];
  const attempts = want * 60;
  for (let t = 0; t < attempts && placed.length < want; t++) {
    const h1 = hs(t, 1, seed, 0x101);
    const h2 = hs(t, 2, seed, 0x101);
    const w = lo + (h1 % (hi - lo + 1));
    const h = lo + ((h1 >>> 8) % (hi - lo + 1));
    const xs = W - 2 - w + 1;
    const ys = H - 2 - h + 1;
    if (xs <= 0 || ys <= 0) continue;
    const x = 1 + (h2 % xs);
    const y = 1 + ((h2 >>> 12) % ys);
    let ok = true;
    for (const b of placed) {
      if (x < b.x + b.w + ROOM_GAP && b.x < x + w + ROOM_GAP && y < b.y + b.h + ROOM_GAP && b.y < y + h + ROOM_GAP) {
        ok = false;
        break;
      }
    }
    if (ok) placed.push({ x, y, w, h });
  }
  placed.sort((a, b) => a.y - b.y || a.x - b.x);
  const n = placed.length;

  const region = new Int32Array(W * H).fill(-1);
  placed.forEach((r, i) => {
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) region[y * W + x] = i;
  });

  // --- Graph: MST (Prim, Manhattan between doubled centres) + loop edges.
  const cx2 = placed.map((r) => 2 * r.x + r.w);
  const cy2 = placed.map((r) => 2 * r.y + r.h);
  const dist = (i: number, j: number) => Math.abs(cx2[i] - cx2[j]) + Math.abs(cy2[i] - cy2[j]);
  const tree: [number, number][] = [];
  if (n > 1) {
    const inT = new Array(n).fill(false);
    const best = new Array(n).fill(Infinity);
    const from = new Array(n).fill(-1);
    inT[0] = true;
    for (let j = 1; j < n; j++) {
      best[j] = dist(0, j);
      from[j] = 0;
    }
    for (let k = 1; k < n; k++) {
      let pick = -1;
      for (let j = 0; j < n; j++) if (!inT[j] && (pick < 0 || best[j] < best[pick])) pick = j;
      inT[pick] = true;
      tree.push([from[pick], pick]);
      for (let j = 0; j < n; j++) {
        if (inT[j]) continue;
        const d = dist(pick, j);
        if (d < best[j]) {
          best[j] = d;
          from[j] = pick;
        }
      }
    }
  }
  const edgeKey = (i: number, j: number) => (i < j ? i * 1000 + j : j * 1000 + i);
  const treeSet = new Set(tree.map(([i, j]) => edgeKey(i, j)));
  const cand: [number, number][] = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (!treeSet.has(edgeKey(i, j))) cand.push([i, j]);
  cand.sort((p, q) => dist(p[0], p[1]) - dist(q[0], q[1]) || hs(p[0], p[1], seed, 0x102) - hs(q[0], q[1], seed, 0x102) || p[0] - q[0] || p[1] - q[1]);
  const loopCount = Math.min(cand.length, Math.round(loops * n * 0.6));
  const loopEdges = cand.slice(0, loopCount);

  // --- Corridors.
  const doorMap = new Map<string, DoorInfo>();
  const inner = (r: Rect, h: number, axis: 'x' | 'y') => {
    // A cell near the middle of the room along one axis.
    const s = axis === 'x' ? r.w : r.h;
    const o = axis === 'x' ? r.x : r.y;
    const span = Math.max(1, s - 2);
    return o + (s >= 3 ? 1 : 0) + (h % span);
  };
  const clampX = (x: number) => Math.max(1, Math.min(W - 2, x));
  const clampY = (y: number) => Math.max(1, Math.min(H - 2, y));
  const lineTo = (cells: Cell[], tx: number, ty: number) => {
    let [x, y] = cells[cells.length - 1];
    while (x !== tx) {
      x += tx > x ? 1 : -1;
      cells.push([x, y]);
    }
    while (y !== ty) {
      y += ty > y ? 1 : -1;
      cells.push([x, y]);
    }
  };

  const routeBetween = (a: number, b: number, salt: number): Cell[] => {
    const A = placed[a];
    const B = placed[b];
    const h = hs(a, b, seed, salt);
    const oxLo = Math.max(A.x, B.x);
    const oxHi = Math.min(A.x + A.w, B.x + B.w) - 1;
    const oyLo = Math.max(A.y, B.y);
    const oyHi = Math.min(A.y + A.h, B.y + B.h) - 1;
    if (corridors !== 'winding' && oxHi >= oxLo) {
      // Shared column span: one straight vertical run.
      const x = oxLo + (h % (oxHi - oxLo + 1));
      const cells: Cell[] = [[x, inner(A, h >>> 4, 'y')]];
      lineTo(cells, x, inner(B, h >>> 9, 'y'));
      return cells;
    }
    if (corridors !== 'winding' && oyHi >= oyLo) {
      const y = oyLo + (h % (oyHi - oyLo + 1));
      const cells: Cell[] = [[inner(A, h >>> 4, 'x'), y]];
      lineTo(cells, inner(B, h >>> 9, 'x'), y);
      return cells;
    }
    const ax = inner(A, h >>> 3, 'x');
    const ay = inner(A, h >>> 7, 'y');
    const bx = inner(B, h >>> 11, 'x');
    const by = inner(B, h >>> 15, 'y');
    const cells: Cell[] = [[ax, ay]];
    if (corridors === 'straight') {
      if ((h >>> 20) & 1) {
        lineTo(cells, bx, ay);
        lineTo(cells, bx, by);
      } else {
        lineTo(cells, ax, by);
        lineTo(cells, bx, by);
      }
      return cells;
    }
    if (corridors === 'bent') {
      // A Z with a hashed elbow somewhere between the rooms along the major axis.
      const dx = Math.abs(bx - ax);
      const dy = Math.abs(by - ay);
      if (dx >= dy) {
        const lo1 = Math.min(ax, bx);
        const ex = lo1 + 1 + ((h >>> 19) % Math.max(1, dx - 1));
        lineTo(cells, ex, ay);
        lineTo(cells, ex, by);
        lineTo(cells, bx, by);
      } else {
        const lo1 = Math.min(ay, by);
        const ey = lo1 + 1 + ((h >>> 19) % Math.max(1, dy - 1));
        lineTo(cells, ax, ey);
        lineTo(cells, bx, ey);
        lineTo(cells, bx, by);
      }
      return cells;
    }
    // Winding: short runs toward the goal, a hashed axis each time, with side jogs.
    let x = ax;
    let y = ay;
    let jogs = 0;
    for (let step = 0; step < 400 && (x !== bx || y !== by); step++) {
      const hh = hs(step, a * 64 + b, seed, salt + 1);
      const rx = bx - x;
      const ry = by - y;
      const pickX = ry === 0 || (rx !== 0 && hh % (Math.abs(rx) + Math.abs(ry)) < Math.abs(rx));
      const len = 1 + ((hh >>> 8) % 4);
      if (pickX) x += Math.sign(rx) * Math.min(len, Math.abs(rx));
      else y += Math.sign(ry) * Math.min(len, Math.abs(ry));
      lineTo(cells, x, y);
      if (jogs < 5 && (hh >>> 16) % 4 === 0 && (x !== bx || y !== by)) {
        // A sideways jog across the direction just walked.
        const j = ((hh >>> 20) & 1 ? 1 : -1) * (1 + ((hh >>> 22) % 2));
        if (pickX) y = clampY(y + j);
        else x = clampX(x + j);
        lineTo(cells, x, y);
        jogs++;
      }
    }
    lineTo(cells, bx, by);
    return cells;
  };

  const carve = (cells: Cell[], isTree: boolean) => {
    for (const [x, y] of cells) if (region[y * W + x] === -1) region[y * W + x] = CORR;
    for (let k = 1; k < cells.length; k++) {
      const [x0, y0] = cells[k - 1];
      const [x1, y1] = cells[k];
      if (x0 === x1 && y0 === y1) continue;
      const r0 = region[y0 * W + x0];
      const r1 = region[y1 * W + x1];
      const room = r0 !== CORR && r1 === CORR ? r0 : r0 === CORR && r1 !== CORR ? r1 : -1;
      if (room < 0) continue;
      const points: [number, number, number, number] = y0 === y1 ? [Math.max(x0, x1), y0, Math.max(x0, x1), y0 + 1] : [x0, Math.max(y0, y1), x0 + 1, Math.max(y0, y1)];
      const key = points.join(',');
      const had = doorMap.get(key);
      if (had) had.tree = had.tree || isTree;
      else doorMap.set(key, { points, tree: isTree, room });
    }
  };

  tree.forEach(([a, b]) => carve(routeBetween(a, b, 0x110), true));
  loopEdges.forEach(([a, b]) => carve(routeBetween(a, b, 0x120), false));

  // --- Entrance: the room nearest a hashed side.
  const side = hs(W, H, seed, 0x130) % 4;
  const edgeDist = (r: Rect) => (side === 0 ? r.y : side === 1 ? W - (r.x + r.w) : side === 2 ? H - (r.y + r.h) : r.x);
  let entRoom = 0;
  for (let i = 1; i < n; i++) if (edgeDist(placed[i]) < edgeDist(placed[entRoom]) || (edgeDist(placed[i]) === edgeDist(placed[entRoom]) && hs(i, 0, seed, 0x131) < hs(entRoom, 0, seed, 0x131))) entRoom = i;
  const open = emptyOpenEdges();
  const notes: BattleNote[] = [];
  const E = placed[entRoom];
  let entrancePoint: [number, number];
  if (n > 0 && edgeDist(E) <= ENTRANCE_REACH) {
    const h = hs(entRoom, side, seed, 0x132);
    const cells: Cell[] = [];
    let opening: [number, number, number, number];
    if (side === 0 || side === 2) {
      const x = inner(E, h, 'x');
      cells.push([x, inner(E, h >>> 8, 'y')]);
      const ty = side === 0 ? 0 : H - 1;
      lineTo(cells, x, ty);
      opening = side === 0 ? [x, 0, x + 1, 0] : [x, H, x + 1, H];
      entrancePoint = [x + 0.5, ty + 0.5];
    } else {
      const y = inner(E, h, 'y');
      cells.push([inner(E, h >>> 8, 'x'), y]);
      const tx = side === 3 ? 0 : W - 1;
      lineTo(cells, tx, y);
      opening = side === 3 ? [0, y, 0, y + 1] : [W, y, W, y + 1];
      entrancePoint = [tx + 0.5, y + 0.5];
    }
    carve(cells, true);
    openEdge(open, W, opening);
    notes.push({ kind: 'entrance', x: entrancePoint[0], y: entrancePoint[1], text: 'Entrance' });
  } else {
    entrancePoint = [E.x + 0.5, E.y + 0.5];
    notes.push({ kind: 'stairs', x: entrancePoint[0], y: entrancePoint[1], text: 'Stairs up' });
    notes.push({ kind: 'entrance', x: entrancePoint[0] + (E.w > 1 ? 1 : 0), y: entrancePoint[1], text: 'Entrance (stairs)' });
  }

  // --- Doors, secret ones by the rule in the header.
  const doorList = [...doorMap.values()].sort((p, q) => p.points[1] - q.points[1] || p.points[0] - q.points[0] || p.points[3] - q.points[3]);
  const doorsPerRoom = new Array(n).fill(0);
  for (const d of doorList) doorsPerRoom[d.room]++;
  const leaf = (i: number) => i !== entRoom && doorsPerRoom[i] === 1;
  const secretWanted = Math.round(secretShare * doorList.length);
  const loopOnly = doorList.filter((d) => !d.tree && d.room !== entRoom);
  const leafDoors = doorList.filter((d) => d.tree && leaf(d.room));
  const dh = (d: DoorInfo, salt: number) => hs(d.points[0] * 4 + d.points[2] - d.points[0], d.points[1] * 4 + d.points[3] - d.points[1], seed, salt);
  loopOnly.sort((p, q) => dh(p, 0x140) - dh(q, 0x140));
  leafDoors.sort((p, q) => dh(p, 0x141) - dh(q, 0x141));
  const secret = new Set<DoorInfo>([...loopOnly, ...leafDoors].slice(0, secretWanted));
  const doors: BattleDoor[] = doorList.map((d) => (secret.has(d) ? { points: d.points, secret: true } : { points: d.points }));
  for (const d of doorList) {
    openEdge(open, W, d.points);
    if (secret.has(d)) notes.push({ kind: 'secret', x: (d.points[0] + d.points[2]) / 2, y: (d.points[1] + d.points[3]) / 2, text: 'Secret door (DC 15 to find)' });
  }

  // --- Walls.
  const walls = regionWalls(region, W, H, open);

  // --- Room numbers: BFS over the joints from the entrance room, nearest first.
  const nbrs: number[][] = placed.map(() => []);
  for (const [a, b] of [...tree, ...loopEdges]) {
    nbrs[a].push(b);
    nbrs[b].push(a);
  }
  const order: number[] = [];
  const depth = new Array(n).fill(-1);
  if (n > 0) {
    depth[entRoom] = 0;
    const q = [entRoom];
    while (q.length > 0) {
      const i = q.shift() as number;
      order.push(i);
      const nb = nbrs[i].filter((j) => depth[j] < 0).sort((p, r) => dist(i, p) - dist(i, r) || p - r);
      for (const j of nb) {
        depth[j] = depth[i] + 1;
        q.push(j);
      }
    }
  }
  const num = new Array(n).fill(0);
  order.forEach((i, k) => (num[i] = k + 1));

  // --- Areas: rooms, then corridors.
  const mat = FLOOR[style];
  const areas: BattleArea[] = [];
  for (const i of order) {
    const r = placed[i];
    areas.push({ ref: `room-${num[i]}`, name: `Room ${num[i]}`, shape: 'rect', x: r.x, y: r.y, w: r.w, h: r.h, material: mat.room, colour: mat.roomColour, z: 2 });
  }
  // Corridors: one polygon per connected corridor network, traced along the cell edges; rock
  // enclosed by a network (a corridor loop round rooms) is a rock polygon over it, under the rooms.
  const corrMask = new Uint8Array(W * H);
  for (let c = 0; c < W * H; c++) if (region[c] === CORR) corrMask[c] = 1;
  let ck = 0;
  let rk = 0;
  for (const loop of traceLoops(corrMask, W, H)) {
    const points = dropCollinear(loop);
    if (signedArea(loop) < 0) areas.push({ ref: `corridor-${++ck}`, shape: 'polygon', points, material: mat.corridor, colour: mat.corridorColour, z: 0 });
    else areas.push({ ref: `rock-${++rk}`, shape: 'polygon', points, material: 'rock', colour: '#3a362f', z: 1 });
  }

  // --- Labels: keyed room numbers.
  const labels = order.map((i) => ({ text: String(num[i]), x: placed[i].x + placed[i].w / 2, y: placed[i].y + placed[i].h / 2, size: 'small' as const }));

  // --- Traps on floor cells, spaced out, never on the entrance.
  const trapCount = trapLevel === 0 || n === 0 ? 0 : Math.max(trapLevel, Math.round(n * [0, 0.15, 0.3, 0.5][trapLevel]));
  if (trapCount > 0) {
    const floorCells: number[] = [];
    for (let c = 0; c < W * H; c++) if (region[c] !== -1) floorCells.push(c);
    floorCells.sort((a, b) => hs(a % W, (a / W) | 0, seed, 0x150) - hs(b % W, (b / W) | 0, seed, 0x150) || a - b);
    const chosen: number[] = [];
    const ex = Math.floor(entrancePoint[0]);
    const ey = Math.floor(entrancePoint[1]);
    for (const c of floorCells) {
      if (chosen.length >= trapCount) break;
      const x = c % W;
      const y = (c / W) | 0;
      if (Math.abs(x - ex) + Math.abs(y - ey) < 4) continue;
      if (chosen.some((o) => Math.abs((o % W) - x) + Math.abs(((o / W) | 0) - y) < 4)) continue;
      chosen.push(c);
      notes.push({ kind: 'trap', x: x + 0.5, y: y + 0.5, text: TRAPS[hs(x, y, seed, 0x151) % TRAPS.length] });
    }
  }

  // --- Treasure in the deepest dead-end room (else the deepest room).
  if (n > 1) {
    let t = -1;
    for (const i of order) {
      if (i === entRoom) continue;
      const better = t < 0 || (leaf(i) && !leaf(t)) || (leaf(i) === leaf(t) && depth[i] > depth[t]);
      if (better) t = i;
    }
    const r = placed[t];
    notes.push({ kind: 'treasure', x: r.x + r.w / 2 + 0.5, y: r.y + r.h / 2 + 0.5, text: TREASURE[hs(t, n, seed, 0x160) % TREASURE.length] });
  }

  // --- Lights in a `lit` share of rooms.
  const lights: BattleLight[] = [];
  const litCount = Math.round(lit * n);
  const litRooms = order.slice().sort((p, q) => hs(p, 0, seed, 0x170) - hs(q, 0, seed, 0x170) || p - q).slice(0, litCount).sort((p, q) => num[p] - num[q]);
  for (const i of litRooms) {
    const r = placed[i];
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    if (style === 'crypt') {
      lights.push({ x: r.x + 0.5, y: r.y + 0.5, kind: 'candle' }, { x: r.x + r.w - 0.5, y: r.y + r.h - 0.5, kind: 'candle' });
    } else if (style === 'mine') {
      lights.push({ x: cx, y: r.y + 0.5, kind: 'lantern' });
    } else if (r.w * r.h >= 30 && r.h >= 5) {
      lights.push({ x: cx, y: cy + 1.5, kind: 'brazier' });
    } else if (r.w >= r.h) {
      lights.push({ x: cx, y: r.y + 0.5, kind: 'torch' }, { x: cx, y: r.y + r.h - 0.5, kind: 'torch' });
    } else {
      lights.push({ x: r.x + 0.5, y: cy, kind: 'torch' }, { x: r.x + r.w - 0.5, y: cy, kind: 'torch' });
    }
  }

  // --- Props by style, inside each room, off the label.
  const props: BattleProp[] = [];
  const kinds = PROPS[style];
  for (const i of order) {
    const r = placed[i];
    const count = r.w * r.h <= 12 ? 1 : 1 + (hs(i, 1, seed, 0x180) % 3);
    for (let k = 0; k < count; k++) {
      const h = hs(i, k, seed, 0x181);
      const kd = kinds[h % kinds.length];
      const s = Math.min(kd.size, r.w, r.h);
      // Half-square steps in [r.x + s/2, r.x + r.w - s/2].
      const nx = Math.max(1, Math.round((r.w - s) * 2) + 1);
      const ny = Math.max(1, Math.round((r.h - s) * 2) + 1);
      const x = r.x + s / 2 + ((h >>> 4) % nx) / 2;
      const y = r.y + s / 2 + ((h >>> 14) % ny) / 2;
      if (Math.abs(x - (r.x + r.w / 2)) < 1 && Math.abs(y - (r.y + r.h / 2)) < 1) continue;
      const p: BattleProp = { prop: kd.prop, seed: 1 + ((h >>> 24) % 8), x, y, sizeSq: s };
      if (kd.prop === 'cracks' || kd.prop === 'bones') p.rot = (h >>> 3) % 360;
      props.push(p);
    }
  }

  const floor = emptyFloor('f1', 'Dungeon');
  floor.areas = areas;
  floor.walls = walls;
  floor.doors = doors;
  floor.lights = lights;
  floor.labels = labels;
  floor.props = props;
  floor.notes = notes;
  const secretN = doors.filter((d) => d.secret).length;
  const trapN = notes.filter((nt) => nt.kind === 'trap').length;
  const summary = `${n} rooms, ${doors.length} doors${secretN ? ` (${secretN} secret)` : ''}, ${trapN} ${trapN === 1 ? 'trap' : 'traps'}`;
  return { kind: 'dungeon', settings, mapW: W, mapH: H, ground: { material: 'rock', colour: '#3a362f' }, floors: [floor], summary };
}
