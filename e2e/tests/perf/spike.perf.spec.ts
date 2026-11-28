import type { Page } from '@playwright/test';
import { test, expect } from '../base';
import path from 'node:path';
import { PERF_OUT, dragPath, measureVsync, memory, startFrames, stopFrames, writePerf, type FrameSummary } from './perf';

/** Phase 0 go/no-go (Plan/07): the engine spike's budgets from Plan/04 §4.3, on the production
 * build, on WebGPU AND WebGL2.
 *   - Pan or zoom with 50,000 stamps            >= 55 fps
 *   - Brush stroke at 8K, 256 px, 2 mask layers <= 16 ms/frame, dab on the next frame
 *   - Forced context loss                        recovers, nothing lost
 * Projects: `perf` runs on the discrete GPU (--force_high_performance_gpu), `perf-igpu` on
 * whatever Chrome picks by default (the integrated GPU on a hybrid laptop). */

const RENDERERS = ['webgpu', 'webgl'] as const;
type Renderer = (typeof RENDERERS)[number];

/** Skip the first-run dialog: consent remembered, profile left to the recommendation. */
async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
}

async function openSpike(page: Page, renderer: Renderer, sprites = 50000) {
  await seedConsent(page);
  const t0 = Date.now();
  await page.goto(`/editor-spike?renderer=${renderer}&sprites=${sprites}`);
  await page.waitForFunction(() => !!window.__wwSpike?.ready && window.__wwSpike.scene.frames > 20, null, { timeout: 30_000 });
  const openMs = Date.now() - t0;
  const info = await page.evaluate(() => {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2', { powerPreference: 'high-performance' });
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return { renderer: window.__wwSpike!.renderer, gpu: gl && ext ? (gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) as string) : null };
  });
  // Pixi falls back silently when WebGPU is missing - the measurement must say which it got.
  expect(info.renderer, 'Pixi gave a different renderer than asked for').toBe(renderer);
  return { ...info, openMs };
}

async function sceneWork(page: Page) {
  return page.evaluate(() => {
    const s = window.__wwSpike!.scene;
    const sum = s.recorder.summary();
    return { workP50: sum.workP50, workP95: sum.workP95, workMax: sum.workMax, dab: s.dabLatency, stats: s.stats() };
  });
}

async function resetScene(page: Page) {
  await page.evaluate(() => window.__wwSpike!.scene.resetMeasurements());
}

async function setCamera(page: Page, worldX: number, worldY: number, zoom: number) {
  await page.evaluate(
    ([x, y, z]) => {
      const s = window.__wwSpike!.scene;
      const v = s.viewSize;
      s.doc.camera.set(v.width / 2 - x * z, v.height / 2 - y * z, z);
    },
    [worldX, worldY, zoom] as const,
  );
  await page.waitForTimeout(300);
}

const project = () => test.info().project.name;

