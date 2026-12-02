import { describe, expect, it } from 'vitest';
import { buildCave } from './cave';
import { CAVE_DEFAULTS } from './settings';
import type { BattleFloorPlan, BattleLayout, CaveSettings } from './types';

function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const BASE: CaveSettings = { ...CAVE_DEFAULTS, seed: 777, widthSq: 40, heightSq: 30 };
const gen = (p: Partial<CaveSettings>) => buildCave({ ...BASE, ...p });
const floorOf = (l: BattleLayout): BattleFloorPlan => l.floors[0];

function inPoly(p: number[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const [xi, yi, xj, yj] = [p[i], p[i + 1], p[j], p[j + 1]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Proper intersection of two segments. */
function crosses(a: number[], b: number[]): boolean {
  const o = (p: number[], q: number[], r: number[]) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  const [p1, p2, p3, p4] = [[a[0], a[1]], [a[2], a[3]], [b[0], b[1]], [b[2], b[3]]];
  return o(p1, p2, p3) * o(p1, p2, p4) < 0 && o(p3, p4, p1) * o(p3, p4, p2) < 0;
}

const STEP = 0.25;

/** Floor samples (every STEP squares): inside a cave polygon, outside every pillar. Flood from
 * the start point; returns [floor samples, reached samples]. */
function flood(l: BattleLayout, sx: number, sy: number): [number, number] {
  const f = floorOf(l);
  const caves = f.areas.filter((a) => a.ref.startsWith('cave-')).map((a) => a.points as number[]);
  const pillars = f.areas.filter((a) => a.ref.startsWith('pillar-')).map((a) => a.points as number[]);
  const GW = Math.round(l.mapW / STEP);
  const GH = Math.round(l.mapH / STEP);
  const floor = new Uint8Array(GW * GH);
  let total = 0;
  for (let y = 0; y < GH; y++) {
    for (let x = 0; x < GW; x++) {
      const px = (x + 0.5) * STEP;
      const py = (y + 0.5) * STEP;
      if (caves.some((p) => inPoly(p, px, py)) && !pillars.some((p) => inPoly(p, px, py))) {
        floor[y * GW + x] = 1;
        total++;
      }
    }
  }
  const s = Math.floor(sy / STEP) * GW + Math.floor(sx / STEP);
  expect(floor[s]).toBe(1);
  const seen = new Uint8Array(GW * GH);
  seen[s] = 1;
  const q = [s];
  let reached = 1;
  while (q.length) {
    const c = q.pop() as number;
    const x = c % GW;
    for (const n of [x > 0 ? c - 1 : -1, x < GW - 1 ? c + 1 : -1, c - GW, c + GW]) {
      if (n < 0 || n >= GW * GH || !floor[n] || seen[n]) continue;
      seen[n] = 1;
      reached++;
      q.push(n);
    }
  }
  return [total, reached];
}

describe('buildCave', () => {
  it('golden: the same settings always give the same cave', () => {
    const l = buildCave(BASE);
    expect(l.summary).toBe('463 squares of cave, 4 chambers, 2 pools, 1 level of ledges, 1 pillar');
    expect(fnv(JSON.stringify(l))).toBe('02a75298');
  });

  it('is deterministic and seed-sensitive', () => {
    expect(JSON.stringify(gen({}))).toBe(JSON.stringify(gen({})));
    expect(JSON.stringify(gen({ seed: 778 }))).not.toBe(JSON.stringify(gen({})));
  });

  it('is one cave, in bounds, reachable from the cave mouth', () => {
    for (let seed = 1; seed <= 8; seed++) {
      const openness = (seed % 4) / 3;
      const twistiness = ((seed * 7) % 5) / 4;
      const l = gen({ seed, openness, twistiness, water: 0.5, levels: seed % 4, fungus: 0.5 });
      const f = floorOf(l);
      const inMap = (x: number, y: number) => x >= 0 && y >= 0 && x <= l.mapW && y <= l.mapH;
      for (const a of f.areas) {
        expect(a.shape).toBe('polygon');
        const p = a.points as number[];
        expect(p.length).toBeGreaterThanOrEqual(6);
        for (let i = 0; i < p.length; i += 2) expect(inMap(p[i], p[i + 1])).toBe(true);
      }
      for (const w of f.walls) for (let i = 0; i < w.length; i += 2) expect(inMap(w[i], w[i + 1])).toBe(true);
      for (const p of [...f.lights, ...f.labels, ...f.props, ...f.notes]) expect(p.x > 0 && p.y > 0 && p.x < l.mapW && p.y < l.mapH).toBe(true);
      expect(f.areas.filter((a) => a.ref.startsWith('cave-')).length).toBe(1);

      const ent = f.notes.find((n) => n.kind === 'entrance');
      expect(ent).toBeDefined();
      const [total, reached] = flood(l, (ent as { x: number }).x, (ent as { y: number }).y);
      expect(reached).toBe(total);

      // The mouth is open: a straight line from it out to the nearest map edge crosses no wall.
      const { x, y } = ent as { x: number; y: number };
      const out = x <= 1 ? [x, y, -1, y] : y <= 1 ? [x, y, x, -1] : x >= l.mapW - 1 ? [x, y, l.mapW + 1, y] : [x, y, x, l.mapH + 1];
      for (const w of f.walls) for (let i = 0; i + 3 < w.length; i += 2) expect(crosses(out, w.slice(i, i + 4))).toBe(false);
    }
  });

  it('walls follow every outline and do not cross each other', () => {
    const l = gen({ seed: 31, twistiness: 0.9 });
    const segs: number[][] = [];
    for (const w of floorOf(l).walls) for (let i = 0; i + 3 < w.length; i += 2) segs.push(w.slice(i, i + 4));
    for (let i = 0; i < segs.length; i++) for (let j = i + 2; j < segs.length; j++) expect(crosses(segs[i], segs[j])).toBe(false);
  });

  it('keeps point counts sane', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const f = floorOf(gen({ seed, twistiness: seed / 6, water: 1, levels: 3 }));
      const pts = f.areas.reduce((t, a) => t + (a.points as number[]).length / 2, 0) + f.walls.reduce((t, w) => t + w.length / 2, 0);
      expect(pts).toBeLessThan(3000);
    }
  });

  it('scales with the settings', () => {
    const count = (l: BattleLayout, pre: string) => floorOf(l).areas.filter((a) => a.ref.startsWith(pre)).length;
    const floorSq = (l: BattleLayout) => Number(l.summary.split(' ')[0]);
    expect(count(gen({ water: 0 }), 'pool-')).toBe(0);
    expect(count(gen({ water: 1 }), 'pool-')).toBeGreaterThan(0);
    expect(count(gen({ levels: 0 }), 'ledge-')).toBe(0);
    const l3 = gen({ levels: 3 });
    expect(floorOf(l3).areas.some((a) => a.ref.startsWith('ledge-') && a.border?.style === 'cliff')).toBe(true);
    expect(floorOf(gen({ fungus: 0 })).props.some((p) => p.prop === 'mushrooms')).toBe(false);
    expect(floorOf(gen({ fungus: 0 })).lights.length).toBe(0);
    const lush = floorOf(gen({ fungus: 1 }));
    expect(lush.props.filter((p) => p.prop === 'mushrooms').length).toBeGreaterThan(3);
    expect(lush.lights.every((x) => x.kind === 'fungus')).toBe(true);
    let open = 0;
    let tight = 0;
    for (let seed = 1; seed <= 5; seed++) {
      open += floorSq(gen({ seed, openness: 1 }));
      tight += floorSq(gen({ seed, openness: 0 }));
    }
    expect(open).toBeGreaterThan(tight);
    const closed = floorOf(gen({ entrance: false }));
    expect(closed.notes.some((n) => n.kind === 'entrance')).toBe(false);
    // No entrance: the cave never touches the map edge, so every wall is a closed loop.
    for (const w of closed.walls) expect([w[0], w[1]]).toEqual([w[w.length - 2], w[w.length - 1]]);
    const labels = floorOf(gen({ widthSq: 60, heightSq: 50 })).labels;
    expect(labels.length).toBeGreaterThanOrEqual(2);
    expect(labels.length).toBeLessThanOrEqual(4);
  });

  it('runs fast on a 120 x 120 map', () => {
    gen({ widthSq: 120, heightSq: 120, seed: 3 });
    const t0 = performance.now();
    gen({ widthSq: 120, heightSq: 120, seed: 4, water: 0.6, levels: 3, fungus: 0.6 });
    expect(performance.now() - t0).toBeLessThan(300);
  });
});
