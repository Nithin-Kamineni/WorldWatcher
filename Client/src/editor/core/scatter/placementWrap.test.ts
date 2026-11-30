/** Plan/10 GLB7: scatter on globe (equirect) maps - candidate cells wrap at the seam. Flat goldens
 * live (unchanged) in placement.test.ts. */
import { describe, expect, it } from 'vitest';
import { prepareScatter, runScatterJobCpu, wrapBlockers, type ScatterJobInput } from './job';
import { acceptedCells, greedyFinish, hashObjects, lubyRound, normalizeScatterParams, scatterGrid, scatterHash, scatterObject, UNITS } from './placement';

function job(over: Omit<Partial<ScatterJobInput>, 'params'> & { params?: Partial<ScatterJobInput['params']> } = {}): ScatterJobInput {
  return {
    canvas: { width: 2000, height: 1000 },
    region: { kind: 'rect', x: 0, y: 0, w: 2000, h: 1000 },
    clip: 'all',
    land: null,
    blockers: new Float64Array(0),
    wrapX: true,
    ...over,
    params: normalizeScatterParams({ seed: 11, spacing: 24, assets: ['a', 'b'], ...over.params }),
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

/** Smallest squared distance (units) between two anchors, x wrapped at `W` px when given. */
function closest(objs: Array<{ x: number; y: number }>, W?: number): number {
  let best = Infinity;
  const Wu = W === undefined ? 0 : Math.round(W * UNITS);
  for (let a = 0; a < objs.length; a++)
    for (let b = a + 1; b < objs.length; b++) {
      let ex = Math.round((objs[a].x - objs[b].x) * UNITS);
      if (Wu) {
        if (ex > Wu / 2) ex -= Wu;
        if (ex < -Wu / 2) ex += Wu;
      }
      const ey = Math.round((objs[a].y - objs[b].y) * UNITS);
      best = Math.min(best, ex * ex + ey * ey);
    }
  return best;
}

describe('scatter on a globe map (seam wrap)', () => {
  it('a whole-map fill keeps the spacing across the seam (whole and partial last column)', () => {
    // 2000 px = 32000 units: spacing 25 (C 200) divides it; 24 (C 192) leaves a partial column.
    for (const spacing of [24, 25, 7.3]) {
      const W = 2000;
      const objs = objectsOf(job({ params: { spacing }, region: { kind: 'rect', x: 0, y: 0, w: W, h: 300 }, canvas: { width: W, height: 300 } }));
      expect(objs.length).toBeGreaterThan(50);
      const D2 = Math.round(spacing * UNITS) ** 2;
      // Only pairs near the seam can break it - check those exhaustively.
      const edge = objs.filter((o) => o.x < 3 * spacing || o.x > W - 3 * spacing);
      expect(edge.some((o) => o.x < spacing)).toBe(true);
      expect(edge.some((o) => o.x > W - spacing)).toBe(true);
      expect(closest(edge, W)).toBeGreaterThanOrEqual(D2);
      expect(objs.every((o) => o.x >= 0 && o.x < W)).toBe(true);
    }
  });

  it('flat (no wrap) would break the spacing across the seam - the case this fixes', () => {
    const W = 2000;
    const flat = objectsOf(job({ wrapX: false, params: { spacing: 24 }, canvas: { width: W, height: 300 }, region: { kind: 'rect', x: 0, y: 0, w: W, h: 300 } }));
    const edge = flat.filter((o) => o.x < 72 || o.x > W - 72);
    expect(closest(edge, W)).toBeLessThan(Math.round(24 * UNITS) ** 2);
  });

  it('a brush circle across the seam fills both edges, and matches a flat dab away from it', () => {
    const W = 2000;
    const dab = objectsOf(job({ region: { kind: 'circle', x: 10, y: 500, r: 120 } }));
    expect(dab.some((o) => o.x > W - 100)).toBe(true);
    expect(dab.some((o) => o.x < 100)).toBe(true);
    for (const o of dab) {
      let dx = o.x - 10;
      if (dx > W / 2) dx -= W;
      expect(Math.hypot(dx, o.y - 500)).toBeLessThanOrEqual(120);
    }
    expect(closest(dab, W)).toBeGreaterThanOrEqual(Math.round(24 * UNITS) ** 2);
    // Away from the seam a globe dab is exactly the flat dab: ids, positions, everything.
    const mid = { region: { kind: 'circle' as const, x: 1000, y: 500, r: 150 } };
    expect(hashObjects(objectsOf(job(mid)))).toBe(hashObjects(objectsOf(job({ ...mid, wrapX: false }))));
  });

  it('blockers across the seam count (wrapBlockers)', () => {
    const W = 2000;
    expect(Array.from(wrapBlockers(new Float64Array([5, 50, 1000, 60, 1990, 70]), 24, W))).toEqual([5, 50, 1000, 60, 1990, 70, 2005, 50, -10, 70]);
    const objs = objectsOf(job({ region: { kind: 'circle', x: 1990, y: 500, r: 60 }, blockers: new Float64Array([3, 500]) }));
    expect(objs.length).toBeGreaterThan(0);
    for (const o of objs) {
      let dx = o.x - 3;
      if (dx > W / 2) dx -= W;
      expect(Math.hypot(dx, o.y - 500)).toBeGreaterThanOrEqual(24);
    }
  });

  it('a connected land patch floods across the seam', () => {
    // 1024 x 512 map, land = a band across x = 0 / W (x < 100 or x >= 924), all rows.
    const tile = new Uint8Array(512 * 512);
    for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) tile[y * 512 + x] = x < 50 || x >= 462 ? 255 : 0;
    const input = job({
      canvas: { width: 1024, height: 1024 },
      land: { scale: 0.5, tileSize: 512, tiles: [[0, tile]] },
      region: { kind: 'connected', x: 20, y: 300 },
      clip: 'land',
      params: { spacing: 16 },
    });
    const objs = objectsOf(input);
    expect(objs.some((o) => o.x < 100)).toBe(true);
    expect(objs.some((o) => o.x >= 924)).toBe(true);
    const flat = objectsOf({ ...input, wrapX: false });
    expect(flat.every((o) => o.x < 100)).toBe(true);
  });

  it('parallel rounds converge to the greedy result on a wrapped (cyclic) rect', () => {
    const p = normalizeScatterParams({ seed: 5, spacing: 9, density: 0.7, assets: ['a'] });
    const prep = prepareScatter(job({ params: p, canvas: { width: 400, height: 120 }, region: { kind: 'rect', x: 0, y: 0, w: 400, h: 120 } }))!;
    expect(prep.cand.wrap?.cyclic).toBe(true);
    const elig = prep.elig.map((v, i) => (scatterHash(i, 9, 2) % 6 === 0 ? 0 : v));
    const g = prep.grid;
    const greedy = elig.slice();
    greedyFinish(g, prep.cand, greedy);
    const luby = elig.slice();
    let rounds = 0;
    while (lubyRound(g, prep.cand, luby) > 0) rounds++;
    expect(rounds).toBeLessThan(40);
    expect(Array.from(acceptedCells(g, prep.cand.rect, luby, prep.cand.wrap))).toEqual(Array.from(acceptedCells(g, prep.cand.rect, greedy, prep.cand.wrap)));
  });

  it('equirect golden hashes pin the wrapped generator', () => {
    const goldens = {
      globeFill: hashObjects(objectsOf(job())),
      seamDab: hashObjects(objectsOf(job({ params: { seed: 77, spacing: 13, scaleJitter: 0.3 }, region: { kind: 'circle', x: 1995, y: 400, r: 90 } }))),
    };
    // Changing these means every saved globe scatter changes - do it on purpose.
    expect(goldens).toEqual({ globeFill: '9b7e5fdb', seamDab: '7fbcae4a' });
  });
});
