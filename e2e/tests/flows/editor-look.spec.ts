import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';
import { openInspectorTab } from './editorUi';

/** Phase 2 look: every coast style draws, and draws differently; the theme textures arrive; the
 * grade pass (vignette + paper) is in canvas space, so an export chunk matches the whole map.
 *
 * Runs on WebGPU and on WebGL2 - the WebGL2 run is the `#version 300 es` trap's test: without the
 * header the terrain shader fails to link and draws nothing, which every budget would miss.
 * Pixels come from `scene.renderRegion` - the same path export uses - so there is no screenshot
 * settling. Everything is driven through the automation bridge (theme.set / look.set). */

type Batch = { ok: boolean; results: Array<{ name: string; ok: boolean; result?: any; error?: string }>; error?: string };

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

const STYLES = ['none', 'solid', 'glow', 'ring', 'ripple', 'hatch', 'dashes'] as const;

async function seed(page: Page, forceWebGL2: boolean) {
  await page.addInitScript((force) => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed', forceWebGL2: force }, version: 1 }));
  }, forceWebGL2);
}

const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = (await page.evaluate((c) => (window as any).worldwatcher.automation.command(c), commands)) as Batch;
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return res;
};

/** Render a canvas region through the real pipeline and summarise it in the page:
 *  mean RGB, an FNV hash of the bytes, and how many pixels are the clear colour (nothing drawn). */
async function region(page: Page, x: number, y: number, w: number, h: number) {
  return page.evaluate(
    async ([x, y, w, h]) => {
      const { scene } = window.__wwEditor!;
      await scene.look.settled();
      await scene.fieldSettled();
      // Two frames so uniform writes and texture uploads have been drawn once.
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const px = scene.renderRegion(x, y, w, h) as Uint8Array;
      let r = 0, g = 0, b = 0, empty = 0, hash = 2166136261;
      for (let i = 0; i < px.length; i += 4) {
        r += px[i];
        g += px[i + 1];
        b += px[i + 2];
        if (px[i + 3] === 0) empty++;
        hash = Math.imul(hash ^ px[i] ^ (px[i + 1] << 8) ^ (px[i + 2] << 16), 16777619) >>> 0;
      }
      const n = px.length / 4;
      return { mean: [r / n, g / n, b / n], empty, n, hash, bytes: Array.from(px) };
    },
    [x, y, w, h] as const,
  );
}

const meanDiff = (a: number[], b: number[]) => (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])) / 3;

