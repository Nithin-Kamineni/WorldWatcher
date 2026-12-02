import { describe, expect, it } from 'vitest';
import { buildDungeon } from './dungeon';
import { DUNGEON_DEFAULTS } from './settings';
import { CORRIDOR_STYLES, DUNGEON_STYLES, type BattleFloorPlan, type BattleLayout, type DungeonSettings } from './types';

function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const BASE: DungeonSettings = { ...DUNGEON_DEFAULTS, seed: 4242, widthSq: 48, heightSq: 36, rooms: 12, loops: 0.4, secretDoors: 0.2, traps: 2 };
const gen = (p: Partial<DungeonSettings>) => buildDungeon({ ...BASE, ...p });
const floorOf = (l: BattleLayout): BattleFloorPlan => l.floors[0];

type Seg = [number, number, number, number];

/** Every wall polyline as unit edges ("h x,y" = y line from x to x+1, "v x,y" = x line from y to y+1). */
function wallEdges(f: BattleFloorPlan): Set<string> {
  const out = new Set<string>();
  for (const w of f.walls) {
    for (let i = 0; i + 3 < w.length; i += 2) {
      const [x0, y0, x1, y1] = [w[i], w[i + 1], w[i + 2], w[i + 3]];
      if (y0 === y1) for (let x = Math.min(x0, x1); x < Math.max(x0, x1); x++) out.add(`h${x},${y0}`);
      else for (let y = Math.min(y0, y1); y < Math.max(y0, y1); y++) out.add(`v${x0},${y}`);
    }
  }
  return out;
}

const doorEdge = (p: Seg) => (p[1] === p[3] ? `h${Math.min(p[0], p[2])},${p[1]}` : `v${p[0]},${Math.min(p[1], p[3])}`);