for (const renderer of RENDERERS) {
  test.describe(`engine spike on ${renderer}`, () => {
    test(`pan and zoom with 50,000 sprites >= 55 fps (${renderer})`, async ({ page }) => {
      const info = await openSpike(page, renderer);
      const vsync = await measureVsync(page);
      const viewport = page.viewportSize()!;
      const cx = viewport.width / 2;
      const cy = viewport.height / 2;
      const results: Record<string, { frames: FrameSummary; work: Awaited<ReturnType<typeof sceneWork>> }> = {};

      const measure = async (name: string, action: () => Promise<void>) => {
        await resetScene(page);
        await startFrames(page);
        await action();
        const frames = await stopFrames(page, vsync);
        results[name] = { frames, work: await sceneWork(page) };
      };

      // Zoomed out: all 50k sprites on screen at once (the worst case for draw volume).
      await page.getByRole('button', { name: 'Fit' }).click();
      await page.waitForTimeout(300);
      await measure('pan-fit', () =>
        dragPath(page, [[cx - 300, cy], [cx + 300, cy + 100], [cx - 200, cy - 150], [cx + 250, cy]], { button: 'right', stepsPerSegment: 60 }),
      );
      // 100%: a few hundred on screen, full-res terrain.
      await setCamera(page, 4096, 4096, 1);
      await measure('pan-100', () =>
        dragPath(page, [[cx - 400, cy], [cx + 400, cy + 200], [cx - 300, cy - 200], [cx + 300, cy]], { button: 'right', stepsPerSegment: 60 }),
      );
      // The full zoom range: 100% -> 800% -> 3% -> back toward fit.
      await measure('zoom-sweep', async () => {
        await page.mouse.move(cx, cy);
        for (let i = 0; i < 40; i++) {
          await page.mouse.wheel(0, -120);
          await page.waitForTimeout(16);
        }
        for (let i = 0; i < 110; i++) {
          await page.mouse.wheel(0, 120);
          await page.waitForTimeout(16);
        }
        for (let i = 0; i < 25; i++) {
          await page.mouse.wheel(0, -120);
          await page.waitForTimeout(16);
        }
      });
      // Pictures to eyeball next to the numbers: the whole map, and the coast up close.
      await page.getByRole('button', { name: 'Fit' }).click();
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(PERF_OUT, `spike-fit-${project()}-${renderer}.png`) });
      await setCamera(page, 6450, 4096, 2);
      await page.screenshot({ path: path.join(PERF_OUT, `spike-coast-200-${project()}-${renderer}.png`) });
      const zoomRange = await page.evaluate(() => window.__wwSpike!.scene.doc.camera.zoom);
      const mem = await memory(page, () => page.evaluate(() => window.__wwSpike!.scene.gpuBytes()));
      writePerf(`spike-pan-zoom-${project()}-${renderer}`, { renderer, gpu: info.gpu, openMs: info.openMs, vsyncMs: vsync, results, memory: mem, zoomAfter: zoomRange });

      for (const [name, r] of Object.entries(results)) {
        expect(r.frames.fps, `${name}: fps`).toBeGreaterThanOrEqual(Math.min(55, (1000 / vsync) * 0.9));
      }
    });

    test(`brush stroke at 8K, 256 px, 2 layers <= 16 ms/frame (${renderer})`, async ({ page }) => {
      const info = await openSpike(page, renderer);
      const vsync = await measureVsync(page);
      // On the starter continent's east coast at 100%, so the stroke crosses land and sea.
      await setCamera(page, 6300, 4096, 1);
      const viewport = page.viewportSize()!;
      const cx = viewport.width / 2;
      const cy = viewport.height / 2;
      const before = await page.evaluate(() => window.__wwSpike!.scene.doc.land.checksum());
      await resetScene(page);
      await startFrames(page);
      await dragPath(
        page,
        [[cx - 500, cy - 250], [cx + 500, cy - 150], [cx - 500, cy], [cx + 500, cy + 100], [cx - 450, cy + 250]],
        { button: 'left', stepsPerSegment: 75 },
      );
      const frames = await stopFrames(page, vsync);
      const work = await sceneWork(page);
      await page.waitForTimeout(800); // let the worker's distance field land
      const after = await page.evaluate(() => {
        const s = window.__wwSpike!.scene;
        return { checksum: s.doc.land.checksum(), fieldMs: s.stats().fieldMs, fieldVersion: s.doc.fieldVersion };
      });
      const mem = await memory(page, () => page.evaluate(() => window.__wwSpike!.scene.gpuBytes()));
      writePerf(`spike-brush-${project()}-${renderer}`, { renderer, gpu: info.gpu, vsyncMs: vsync, frames, work, field: after, memory: mem });

      expect(after.checksum, 'the stroke changed the land mask').not.toBe(before);
      expect(after.fieldVersion, 'the distance field was recomputed').toBeGreaterThan(1);
      expect(work.workP95, 'CPU work per frame p95').toBeLessThanOrEqual(16);
      expect(frames.intervalP95, 'frame interval p95').toBeLessThanOrEqual(Math.max(17, vsync * 1.5));
      // "Dab on the next frame": no frame may end between stamping a dab and uploading it.
      expect(work.dab.uploads, 'dabs were uploaded').toBeGreaterThan(50);
      expect(work.dab.framesLateMax, 'frames between a dab and its upload').toBe(0);
    });

    test(`terrain actually draws, land and sea (${renderer})`, async ({ page }) => {
      // Guards the measurements above: on 2026-11-28 the WebGL coast shader failed to link and
      // drew nothing, and every frame-time budget still passed. No sprites, so every pixel is terrain.
      const errors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error' || /shader|program|link|compile/i.test(m.text())) errors.push(m.text());
      });
      await openSpike(page, renderer, 0);
      await setCamera(page, 6450, 4096, 1); // the starter continent's east coast
      const px = await page.evaluate(() => {
        const app = window.__wwSpike!.host.app!;
        if (app.stage.children[1]) app.stage.children[1].visible = false; // brush ring
        const { pixels } = app.renderer.extract.pixels({ target: app.stage, frame: app.screen });
        let background = 0;
        let land = 0;
        let sea = 0;
        let n = 0;
        for (let i = 0; i < pixels.length; i += 4 * 53) {
          const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
          n++;
          if (Math.abs(r - 0x1b) < 4 && Math.abs(g - 0x2a) < 4 && Math.abs(b - 0x3a) < 4) background++;
          else if (r > g && r > b) land++; // parchment/sand: red-dominant
          else if (b > r) sea++;
        }
        return { background: background / n, land: land / n, sea: sea / n };
      });
      writePerf(`spike-terrain-${project()}-${renderer}`, { ...px, errors });
      expect(errors, errors.join('\n')).toEqual([]);
      expect(px.background, 'share of pixels showing the empty clear colour').toBeLessThan(0.01);
      expect(px.land, 'land drawn').toBeGreaterThan(0.1);
      expect(px.sea, 'sea drawn').toBeGreaterThan(0.1);
    });

    test(`forced context loss rebuilds with nothing lost (${renderer})`, async ({ page }) => {
      await openSpike(page, renderer);
      await setCamera(page, 6000, 4096, 0.5);
      // Paint something on top of the starter map, so the check covers edits, not just generated content.
      const viewport = page.viewportSize()!;
      await dragPath(page, [[viewport.width / 2 - 200, viewport.height / 2], [viewport.width / 2 + 200, viewport.height / 2]], { stepsPerSegment: 20 });
      await page.waitForTimeout(800);

      const snapshot = () =>
        page.evaluate(() => {
          const h = window.__wwSpike!;
          const app = h.host.app!;
          // The brush ring (stage child 1) follows the mouse and is redrawn on the next pointer
          // move, so it is not part of the document; hide it in both snapshots.
          if (app.stage.children[1]) app.stage.children[1].visible = false;
          // The visible screen only - extracting the whole 8K stage would allocate 64+ MB.
          const px = app.renderer.extract.pixels({ target: app.stage, frame: app.screen });
          let hash = 0;
          for (let i = 0; i < px.pixels.length; i += 97) hash = (Math.imul(hash, 31) + px.pixels[i]) | 0;
          return {
            land: h.scene.doc.land.checksum(),
            paint: h.scene.doc.paint.checksum(),
            field: h.scene.doc.fieldVersion,
            sprites: h.scene.doc.spriteCount,
            renderer: h.host.rendererName,
            rebuilds: h.scene.governor.stats.rebuilds,
            pixelHash: hash,
            size: [px.width, px.height],
          };
        });

      const before = await snapshot();
      const framesBefore = await page.evaluate(() => window.__wwSpike!.scene.frames);
      await page.getByTestId('spike-force-loss').click();
      await page.waitForFunction(() => (window.__wwSpike?.scene.governor.stats.rebuilds ?? 0) >= 1, null, { timeout: 15_000 });
      await page.waitForFunction((n) => window.__wwSpike!.scene.frames > n + 30, framesBefore, { timeout: 15_000 });
      await expect(page.getByText('Graphics restarted, nothing was lost')).toBeVisible();
      const after = await snapshot();
      writePerf(`spike-context-loss-${project()}-${renderer}`, { before, after });

      expect(after.rebuilds).toBe(1);
      expect(after.renderer).toBe(before.renderer);
      expect(after.land).toBe(before.land);
      expect(after.paint).toBe(before.paint);
      expect(after.sprites).toBe(before.sprites);
      expect(after.pixelHash, 'the rebuilt scene draws the same picture').toBe(before.pixelHash);
    });
  });
}

test('first run asks "Use this PC\'s graphics card?" and benchmarks', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/editor-spike?sprites=1000');
  const dialog = page.getByTestId('hardware-consent-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('hardware-detected')).not.toHaveText(/Not checked/, { timeout: 30_000 });
  await expect(dialog.getByRole('button', { name: 'Allow' })).toBeEnabled({ timeout: 30_000 });
  const detected = await page.getByTestId('hardware-detected').innerText();
  await dialog.getByRole('button', { name: 'Allow' }).click();
  await page.waitForFunction(() => !!window.__wwSpike?.ready, null, { timeout: 30_000 });
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('worldwatcher-editor-ui') ?? '{}'));
  writePerf(`hardware-${project()}`, { detected, ...stored.state });
  expect(stored.state.rememberedConsent).toBe('allowed');
  expect(stored.state.bench.spritesPerMs).toBeGreaterThan(0);
});
