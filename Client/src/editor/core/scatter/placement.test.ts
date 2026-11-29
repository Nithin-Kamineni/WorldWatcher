import { describe, expect, it } from 'vitest';
import { runScatterJobCpu, prepareScatter, type ScatterJobInput } from './job';
import { acceptedCells, candidatesFor, greedyFinish, hashObjects, lubyRound, normalizeScatterParams, scatterGrid, scatterHash, scatterObject, UNITS, type CellRect } from './placement';

const canvas = { width: 4096, height: 2048 };

function job(over: Omit<Partial<ScatterJobInput>, 'params'> & { params?: Partial<ScatterJobInput['params']> } = {}): ScatterJobInput {
  return {
    canvas,
    region: { kind: 'rect', x: 0, y: 0, w: 1024, h: 1024 },
    clip: 'all',
    land: null,
    blockers: new Float64Array(0),
    ...over,
    params: normalizeScatterParams({ seed: 7, spacing: 24, assets: ['a', 'b', 'c'], ...over.params }),
  };
}

function objectsOf(input: ScatterJobInput) {
  const out = runScatterJobCpu(input);
  const p = normalizeScatterParams(input.params);
  const g = scatterGrid(p);
  const objs = [];
  for (let i = 0; i < out.cells.length; i += 2) objs.push(scatterObject(p, g, out.cells[i], out.cells[i + 1]));
  return objs;
}