for (const want of ['webgpu', 'webgl'] as const) {
  test(`look on ${want}: coast styles differ, textures load, grade is in canvas space`, async ({ page, scratch }) => {
    test.setTimeout(180_000);
    await seed(page, want === 'webgl');
    await page.goto(scratch.worldUrl('/atlas'));
    await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 20_000 });
    const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: `E2E Look ${want}`, width: 2048, height: 1024 } }]);
    scratch.track('map-projects', created.results[0].result.projectId);
    await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
    expect(await page.evaluate(() => window.__wwEditor!.host.rendererName)).toBe(want);

    // New atlas maps are Adventure, whose file says hatch.
    const themes = await run(page, [{ name: 'theme.list' }]);
    expect(themes.results[0].result.current).toBe('adventure');
    const doc = await page.evaluate(() => (window as any).worldwatcher.automation.document(['theme']));
    expect(doc.theme.id).toBe('adventure');

    // An island in the middle: a coast runs through the sampled strip.
    await run(page, [{ name: 'stroke', args: { layerId: 'land', points: [{ x: 700, y: 512 }, { x: 1000, y: 512 }], size: 500, hardness: 0.9 } }]);
    await page.evaluate(() => window.__wwEditor!.editor.idle());

    // Textures: the theme's water + ground + hatch pattern reach the GPU (the art is extracted on
    // this machine; the route 404s cleanly elsewhere and the flat colour keeps drawing).
    const ready = await page.evaluate(async () => {
      const { scene } = window.__wwEditor!;
      await scene.look.settled();
      return scene.look.texturesReady as boolean;
    });
    expect(ready, 'theme textures loaded').toBe(true);

    // Each style, with the grade pass off so only the coast differs. The strip crosses the
    // island's east coast into open sea.
    await run(page, [{ name: 'look.set', args: { vignette: 0, paper: 0, gradeAmount: 0, glow: 0 } }]);
    const strip = { x: 1100, y: 380, w: 320, h: 260 };
    const shots: Record<string, Awaited<ReturnType<typeof region>>> = {};
    for (const style of STYLES) {
      await run(page, [{ name: 'look.set', args: { coastStyle: style, coastFxDistance: 24, coastColour: '#1f6f8bff' } }]);
      shots[style] = await region(page, strip.x, strip.y, strip.w, strip.h);
      if (process.env.E2E_LOOK_SHOTS) await page.locator('canvas').first().screenshot({ path: test.info().outputPath(`coast-${style}.png`) });
      expect(shots[style].empty, `${style}: every pixel drawn`).toBe(0);
    }
    // The terrain shader really draws: land and sea differ (a failed program draws nothing/flat).
    const land = await region(page, 800, 480, 64, 64);
    const sea = await region(page, 1900, 100, 64, 64);
    expect(meanDiff(land.mean, sea.mean), 'land vs sea colour ' + JSON.stringify([land.mean, sea.mean, land.hash, sea.hash, STYLES.map((s) => shots[s].mean)])).toBeGreaterThan(8);
    // Every style draws differently from every other.
    const hashes = new Set(STYLES.map((s) => shots[s].hash));
    expect(hashes.size, 'distinct images per coast style').toBe(STYLES.length);
    for (const s of STYLES.filter((x) => x !== 'none')) expect(meanDiff(shots[s].mean, shots.none.mean), `${s} vs none`).toBeGreaterThan(0.3);

    // Vignette: darkens the canvas corner, leaves the centre alone.
    const corner0 = await region(page, 0, 0, 64, 64);
    const centre0 = await region(page, 992, 480, 64, 64);
    await run(page, [{ name: 'look.set', args: { vignette: 1 } }]);
    const corner1 = await region(page, 0, 0, 64, 64);
    const centre1 = await region(page, 992, 480, 64, 64);
    const sum = (m: number[]) => m[0] + m[1] + m[2];
    expect(sum(corner1.mean), 'vignette darkens the corner').toBeLessThan(sum(corner0.mean) - 30);
    expect(meanDiff(centre1.mean, centre0.mean), 'vignette spares the centre').toBeLessThan(2);

    // Grade in canvas space: one 512² chunk equals its two halves rendered separately (the
    // export path), with vignette, paper and grading all on.
    await run(page, [{ name: 'look.set', args: { paper: 0.8, gradeAmount: 0.5, gradeStops: ['#201810', '#fff0d0'] } }]);
    const whole = await region(page, 0, 0, 512, 512);
    const left = await region(page, 0, 0, 256, 512);
    const right = await region(page, 256, 0, 256, 512);
    let mismatched = 0;
    for (let row = 0; row < 512; row++)
      for (let col = 0; col < 512; col++) {
        const half = col < 256 ? left : right;
        const i = (row * 512 + col) * 4;
        const j = (row * 256 + (col % 256)) * 4;
        for (let c = 0; c < 3; c++) if (Math.abs(whole.bytes[i + c] - half.bytes[j + c]) > 2) mismatched++;
      }
    expect(mismatched, 'chunk seams in the grade pass').toBe(0);
    const corner2 = await region(page, 0, 0, 64, 64);
    expect(meanDiff(corner2.mean, corner1.mean), 'grade + paper change the image').toBeGreaterThan(1);

    // The Style tab (Plan/11 UI2, was the Look panel): picking a theme is one undo step.
    await openInspectorTab(page, 'style');
    await page.getByTestId('theme-worn').click();
    await expect.poll(() => page.evaluate(() => window.__wwEditor!.editor.doc.themeId)).toBe('worn');
    await page.keyboard.press('Control+z');
    await expect.poll(() => page.evaluate(() => window.__wwEditor!.editor.doc.themeId)).toBe('adventure');
  });
}
