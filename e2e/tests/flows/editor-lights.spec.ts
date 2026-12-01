import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';
import { PX, addWalls, openNewBattlemap, run } from './editorBattle';

/** Phase 7 lights + filter layers in the editor (editor/core/tools/lightTool.ts, battle/lightActions.ts,
 * render/LightRenderer.ts, render/FilterRenderer.ts):
 *   - O places a light snapped to a square centre; dragging it moves it in ONE undo step;
 *   - with a night filter the room is lit and the far side of a wall stays dark (the light is cut by
 *     the play map's own visibility sweep);
 *   - painting the night filter's mask away (Shift+O's store, through filter.maskPaint) brightens
 *     the far side; preview off darkens the room again;
 *   - exports never bake the lights (renderRegion), and `scene.exportSkipNight` leaves the night
 *     out (the hook the battlemap send uses).
 * Pixels on screen come from a real screenshot (the light map is a live-preview-only pass). */

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function toPage(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ([wx, wy]) => {
      const s = window.__wwEditor!.editor.camera.worldToScreen({ x: wx, y: wy });
      const r = (document.querySelector('[data-testid="editor-canvas"]') as HTMLCanvasElement).getBoundingClientRect();
      return { x: r.left + s.x, y: r.top + s.y };
    },
    [x, y] as const,
  );
}

async function settled(page: Page) {
  await page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    await scene.lights.settled();
    await scene.filters.settled();
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  });
}

/** Mean luminance (0..255) of a 13x13 patch around each world point, from a real screenshot. */
async function luminanceAt(page: Page, points: Array<[number, number]>): Promise<number[]> {
  await settled(page);
  const screen = await Promise.all(points.map(([x, y]) => toPage(page, x, y)));
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(
    async ({ png, screen }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const k = img.width / window.innerWidth;
      return screen.map((p) => {
        const d = ctx.getImageData(Math.round(p.x * k) - 6, Math.round(p.y * k) - 6, 13, 13).data;
        let sum = 0;
        for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        return sum / (d.length / 4);
      });
    },
    { png, screen },
  );
}

/** Luminance through the EXPORT path (scene.renderRegion), 9x9 around a world point. */
async function exportLuminance(page: Page, x: number, y: number, skipNight = false): Promise<number> {
  return page.evaluate(
    async ([x, y, skip]) => {
      const { editor, scene } = window.__wwEditor!;
      await editor.idle();
      scene.exportSkipNight = skip;
      try {
        const px = scene.renderRegion(Math.round(x) - 4, Math.round(y) - 4, 9, 9) as Uint8Array;
        let sum = 0;
        for (let i = 0; i < px.length; i += 4) sum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
        return sum / (px.length / 4);
      } finally {
        scene.exportSkipNight = false;
      }
    },
    [x, y, skipNight] as const,
  );
}

const lights = (page: Page) => page.evaluate(() => window.__wwEditor!.editor.doc.lights as Array<{ id: string; x: number; y: number }>);