/** Even-odd point in polygon. */
function inPoly(p: number[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const [xi, yi, xj, yj] = [p[i], p[i + 1], p[j], p[j + 1]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Floor cells: in a room rect, or in a corridor polygon and not in a rock polygon. */
function floorCells(l: BattleLayout): Uint8Array {
  const g = new Uint8Array(l.mapW * l.mapH);
  const areas = floorOf(l).areas;
  for (let y = 0; y < l.mapH; y++) {
    for (let x = 0; x < l.mapW; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      let f = false;
      for (const a of areas) {
        if (a.shape === 'rect') {
          if (cx > (a.x as number) && cy > (a.y as number) && cx < (a.x as number) + (a.w as number) && cy < (a.y as number) + (a.h as number)) f = true;
        }
      }
      if (!f) {
        const inCorr = areas.some((a) => a.ref.startsWith('corridor-') && inPoly(a.points as number[], cx, cy));
        const inRock = areas.some((a) => a.ref.startsWith('rock-') && inPoly(a.points as number[], cx, cy));
        f = inCorr && !inRock;
      }
      if (f) g[y * l.mapW + x] = 1;
    }
  }
  return g;
}

/** BFS over floor cells, crossing a cell edge only when no wall is on it (and, with
 * `secretShut`, no secret door). Returns the reached cells. */
function reach(l: BattleLayout, secretShut = false): Uint8Array {
  const f = floorOf(l);
  const W = l.mapW;
  const H = l.mapH;
  const g = floorCells(l);
  const blocked = wallEdges(f);
  if (secretShut) for (const d of f.doors) if (d.secret) blocked.add(doorEdge(d.points));
  const ent = f.notes.find((n) => n.kind === 'entrance') as { x: number; y: number };
  const s = Math.floor(ent.y) * W + Math.floor(ent.x);
  const seen = new Uint8Array(W * H);
  expect(g[s]).toBe(1);
  seen[s] = 1;
  const q = [s];
  while (q.length) {
    const c = q.pop() as number;
    const x = c % W;
    const y = (c / W) | 0;
    const tryGo = (nx: number, ny: number, edge: string) => {
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) return;
      const n = ny * W + nx;
      if (!g[n] || seen[n] || blocked.has(edge)) return;
      seen[n] = 1;
      q.push(n);
    };
    tryGo(x + 1, y, `v${x + 1},${y}`);
    tryGo(x - 1, y, `v${x},${y}`);
    tryGo(x, y + 1, `h${x},${y + 1}`);
    tryGo(x, y - 1, `h${x},${y}`);
  }
  return seen;
}

const rooms = (l: BattleLayout) => floorOf(l).areas.filter((a) => a.ref.startsWith('room-'));

describe('buildDungeon', () => {
  it('golden: the same settings always give the same dungeon', () => {
    const l = buildDungeon(BASE);
    expect(l.summary).toBe('12 rooms, 29 doors (6 secret), 4 traps');
    expect(fnv(JSON.stringify(l))).toBe('08929d00');
  });

  it('is deterministic and seed-sensitive', () => {
    expect(JSON.stringify(gen({}))).toBe(JSON.stringify(gen({})));
    expect(JSON.stringify(gen({ seed: 4243 }))).not.toBe(JSON.stringify(gen({})));
  });

  it('keeps everything on the map, walls and doors on the square grid', () => {
    for (const style of DUNGEON_STYLES) {
      for (const corridors of CORRIDOR_STYLES) {
        for (let seed = 1; seed <= 6; seed++) {
          const l = gen({ seed, style, corridors });
          const f = floorOf(l);
          const inMap = (x: number, y: number) => x >= 0 && y >= 0 && x <= l.mapW && y <= l.mapH;
          for (const a of f.areas) {
            if (a.shape === 'rect') expect(inMap(a.x as number, a.y as number) && inMap((a.x as number) + (a.w as number), (a.y as number) + (a.h as number))).toBe(true);
            else {
              expect(a.shape).toBe('polygon');
              const p = a.points as number[];
              for (let i = 0; i < p.length; i += 2) expect(Number.isInteger(p[i]) && Number.isInteger(p[i + 1]) && inMap(p[i], p[i + 1])).toBe(true);
            }
          }
          for (const w of f.walls) {
            expect(w.length).toBeGreaterThanOrEqual(4);
            for (let i = 0; i < w.length; i += 2) {
              expect(Number.isInteger(w[i]) && Number.isInteger(w[i + 1]) && inMap(w[i], w[i + 1])).toBe(true);
              if (i >= 2) expect(w[i] === w[i - 2] || w[i + 1] === w[i - 1]).toBe(true);
            }
          }
          for (const d of f.doors) {
            const [x0, y0, x1, y1] = d.points;
            expect([x0, y0, x1, y1].every(Number.isInteger)).toBe(true);
            expect(Math.abs(x1 - x0) + Math.abs(y1 - y0)).toBe(1);
            expect(inMap(x0, y0) && inMap(x1, y1)).toBe(true);
          }
          for (const p of [...f.lights, ...f.labels, ...f.props, ...f.notes]) expect(p.x > 0 && p.y > 0 && p.x < l.mapW && p.y < l.mapH).toBe(true);
          for (const p of f.props) {
            expect(p.seed >= 1 && p.seed <= 8).toBe(true);
            expect(['rubble', 'bones', 'cracks', 'puddle', 'rock-cluster', 'mushrooms']).toContain(p.prop);
          }
        }
      }
    }
  });

  it('puts doors on wall-free spans between a room and a corridor', () => {
    for (const corridors of CORRIDOR_STYLES) {
      for (let seed = 1; seed <= 12; seed++) {
        const l = gen({ seed, corridors });
        const f = floorOf(l);
        const walls = wallEdges(f);
        const g = floorCells(l);
        const isRoom = (x: number, y: number) => rooms(l).some((a) => x >= (a.x as number) && y >= (a.y as number) && x < (a.x as number) + (a.w as number) && y < (a.y as number) + (a.h as number));
        const keys = new Set<string>();
        for (const d of f.doors) {
          const k = doorEdge(d.points);
          expect(walls.has(k)).toBe(false);
          expect(keys.has(k)).toBe(false);
          keys.add(k);
          const [x0, y0] = d.points;
          const [a, b]: [number, number][] = d.points[1] === d.points[3] ? [[x0, y0 - 1], [x0, y0]] : [[x0 - 1, y0], [x0, y0]];
          expect(g[a[1] * l.mapW + a[0]] && g[b[1] * l.mapW + b[0]]).toBeTruthy();
          // Exactly one side is a room.
          expect(Number(isRoom(a[0], a[1])) + Number(isRoom(b[0], b[1]))).toBe(1);
        }
      }
    }
  });

  it('reaches every room from the entrance; secret doors only hide dead ends', () => {
    for (const corridors of CORRIDOR_STYLES) {
      for (let seed = 1; seed <= 20; seed++) {
        const l = gen({ seed, corridors, secretDoors: 0.5, rooms: 6 + (seed % 30), widthSq: 30 + (seed % 50), roomSize: (["small", "medium", "large"] as const)[seed % 3] });
        const f = floorOf(l);
        const W = l.mapW;
        const seen = reach(l);
        const g = floorCells(l);
        for (let c = 0; c < g.length; c++) if (g[c]) expect(seen[c]).toBe(1);
        // Secret doors shut: unreached rooms must each touch a secret door.
        const shut = reach(l, true);
        for (const r of rooms(l)) {
          const c = (r.y as number) * W + (r.x as number);
          if (shut[c]) continue;
          const touches = f.doors.some((d) => d.secret && d.points[0] >= (r.x as number) && d.points[0] <= (r.x as number) + (r.w as number) && d.points[1] >= (r.y as number) && d.points[1] <= (r.y as number) + (r.h as number));
          expect(touches).toBe(true);
        }
      }
    }
  });

  it('scales with the settings', () => {
    const big = { widthSq: 90, heightSq: 90 };
    expect(rooms(gen({ ...big, rooms: 20 })).length).toBeGreaterThan(rooms(gen({ ...big, rooms: 5 })).length);
    expect(rooms(gen({ ...big, rooms: 5 })).length).toBe(5);
    const traps = (t: number) => floorOf(gen({ ...big, rooms: 16, traps: t })).notes.filter((n) => n.kind === 'trap').length;
    expect(traps(0)).toBe(0);
    expect(traps(3)).toBeGreaterThan(traps(1));
    expect(floorOf(gen({ secretDoors: 0 })).doors.some((d) => d.secret)).toBe(false);
    expect(floorOf(gen({ lit: 0 })).lights.length).toBe(0);
    expect(floorOf(gen({ lit: 1 })).lights.length).toBeGreaterThanOrEqual(rooms(gen({ lit: 1 })).length);
    const doors = (loops: number) => floorOf(gen({ ...big, rooms: 16, loops })).doors.length;
    expect(doors(1)).toBeGreaterThan(doors(0));
    // Room labels are 1..n.
    const l = gen({});
    expect(floorOf(l).labels.map((x) => x.text).sort((a, b) => +a - +b)).toEqual(rooms(l).map((_, i) => String(i + 1)));
    // Style picks the lights and floors.
    const crypt = floorOf(gen({ style: 'crypt', lit: 1 }));
    expect(crypt.lights.every((x) => x.kind === 'candle')).toBe(true);
    expect(floorOf(gen({ style: 'mine' })).areas.every((a) => a.material === 'dirt')).toBe(true);
  });

  it('fits fewer rooms when they do not fit', () => {
    const l = gen({ widthSq: 12, heightSq: 12, rooms: 40, roomSize: 'large' });
    expect(rooms(l).length).toBeGreaterThanOrEqual(1);
    expect(rooms(l).length).toBeLessThan(10);
  });

  it('keeps the shape count modest and runs fast on a 120 x 120 map', () => {
    const t0 = performance.now();
    const l = gen({ widthSq: 120, heightSq: 120, rooms: 40, corridors: 'winding', loops: 1, roomSize: 'small' });
    const ms = performance.now() - t0;
    expect(floorOf(l).areas.length).toBeLessThan(200);
    expect(ms).toBeLessThan(200);
  });
});
