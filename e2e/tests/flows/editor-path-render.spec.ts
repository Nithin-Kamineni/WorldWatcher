import '../perf/perf'; // window.__wwEditor typing
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 5 path rendering (render/PathRenderer.ts): paths written through the editor's one vector
 * write path draw where they are, a dashed path has gaps at its period, the textured styles draw
 * their generated strips, and "draw over symbols" puts a path above a stamp while an ordinary one
 * stays under it. Everything is read back through the real pipeline (`scene.renderRegion`).
 * Writes go to a scratch world. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
declare global {
  interface Window {
    worldwatcher?: {
      automation?: {
        command(commands: Array<{ name: string; args?: unknown }>, opts?: { label?: string }): Promise<Batch>;
        document(select?: string[] | string): Promise<Record<string, any>>;
      };
    };
  }
}

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
}

const bridge = (page: Page) => page.waitForFunction(() => !!window.worldwatcher?.automation, null, { timeout: 15_000 });
const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = await page.evaluate((c) => window.worldwatcher!.automation!.command(c as never), commands);
  expect(res.ok, res.error ?? JSON.stringify(res.results.find((r) => !r.ok))).toBe(true);
  return res;
};

/** Put paths on `layer` in one undo step (the path tool's own commands are another agent's). */
async function putPaths(page: Page, items: unknown[]) {
  const ok = await page.evaluate((put) => window.__wwEditor!.editor.editVector('paths', 'Add paths (e2e)', { put, remove: [] }), items);
  expect(ok).toBe(true);
}

async function setPaths(page: Page, items: unknown[]) {
  const ok = await page.evaluate((put) => window.__wwEditor!.editor.editVector('paths', 'Edit paths (e2e)', { put, remove: [] }), items);
  expect(ok).toBe(true);
}

/** A region of the map at 1:1 through the real pipeline, as RGBA, once everything has settled
 * and two renders agree. */
async function region(page: Page, x: number, y: number, w: number, h: number): Promise<Buffer> {
  await page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    await scene.look.settled();
    await scene.fieldSettled();
    await scene.texturePaint?.settled?.();
    await scene.objects.settled();
    await scene.paths.settled();
  });
  let prev: Buffer | null = null;
  for (let i = 0; i < 30; i++) {
    const b64 = await page.evaluate(
      async ([x, y, w, h]) => {
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const px = window.__wwEditor!.scene.renderRegion(x, y, w, h) as Uint8Array;
        (window as unknown as { __prLast: unknown }).__prLast = { px: px.slice(), w, h };
        let s = '';
        for (let i = 0; i < px.length; i += 0x8000) s += String.fromCharCode(...px.subarray(i, i + 0x8000));
        return btoa(s);
      },
      [x, y, w, h] as const,
    );
    const px = Buffer.from(b64, 'base64');
    if (prev && prev.equals(px)) return px;
    prev = px;
    await page.waitForTimeout(100);
  }
  throw new Error('the render never settled');
}