test('lights: place with O, drag, walls cast shadows, night filter + mask, preview toggle, never exported', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await openNewBattlemap(page, scratch, 'E2E Lights', 10, 6);
  await run(page, 'camera.fit', {});
  // A pale floor so light and dark read clearly.
  await page.evaluate(() => {
    const ed = window.__wwEditor!.editor;
    ed.writeDoc([{ path: ['background'], value: { colour: '#d8d2c4' } }]);
  });
  // A wall down the whole map at x = 5 squares.
  await addWalls(page, [{ id: 'w-split', points: [5 * PX, -10, 5 * PX, 6 * PX + 10] }], []);

  // --- O: click slightly off a square centre -> the light lands ON the centre.
  await page.keyboard.press('o');
  await expect(page.getByTestId('tool-light')).toHaveAttribute('aria-pressed', 'true');
  const p0 = await toPage(page, 1.5 * PX + 17, 2.5 * PX - 12);
  await page.mouse.move(p0.x, p0.y);
  await page.mouse.click(p0.x, p0.y);
  await expect.poll(async () => (await lights(page)).length).toBe(1);
  expect(await lights(page)).toMatchObject([{ x: 1.5 * PX, y: 2.5 * PX }]);
  // Plan/11 UI2: a selection opens in the shared SelectionCard ("Selection · 1 light").
  await expect(page.getByTestId('light-selection')).toContainText('1 light');

  // --- Drag it one square right and one down: one undo step.
  const before = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().cursor);
  const a = await toPage(page, 1.5 * PX, 2.5 * PX);
  const b = await toPage(page, 2.5 * PX + 8, 3.5 * PX - 6);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / 8, a.y + ((b.y - a.y) * i) / 8);
  await page.mouse.up();
  await expect.poll(async () => (await lights(page))[0]).toMatchObject({ x: 2.5 * PX, y: 3.5 * PX });
  expect(await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().cursor)).toBe(before + 1);

  // Steady white light for stable pixels; then a night filter.
  const id = (await lights(page))[0].id;
  await run(page, 'light.set', { id, colour: '#ffffff', flicker: 'none', bright: 20, dim: 30 });
  const night = await run(page, 'filter.add', { filter: 'night', strength: 0.9 });
  await page.keyboard.press('h'); // pan tool: no light chrome over the samples

  const LIT: [number, number] = [3.5 * PX, 3.5 * PX]; // 1 square right of the light, same room
  const BEHIND: [number, number] = [5.5 * PX + 20, 3.5 * PX]; // 3 squares away, behind the wall
  const FAR: [number, number] = [9.5 * PX, 0.5 * PX]; // out of reach either way
  let [lit, behind, far] = await luminanceAt(page, [LIT, BEHIND, FAR]);
  expect(lit).toBeGreaterThan(behind * 2);
  expect(behind).toBeLessThan(far + 25); // the wall's shadow is as dark as the unlit night
  if (process.env.E2E_LIGHT_SHOTS) await page.screenshot({ path: test.info().outputPath('night-lit.png') });
  const counts = await page.evaluate(() => ({ shown: window.__wwEditor!.scene.lights.shownCount, renders: window.__wwEditor!.scene.lights.renders }));
  expect(counts.shown).toBe(1);
  expect(counts.renders).toBeGreaterThan(0);

  // --- The night's mask: remove it over the right-hand half -> behind the wall is daylight again.
  await run(page, 'filter.maskPaint', { id: night.id, rect: { x: 5 * PX + 1, y: 0, width: 5 * PX, height: 6 * PX } });
  [lit, behind, far] = await luminanceAt(page, [LIT, BEHIND, FAR]);
  expect(behind).toBeGreaterThan(150);
  expect(far).toBeGreaterThan(150);

  // --- Shift+O: brush the night away in the top-left corner - one stroke, one undo step.
  const tilesBefore = await page.evaluate((id) => window.__wwEditor!.editor.rasterFor(id).tileCount as number, night.id);
  const steps = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().cursor);
  await page.keyboard.press('Shift+O');
  await expect(page.getByTestId('tool-filterMask')).toHaveAttribute('aria-pressed', 'true');
  const s0 = await toPage(page, 0.4 * PX, 0.4 * PX);
  const s1 = await toPage(page, 1.2 * PX, 0.6 * PX);
  await page.mouse.move(s0.x, s0.y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(s0.x + ((s1.x - s0.x) * i) / 6, s0.y + ((s1.y - s0.y) * i) / 6);
  await page.mouse.up();
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  expect(await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().cursor)).toBe(steps + 1);
  expect(await page.evaluate((id) => window.__wwEditor!.editor.rasterFor(id).tileCount as number, night.id)).toBeGreaterThanOrEqual(tilesBefore);
  // Lights off for this one, so only the mask decides: the brushed corner is daylight, the rest night.
  await run(page, 'lights.preview', { on: false });
  const [corner, unbrushed] = await luminanceAt(page, [
    [0.7 * PX, 0.5 * PX],
    [3.5 * PX, 5.5 * PX],
  ]);
  expect(corner).toBeGreaterThan(unbrushed * 2);
  await run(page, 'lights.preview', { on: true });
  await page.keyboard.press('h');

  // --- Preview off: the lit room falls back to plain night.
  await run(page, 'lights.preview', { on: false });
  const [litOff] = await luminanceAt(page, [LIT]);
  expect(litOff).toBeLessThan(lit * 0.6);
  await run(page, 'lights.preview', { on: true });

  if (process.env.E2E_LIGHT_SHOTS) {
    await run(page, 'light.set', { id, preset: 'Torch' });
    await run(page, 'filter.add', { filter: 'mist', strength: 0.5 });
    await settled(page);
    await page.screenshot({ path: test.info().outputPath('torch-mist.png') });
  }
  // --- Export: lights never baked; skipNight leaves the darkness out.
  const exported = await exportLuminance(page, LIT[0], LIT[1]);
  const exportedNoNight = await exportLuminance(page, LIT[0], LIT[1], true);
  expect(exported).toBeLessThan(lit * 0.6);
  expect(exportedNoNight).toBeGreaterThan(exported * 2);

  // --- Right-click menu: Candle preset.
  await page.keyboard.press('o');
  const c = await toPage(page, 2.5 * PX, 3.5 * PX);
  await page.mouse.click(c.x, c.y, { button: 'right' });
  await page.getByTestId('lightmenu-preset-candle').click();
  await expect.poll(async () => (await run(page, 'light.list')).lights[0]).toMatchObject({ bright: 5, dim: 10 });
});