describe('scatter placement', () => {
  it('hash matches the reference values (pins the GLSL twin too)', () => {
    expect([scatterHash(0, 0, 0), scatterHash(1, 2, 3), scatterHash(-5, 77, 0xdeadbeef)]).toEqual([0, 1631111411, 3947517732]);
  });

  it('never places two anchors closer than the spacing', () => {
    for (const spacing of [6, 24, 90]) {
      const objs = objectsOf(job({ params: { spacing } }));
      expect(objs.length).toBeGreaterThan(10);
      const D2 = Math.round(spacing * UNITS) ** 2;
      const buckets = new Map<string, typeof objs>();
      for (const o of objs) {
        const k = `${Math.floor(o.x / spacing)},${Math.floor(o.y / spacing)}`;
        buckets.set(k, [...(buckets.get(k) ?? []), o]);
      }
      let closest = Infinity;
      for (const o of objs) {
        const bx = Math.floor(o.x / spacing);
        const by = Math.floor(o.y / spacing);
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++)
            for (const q of buckets.get(`${bx + dx},${by + dy}`) ?? []) {
              if (q === o) continue;
              // Integer units: exact.
              closest = Math.min(closest, Math.round((o.x - q.x) * UNITS) ** 2 + Math.round((o.y - q.y) * UNITS) ** 2);
            }
      }
      expect(closest).toBeGreaterThanOrEqual(D2);
    }
  });

  it('density lands in the expected band and scales with the density option', () => {
    const area = 1024 * 1024;
    const full = objectsOf(job({ params: { spacing: 24 } })).length;
    const perD2 = (full * 24 * 24) / area;
    // Greedy MIS over ~4 candidates per D^2 packs to ~0.6/D^2 (max hexagonal packing is 1.15).
    expect(perD2).toBeGreaterThan(0.5);
    expect(perD2).toBeLessThan(0.75);
    const half = objectsOf(job({ params: { spacing: 24, density: 0.5 } })).length;
    expect(half / full).toBeGreaterThan(0.45);
    expect(half / full).toBeLessThan(0.55);
    expect(objectsOf(job({ params: { density: 0 } })).length).toBe(0);
  });

  it('is a pure function of whole-map position: any rect sees the same candidates', () => {
    const g = scatterGrid(normalizeScatterParams({ seed: 7, spacing: 24 }));
    const big = candidatesFor(g, { gx0: 0, gy0: 0, w: 100, h: 80 });
    const small = candidatesFor(g, { gx0: 37, gy0: 21, w: 9, h: 5 });
    for (let j = 0; j < 5; j++)
      for (let k = 0; k < 9; k++) {
        const bi = (21 + j) * 100 + 37 + k;
        const si = j * 9 + k;
        expect([small.x[si], small.y[si], small.prio[si]]).toEqual([big.x[bi], big.y[bi], big.prio[bi]]);
      }
    const whole = objectsOf(job());
    expect(new Set(whole.map((o) => o.id)).size).toBe(whole.length);
  });

  it('parallel rounds converge to the greedy result (the GPU algorithm)', () => {
    const p = normalizeScatterParams({ seed: 99, spacing: 10, density: 0.8, assets: ['a'] });
    const g = scatterGrid(p);
    const rect: CellRect = { gx0: 13, gy0: 40, w: 90, h: 70 };
    const cand = candidatesFor(g, rect);
    const elig = new Uint8Array(rect.w * rect.h);
    for (let i = 0; i < elig.length; i++) elig[i] = scatterHash(i, 3, 5) % 5 === 0 ? 0 : 1;
    const greedy = elig.slice();
    greedyFinish(g, cand, greedy);
    // Luby fully.
    const luby = elig.slice();
    let rounds = 0;
    while (lubyRound(g, cand, luby) > 0) rounds++;
    expect(rounds).toBeLessThan(40);
    expect(Array.from(acceptedCells(g, rect, luby))).toEqual(Array.from(acceptedCells(g, rect, greedy)));
    // A few rounds, then the CPU finishes (the GPU path's hand-off).
    const mixed = elig.slice();
    lubyRound(g, cand, mixed);
    lubyRound(g, cand, mixed);
    greedyFinish(g, cand, mixed);
    expect(Array.from(acceptedCells(g, rect, mixed))).toEqual(Array.from(acceptedCells(g, rect, greedy)));
  });

  it('respects blockers, circles, clip and the limit', () => {
    const blockers = new Float64Array([512, 512]);
    const objs = objectsOf(job({ region: { kind: 'circle', x: 512, y: 512, r: 200 }, blockers }));
    for (const o of objs) {
      expect(Math.hypot(o.x - 512, o.y - 512)).toBeLessThanOrEqual(200);
      expect(Math.hypot(o.x - 512, o.y - 512)).toBeGreaterThanOrEqual(24);
    }
    const limited = runScatterJobCpu(job({ region: { kind: 'circle', x: 512, y: 512, r: 200 }, limit: 5 }));
    expect(limited.cells.length).toBe(10);
    // Land clip: a land mask with only the left tile set.
    const tile = new Uint8Array(512 * 512).fill(255);
    const land = { scale: 0.5, tileSize: 512, tiles: [[0, tile]] as Array<[number, Uint8Array]> };
    const onLand = objectsOf(job({ clip: 'land', land, region: { kind: 'rect', x: 0, y: 0, w: 2048, h: 1024 } }));
    expect(onLand.length).toBeGreaterThan(0);
    expect(onLand.every((o) => o.x < 1024 && o.y < 1024)).toBe(true);
    const water = objectsOf(job({ clip: 'water', land, region: { kind: 'rect', x: 0, y: 0, w: 2048, h: 1024 } }));
    expect(water.every((o) => o.x >= 1024 || o.y >= 1024)).toBe(true);
    // Connected: the island under the point.
    const conn = objectsOf(job({ land, region: { kind: 'connected', x: 100, y: 100 } }));
    expect(conn.length).toBe(onLand.length);
    expect(conn.every((o) => o.x < 1024 && o.y < 1024)).toBe(true);
  });

  it('polygon regions keep anchors inside the lasso', () => {
    const tri = [[{ x: 100, y: 100 }, { x: 900, y: 100 }, { x: 100, y: 900 }]];
    const objs = objectsOf(job({ region: { kind: 'paths', paths: tri } }));
    expect(objs.length).toBeGreaterThan(100);
    for (const o of objs) expect(o.x + o.y).toBeLessThanOrEqual(1000 + 2);
  });

  it('golden hashes pin the generator', () => {
    const goldens = {
      forest: hashObjects(objectsOf(job())),
      sparseJitter: hashObjects(objectsOf(job({ params: { seed: 12345, spacing: 40, density: 0.6, scaleJitter: 0.4, rotJitter: 30, flipChance: 0.3 } }))),
      lassoLand: hashObjects(
        objectsOf(
          job({
            params: { seed: 3, spacing: 12, assets: ['m1', 'm2'] },
            clip: 'land',
            land: { scale: 0.5, tileSize: 512, tiles: [[0, new Uint8Array(512 * 512).map((_, i) => ((i % 512) + (i >> 9) < 600 ? 255 : 0))]] },
            region: { kind: 'paths', paths: [[{ x: 50, y: 50 }, { x: 1000, y: 80 }, { x: 600, y: 900 }, { x: 40, y: 700 }]] },
          }),
        ),
      ),
    };
    // Changing these means every saved seed scatters differently - do it on purpose.
    expect(goldens).toEqual({ forest: '50adcba7', sparseJitter: 'cca5315c', lassoLand: '0114787b' });
  });

  it('a 1024x1024 fill at 8 px spacing stays fast on the CPU', () => {
    const t0 = performance.now();
    const p = prepareScatter(job({ params: { spacing: 8 } }));
    const out = runScatterJobCpu(job({ params: { spacing: 8 } }));
    expect(p!.cand.x.length).toBeGreaterThan(60000);
    expect(out.cells.length / 2).toBeGreaterThan(5000);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});