/** The last `region` render as PNG bytes (kept as a test output, to look at). */
async function lastPng(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(async () => {
    const { px, w, h } = (window as unknown as { __prLast: { px: Uint8Array; w: number; h: number } }).__prLast;
    const cv = new OffscreenCanvas(w, h);
    cv.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(px), w, h), 0, 0);
    const bytes = new Uint8Array(await (await cv.convertToBlob({ type: 'image/png' })).arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  return Buffer.from(b64, 'base64');
}

const diff = (a: Uint8Array, b: Uint8Array, i: number) => Math.max(Math.abs(a[i * 4] - b[i * 4]), Math.abs(a[i * 4 + 1] - b[i * 4 + 1]), Math.abs(a[i * 4 + 2] - b[i * 4 + 2]));

test('paths render: strips along the curve, dashes with gaps, textured styles, over / under a stamp', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Paths', width: 2048, height: 1024 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await run(page, [{ name: 'camera.fit', args: {} }]);

  const styles = (await run(page, [{ name: 'path.styles' }])).results[0].result as { styles: Array<{ id: string; textured: boolean; period: number }> };
  expect(styles.styles).toHaveLength(15);
  expect(styles.styles.filter((s) => s.textured).map((s) => s.id)).toEqual(['road', 'cobble', 'stream', 'cliff', 'wall']);

  const layer = (await run(page, [{ name: 'layer.add', args: { kind: 'paths', name: 'Roads' } }])).results[0].result.layerId as string;
  expect(layer).toBeTruthy();

  // ---- strips draw where the path is; a dashed path has gaps at its period
  const before = await region(page, 0, 0, 2048, 1024);
  await putPaths(page, [
    { id: 'p-solid', layer, points: [100, 150, 1000, 150, 1900, 150], style: 'solid', colour: '#c01010', width: 24 },
    // dashed, 20 px wide: a 60 px period, dash on ~1..31 of 48 strip px = ~37 px on, ~23 off
    { id: 'p-dash', layer, points: [100, 400, 1900, 400], style: 'dashed', colour: '#101010', width: 20 },
    { id: 'p-road', layer, points: [100, 650, 1000, 660, 1900, 650], style: 'road', colour: '#8a6f4e', width: 80 },
    { id: 'p-cobble', layer, points: [100, 880, 1900, 880], style: 'cobble', colour: '#ffffff', width: 60, closed: false },
  ]);
  // The renderer picks deltas up on its next frame: settle before counting.
  await page.evaluate(() => window.__wwEditor!.scene.paths.settled());
  const stats = await page.evaluate(() => ({ paths: window.__wwEditor!.scene.paths.pathCount, chunks: window.__wwEditor!.scene.paths.chunkCount, fallback: window.__wwEditor!.scene.paths.fallbackCount }));
  console.log(`paths on the GPU: ${JSON.stringify(stats)}`);
  expect(stats.paths).toBe(4);
  const after = await region(page, 0, 0, 2048, 1024);
  writeFileSync(test.info().outputPath('paths.png'), await lastPng(page));
  expect(await page.evaluate(() => window.__wwEditor!.scene.paths.fallbackCount)).toBe(0);
  const at = (x: number, y: number) => y * 2048 + x;
  // Solid: changed all along its centre line, untouched well off it.
  for (const x of [200, 600, 1000, 1400, 1800]) expect(diff(before, after, at(x, 150)), `solid at x=${x}`).toBeGreaterThan(40);
  for (const x of [200, 1000, 1800]) expect(diff(before, after, at(x, 250)), `off the solid at x=${x}`).toBe(0);
  // Dashed: along the centre, runs of drawn and undrawn pixels at the 60 px period.
  const on: boolean[] = [];
  for (let x = 120; x < 1880; x++) on.push(diff(before, after, at(x, 400)) > 40);
  const onFrac = on.filter(Boolean).length / on.length;
  console.log(`dashed: ${(onFrac * 100).toFixed(1)}% of the centre line drawn`);
  expect(onFrac).toBeGreaterThan(0.45);
  expect(onFrac).toBeLessThan(0.8);
  let rises = 0;
  for (let i = 1; i < on.length; i++) if (on[i] && !on[i - 1]) rises++;
  expect(rises, 'dashes along 1760 px at a 60 px period').toBeGreaterThan(24);
  expect(rises).toBeLessThan(34);
  // Textured road (the battlemap default tint) and cobble (white = its own colours): drawn, varied (a texture, not flat).
  for (const [y, name] of [[650, 'road'], [880, 'cobble']] as const) {
    const vals: number[] = [];
    let changed = 0;
    for (let x = 200; x < 1800; x += 7) {
      if (diff(before, after, at(x, y)) > 20) changed++;
      vals.push(after[at(x, y) * 4]);
    }
    const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
    console.log(`${name}: ${changed} of ${vals.length} samples drawn, red sd ${sd.toFixed(1)}`);
    expect(changed, `${name} drawn`).toBeGreaterThan(200);
    expect(sd, `${name} is textured, not flat`).toBeGreaterThan(2.5);
  }

  // ---- over / under a stamp
  const found = await run(page, [{ name: 'asset.search', args: { categories: ['trees'], limit: 1 } }]);
  const tree = (found.results[0].result.items as Array<{ id: string }>)[0]?.id;
  expect(tree, 'tree stamps in the catalogue (seed_editor_assets.py)').toBeTruthy();
  const box = { x: 900, y: 420, w: 240, h: 300 };
  const noStamp = await region(page, box.x, box.y, box.w, box.h);
  await run(page, [{ name: 'stamp.place', args: { asset: tree, x: 1020, y: 600, scale: 4 } }]);
  const stampOnly = await region(page, box.x, box.y, box.w, box.h);
  // Where the stamp covers: pixels the stamp changed.
  const covered: number[] = [];
  for (let i = 0; i < box.w * box.h; i++) if (diff(noStamp, stampOnly, i) > 30) covered.push(i);
  expect(covered.length, 'the stamp drew').toBeGreaterThan(500);
  const blue = (px: Uint8Array, i: number) => px[i * 4 + 2] > 180 && px[i * 4] < 60 && px[i * 4 + 1] < 60;
  // A vertical blue line straight through the tree.
  const cross = { id: 'p-cross', layer, points: [1020, 300, 1020, 760], style: 'solid', colour: '#0010ff', width: 40 };
  await putPaths(page, [cross]);
  const under = await region(page, box.x, box.y, box.w, box.h);
  await setPaths(page, [{ ...cross, overObjects: true }]);
  const over = await region(page, box.x, box.y, box.w, box.h);
  writeFileSync(test.info().outputPath('over.png'), await lastPng(page));
  const blueUnder = covered.filter((i) => blue(under, i)).length;
  const blueOver = covered.filter((i) => blue(over, i)).length;
  console.log(`under the stamp: ${blueUnder} blue px of ${covered.length} covered; over: ${blueOver}`);
  expect(blueOver, 'over the stamp, the path shows on top').toBeGreaterThan(200);
  expect(blueUnder, 'under the stamp, the stamp hides the path').toBeLessThan(blueOver / 3);

  // ---- undo puts the stamp back on top, pixel for pixel
  await run(page, [{ name: 'history.undo' }]);
  const undone = await region(page, box.x, box.y, box.w, box.h);
  let differing = 0;
  let max = 0;
  for (let i = 0; i < box.w * box.h; i++) {
    const d = diff(under, undone, i);
    if (d) differing++;
    max = Math.max(max, d);
  }
  expect(max).toBeLessThanOrEqual(2);
  expect(differing).toBeLessThanOrEqual(box.w * box.h * 1e-4);
});
