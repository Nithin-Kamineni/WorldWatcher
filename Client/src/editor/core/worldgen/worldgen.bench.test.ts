/** Plan 12 S2 Tier 0: the world engine's node benchmark (seconds, no browser). Skipped unless
 * WORLDGEN_BENCH=1:
 *
 *   $env:WORLDGEN_BENCH=1; npx vitest run src/editor/core/worldgen/worldgen.bench.test.ts
 *
 * Budgets (one node thread, this laptop): plates + relief + water at 200k cells under 4 s (the
 * progress card's "a few seconds"; S3's water stage alone under 1 s), laying the 8K globe's rivers
 * under 6 s single-threaded (the browser lays them on the river worker), the 8K globe's 32 mask tiles under 3 s single-threaded (the browser
 * splits them over the worker pool), a preview under 400 ms (the New map screen coalesces). */
import { describe, expect, it } from 'vitest';
import { buildTileInputs, buildWorld, fullGridSize, PREVIEW_CELLS, WORLD_CELLS } from './pipeline';
import { renderWorldTile } from './raster';
import { planRiver, runRiverJob } from '../procgen/river';
import { riverItemParams, riverPoints } from '../document/rivers';
import { normalizeWorldSettings, WORLD_DEFAULTS } from './settings';

const on = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.WORLDGEN_BENCH === '1';

describe.skipIf(!on)('world engine benchmark', () => {
  it('builds an 8K globe within budget', () => {
    const settings = normalizeWorldSettings({ ...WORLD_DEFAULTS, seed: 48213 });
    // Previews first, in a fresh heap: the New map screen's previewer is its own worker and never
    // builds an 8K world (measured after one, GC + deopts added ~150 ms). Median of three after a warm-up.
    const pv: number[] = [];
    for (let k = 0; k < 4; k++) {
      const t2 = performance.now();
      buildWorld({ settings, projection: 'sphere', aspect: 2, cells: PREVIEW_CELLS, gridW: 256, gridH: 128, canvas: { width: 256, height: 128 } });
      if (k) pv.push(performance.now() - t2);
    }
    const previewMs = [...pv].sort((x, y) => x - y)[1];
    const mask = { w: 4096, h: 2048 };
    const g = fullGridSize(mask.w, mask.h);
    const t0 = performance.now();
    const b = buildWorld({ settings, projection: 'sphere', aspect: 2, cells: WORLD_CELLS, gridW: g.width, gridH: g.height, canvas: { width: 8192, height: 4096 } });
    const buildMs = performance.now() - t0;
    const inputs = buildTileInputs(b);
    const t1 = performance.now();
    for (let ty = 0; ty < 4; ty++) for (let tx = 0; tx < 8; tx++) renderWorldTile(inputs, { gridW: mask.w, gridH: mask.h, tileSize: 512, tilesX: 8, tilesY: 4 }, tx, ty);
    const tilesMs = performance.now() - t1;
    const t3 = performance.now();
    const geometry = { width: 8192, height: 4096, scale: 0.5, tileSize: 512, wrapX: true };
    const work = new Map<number, Uint8Array>();
    for (const r of b.water.rivers) {
      const plan = planRiver(riverPoints(r), riverItemParams(r), geometry);
      if (!plan.stroke) continue;
      const out = runRiverJob({ geometry, stroke: plan.stroke, tiles: plan.keys.filter((k) => work.has(k)).map((k) => [k, work.get(k)!] as [number, Uint8Array]) });
      for (const [k, v] of out.tiles) work.set(k, v);
    }
    const riversMs = performance.now() - t3;
    const waterMs = b.timings.find((x) => x.id === 'water')?.ms ?? 0;
    console.log(`[worldgen bench] build ${Math.round(buildMs)} ms (${b.timings.map((t) => `${t.id} ${Math.round(t.ms)}`).join(', ')}), 32 tiles ${Math.round(tilesMs)} ms, preview ${Math.round(previewMs)} ms, ${b.water.rivers.length} rivers laid ${Math.round(riversMs)} ms`);
    expect(buildMs).toBeLessThan(4000);
    expect(tilesMs).toBeLessThan(3000);
    expect(previewMs).toBeLessThan(400);
    expect(waterMs).toBeLessThan(1000);
    expect(riversMs).toBeLessThan(6000);
  }, 60000);
});
