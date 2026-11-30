/** Plan/10 GLB-S3: scatter regions that wrap on a globe (equirect) map - lasso / polygon and box
 * regions drawn past an edge, the spherical-cap brush region - and the wrapped GPU selection's
 * hand-off (the self-test's globe cases run through the CPU twin of the shader's rounds). The flat
 * goldens in placement.test.ts and the GLB7 ones in placementWrap.test.ts are unchanged. */
import { describe, expect, it } from 'vitest';
import { sphereDistance } from '../../../engine/sphereCap';
import { wrapSelfTestCases } from './gpuSelect';
import { prepareScatter, runScatterJobCpu, type ScatterJobInput } from './job';
import { acceptedCells, greedyFinish, hashObjects, lubyRound, normalizeScatterParams, scatterGrid, scatterObject } from './placement';

const W = 2000;
const H = 1000;

function job(over: Omit<Partial<ScatterJobInput>, 'params'> & { params?: Partial<ScatterJobInput['params']> } = {}): ScatterJobInput {
  return {
    canvas: { width: W, height: H },
    region: { kind: 'rect', x: 0, y: 0, w: W, h: H },
    clip: 'all',
    land: null,
    blockers: new Float64Array(0),
    wrapX: true,
    ...over,
    params: normalizeScatterParams({ seed: 3, spacing: 12, assets: ['a', 'b'], ...over.params }),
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

/** A lasso drawn across the seam, unwrapped (x runs past W): a quad from x = W - 150 to W + 150. */
const SEAM_QUAD = [
  [
    { x: W - 150, y: 300 },
    { x: W + 150, y: 300 },
    { x: W + 150, y: 500 },
    { x: W - 150, y: 500 },
  ],
];

describe('lasso / polygon / box regions wrap on a globe map', () => {
  it('a polygon across the seam fills both edges and nothing between', () => {
    const objs = objectsOf(job({ region: { kind: 'paths', paths: SEAM_QUAD } }));
    expect(objs.some((o) => o.x > W - 150 && o.x < W)).toBe(true);
    expect(objs.some((o) => o.x >= 0 && o.x < 150)).toBe(true);
    for (const o of objs) {
      expect(o.x < 151 || o.x > W - 151, String(o.x)).toBe(true);
      expect(o.y).toBeGreaterThanOrEqual(300 - 2);
      expect(o.y).toBeLessThanOrEqual(500 + 2);
    }
    // Flat, the same polygon is clipped at the canvas edge: only the left... nothing past W.
    const flat = objectsOf(job({ wrapX: false, region: { kind: 'paths', paths: SEAM_QUAD } }));
    expect(flat.some((o) => o.x < 150)).toBe(false);
  });

  it('the same polygon drawn from the other side (x < 0) gives the same objects', () => {
    const left = SEAM_QUAD.map((p) => p.map((q) => ({ x: q.x - W, y: q.y })));
    const a = objectsOf(job({ region: { kind: 'paths', paths: SEAM_QUAD } }));
    const b = objectsOf(job({ region: { kind: 'paths', paths: left } }));
    const key = (o: { id: string }) => o.id;
    expect(b.map(key).sort()).toEqual(a.map(key).sort());
  });

  it('a box past the right edge wraps too', () => {
    const objs = objectsOf(job({ region: { kind: 'rect', x: W - 60, y: 100, w: 160, h: 100 } }));
    expect(objs.some((o) => o.x < 100)).toBe(true);
    expect(objs.some((o) => o.x > W - 60)).toBe(true);
    expect(objs.every((o) => o.x < 101 || o.x > W - 61)).toBe(true);
  });

  it('the wrapped regions keep the spacing across the seam', () => {
    const objs = objectsOf(job({ region: { kind: 'paths', paths: SEAM_QUAD } }));
    const D = 12;
    for (let a = 0; a < objs.length; a++)
      for (let b = a + 1; b < objs.length; b++) {
        let dx = Math.abs(objs[a].x - objs[b].x);
        if (dx > W / 2) dx = W - dx;
        expect(Math.hypot(dx, objs[a].y - objs[b].y)).toBeGreaterThanOrEqual(D - 1e-6);
      }
  });
});

describe('the spherical-cap brush region', () => {
  it('every object is within r on the sphere; at 70° the cap reaches past the latitude ellipse poleward', () => {
    const y = ((90 - 70) / 180) * H;
    const r = 60;
    const objs = objectsOf(job({ region: { kind: 'circle', x: 1000, y, r, sphere: true }, params: { spacing: 4 } }));
    expect(objs.length).toBeGreaterThan(50);
    for (const o of objs) expect(sphereDistance(1000, y, o.x, o.y, W, H)).toBeLessThanOrEqual(r + 1e-9);
    // Points the axis-aligned ellipse (rx = r / cos 70°) would have missed.
    const sx = 1 / Math.cos((70 * Math.PI) / 180);
    const outside = objs.filter((o) => ((o.x - 1000) / sx) ** 2 + (o.y - y) ** 2 > r * r);
    expect(outside.length).toBeGreaterThan(0);
    expect(outside.every((o) => o.y < y)).toBe(true); // all on the poleward side
  });

  it('over the pole the cap spans every longitude, across the seam', () => {
    const objs = objectsOf(job({ region: { kind: 'circle', x: 100, y: 10, r: 40, sphere: true }, params: { spacing: 6 } }));
    expect(objs.some((o) => o.x > 900 && o.x < 1100)).toBe(true); // the far side of the pole
    expect(objs.some((o) => o.x > W - 100)).toBe(true); // across the seam
    for (const o of objs) expect(sphereDistance(100, 10, o.x, o.y, W, H)).toBeLessThanOrEqual(40 + 1e-9);
  });

  it('is deterministic (golden)', () => {
    const a = hashObjects(objectsOf(job({ region: { kind: 'circle', x: 1990, y: 150, r: 70, sphere: true }, params: { seed: 41, spacing: 9 } })));
    expect(hashObjects(objectsOf(job({ region: { kind: 'circle', x: 1990, y: 150, r: 70, sphere: true }, params: { seed: 41, spacing: 9 } })))).toBe(a);
    expect({ seamCap: a }).toMatchInlineSnapshot(`
      {
        "seamCap": "332008a9",
      }
    `);
  });
});

describe('the GPU selection on globe candidates (its CPU twin)', () => {
  it('the self-test globe cases: K Luby rounds then greedyFinish = the greedy set, for every K', () => {
    for (const wc of wrapSelfTestCases()) {
      expect(wc.c.wrap).toBeDefined();
      const ref = wc.elig.slice();
      greedyFinish(wc.g, wc.c, ref);
      for (const K of [0, 1, 2, 5, 40]) {
        const st = wc.elig.slice();
        for (let k = 0; k < K; k++) lubyRound(wc.g, wc.c, st);
        greedyFinish(wc.g, wc.c, st);
        expect(Array.from(st), `${wc.name} K=${K}`).toEqual(Array.from(ref));
      }
    }
  });

  it('a lasso fill across the seam: rounds + hand-off = the CPU job, cells mapped to real columns', () => {
    const input = job({ region: { kind: 'paths', paths: SEAM_QUAD }, params: { spacing: 5 } });
    const p = prepareScatter(input)!;
    expect(p.cand.wrap).toBeDefined();
    const st = p.elig.slice();
    for (let k = 0; k < 3; k++) lubyRound(p.grid, p.cand, st);
    greedyFinish(p.grid, p.cand, st);
    const cpu = runScatterJobCpu(input);
    expect(Array.from(acceptedCells(p.grid, p.cand.rect, st, p.cand.wrap))).toEqual(Array.from(cpu.cells));
  });
});
