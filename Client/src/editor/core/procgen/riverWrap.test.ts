/** Plan/10 GLB7 (checklist GLB-S1): rivers and lakes across the left-right seam of a globe
 * (equirect) map. Flat goldens are unchanged in river.test.ts / lake.test.ts. */
import { describe, expect, it } from 'vitest';
import { SparseMaskTiles } from '../../../engine/maskTiles';
import { lakeJob } from './applyLake';
import { lakeRegion, lakeWrapShifts, normalizeLakeParams } from './lake';
import { buildRiverStroke, normalizeRiverParams, planRiver, RIVER_DEFAULTS, riverShifts, runRiverJob, unwrapRiverPoints, type RiverGeometry } from './river';

const W = 2048;
const G: RiverGeometry = { width: W, height: 1024, scale: 0.5, tileSize: 512, wrapX: true };
const params = (seed = 7) => normalizeRiverParams({ ...RIVER_DEFAULTS, width: 24, roughness: 0.8, seed });
/** Source near the right edge, then across the seam to the left side. */
const SEAM_COURSE = [
  { x: 1700, y: 300 },
  { x: 1950, y: 420 },
  { x: 120, y: 520 },
  { x: 400, y: 640 },
];

function fnv(tiles: Array<[number, Uint8Array]>): string {
  let h = 0x811c9dc5;
  for (const [k, t] of [...tiles].sort((a, b) => a[0] - b[0])) {
    h = Math.imul(h ^ k, 0x01000193);
    for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t[i], 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** The mask as a whole-map array (mask px). */
function assemble(tiles: Array<[number, Uint8Array]>, g: RiverGeometry): { w: number; h: number; px: Uint8Array } {
  const w = Math.ceil(g.width * g.scale);
  const h = Math.ceil(g.height * g.scale);
  const px = new Uint8Array(w * h);
  for (const [k, t] of tiles) {
    const tx = k % 65536;
    const ty = Math.floor(k / 65536);
    for (let y = 0; y < g.tileSize; y++)
      for (let x = 0; x < g.tileSize; x++) {
        const mx = tx * g.tileSize + x;
        const my = ty * g.tileSize + y;
        if (mx < w && my < h) px[my * w + mx] = t[y * g.tileSize + x];
      }
  }
  return { w, h, px };
}

describe('rivers on a globe map', () => {
  it('unwraps the course the short way round', () => {
    expect(unwrapRiverPoints(SEAM_COURSE, W).map((p) => p.x)).toEqual([1700, 1950, 2168, 2448]);
    // A course that never comes near the seam is untouched.
    expect(unwrapRiverPoints([{ x: 100, y: 0 }, { x: 900, y: 0 }], W).map((p) => p.x)).toEqual([100, 900]);
    // Flat geometry: no shifts besides 0.
    expect(riverShifts({ bounds: { x0: 1900, y0: 0, x1: 2300, y1: 10 } }, { ...G, wrapX: undefined })).toEqual([0]);
    expect(riverShifts({ bounds: { x0: 1900, y0: 0, x1: 2300, y1: 10 } }, G)).toEqual([0, -W]);
    expect(riverShifts({ bounds: { x0: -50, y0: 0, x1: 300, y1: 10 } }, G)).toEqual([0, W]);
  });

  it('a river crossing the seam writes both edges, continuous across it', () => {
    const plan = planRiver(SEAM_COURSE, params(), G);
    expect(plan.stroke).not.toBeNull();
    // It goes the short way: ~1000 px of course, not back across the map.
    expect(plan.stroke!.length).toBeLessThan(1300);
    const out = runRiverJob({ geometry: G, stroke: plan.stroke!, tiles: [] });
    const keys = new Set(out.tiles.map(([k]) => k));
    for (const k of keys) expect(plan.keys).toContain(k);
    const { w, h, px } = assemble(out.tiles, G);
    // Continuous across the seam: the globe's columns are exactly the same river laid unwrapped
    // on a map twice as wide (flat) - left edge = that map's columns just past x = W.
    const wide: RiverGeometry = { width: 2 * W, height: G.height, scale: G.scale, tileSize: G.tileSize };
    const ref = assemble(runRiverJob({ geometry: wide, stroke: plan.stroke!, tiles: [] }).tiles, wide);
    let rows = 0;
    let maxDiff = 0;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const want = Math.max(ref.px[y * ref.w + x], ref.px[y * ref.w + x + w]);
        const got = px[y * w + x];
        if (x === 0 && got >= 128) rows++;
        maxDiff = Math.max(maxDiff, Math.abs(got - want));
      }
    expect(rows).toBeGreaterThan(4); // the river really is on the left edge
    expect(maxDiff).toBeLessThanOrEqual(1);
    let right = 0;
    for (let y = 0; y < h; y++) if (px[y * w + w - 1] >= 128) right++;
    expect(right).toBeGreaterThan(4); // ... and on the right edge
    // Water on both sides, in the parts of the course far from the seam.
    // (the meander moves the river up to 40 px off its clicked points: best within 60 px)
    const at = (wx: number, wy: number) => {
      let best = 0;
      for (let dy = -30; dy <= 30; dy++) for (let dx = -30; dx <= 30; dx++) best = Math.max(best, px[(Math.floor(wy * 0.5) + dy) * w + Math.floor(wx * 0.5) + dx]);
      return best;
    };
    expect(at(1950, 420)).toBeGreaterThan(128);
    expect(at(400, 640)).toBeGreaterThan(128);
    // Nothing in the middle of the map (the long way round).
    let mid = 0;
    for (let y = 0; y < h; y++) for (let x = Math.floor(w * 0.35); x < Math.floor(w * 0.6); x++) mid += px[y * w + x];
    expect(mid).toBe(0);
  });

  it('flat geometry still runs the same river the long way (no wrap)', () => {
    const flat: RiverGeometry = { ...G, wrapX: undefined };
    const plan = planRiver(SEAM_COURSE, params(), flat);
    expect(plan.stroke!.length).toBeGreaterThan(1800);
    // A river clear of the seam rasterises identically with and without wrap.
    const inner = [{ x: 300, y: 200 }, { x: 900, y: 500 }, { x: 1400, y: 450 }];
    const st = buildRiverStroke(inner, params(3))!;
    expect(fnv(runRiverJob({ geometry: G, stroke: st, tiles: [] }).tiles)).toBe(fnv(runRiverJob({ geometry: flat, stroke: st, tiles: [] }).tiles));
  });

  it('equirect golden hash: a river across the seam', () => {
    const plan = planRiver(SEAM_COURSE, params(), G);
    // Changing this changes every saved globe river that crosses the seam: do it on purpose.
    expect(fnv(runRiverJob({ geometry: G, stroke: plan.stroke!, tiles: [] }).tiles)).toBe('7b765fce');
  });
});

describe('lakes on a globe map', () => {
  it('a lake straddling the seam is written on both edges, continuous', () => {
    const p = normalizeLakeParams({ x: 20, y: 500, size: 300, roughness: 0.6, detail: 0.5, seed: 9 });
    const r = lakeRegion(p, 0.5);
    expect(lakeWrapShifts(r, W * 0.5)).toEqual([W * 0.5]);
    expect(lakeWrapShifts({ mx: 100, w: 50 }, W * 0.5)).toEqual([]);
    const geometry = { width: W, height: 1024, scale: 0.5, tileSize: 512 };
    const flat = lakeJob({ params: p, geometry, tiles: [] });
    const globe = lakeJob({ params: p, geometry, tiles: [], wrapX: true });
    const asTiles = (t: Array<[number, Uint8Array | null]>) => t.filter((e): e is [number, Uint8Array] => !!e[1]);
    const a = assemble(asTiles(globe.tiles), G);
    const f = assemble(asTiles(flat.tiles), G);
    let rows = 0;
    let maxDiff = 0;
    for (let y = 0; y < a.h; y++) {
      const l = a.px[y * a.w];
      const rr = a.px[y * a.w + a.w - 1];
      if (l < 128 && rr < 128) continue;
      rows++;
      maxDiff = Math.max(maxDiff, Math.abs(l - rr));
      expect(f.px[y * f.w + f.w - 1]).toBe(0); // flat: nothing on the right edge
    }
    expect(rows).toBeGreaterThan(50);
    expect(maxDiff).toBeLessThan(64);
    // The wrapped copy is the same bytes as the region, moved by one period.
    const s = new SparseMaskTiles({ ...geometry });
    s.writeRegion(r.mx + W * 0.5, r.my, r.w, r.h, r.data, 'max');
    const right = assemble([...s.entries()], G);
    for (let i = 0; i < right.px.length; i++) if (i % right.w >= right.w - 200) expect(a.px[i]).toBe(right.px[i]);
  });
});
