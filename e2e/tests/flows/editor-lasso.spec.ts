import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 2 lasso + terrain tools, driven through the automation bridge's browser fallback
 * (`window.worldwatcher.automation`, the same code path the desktop bridge calls) plus a real
 * mouse lasso: lasso fill -> mirror -> undo, byte-checked against the land layer. Writes go to a
 * scratch world. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
declare global {
  interface Window {
    worldwatcher?: { automation?: { command(c: Array<{ name: string; args?: unknown }>, o?: { label?: string }): Promise<Batch>; document(s?: string[]): Promise<Record<string, any>> } };
  }
}

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
}

const run = (page: Page, commands: Array<{ name: string; args?: unknown }>) => page.evaluate((c) => window.worldwatcher!.automation!.command(c as never), commands);
const landSum = (page: Page) => page.evaluate(() => window.__wwEditor!.editor.raster.get('land')!.checksum() as number);
const historyLabels = async (page: Page) => (await page.evaluate(() => window.worldwatcher!.automation!.document(['history']))).history.labels as string[];

test('lasso: fill -> mirror -> undo through automation, and a mouse lasso selects', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!window.worldwatcher?.automation, null, { timeout: 15_000 });

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Lasso Isle', width: 4096, height: 2048 } }]);
  expect(created.ok).toBe(true);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });

  // The land tools are on the rail of an atlas map.
  // AU7: the Land category's tools are in the options panel's strip once the category is picked.
  await page.getByTestId('toolcat-land').click();
  for (const id of ['landBrush', 'landEraser', 'raiseCoast', 'lowerCoast', 'lasso']) await expect(page.getByTestId(`tool-${id}`)).toBeVisible();

  // Fill a triangle.
  const filled = await run(page, [
    { name: 'lasso.select', args: { points: [{ x: 600, y: 600 }, { x: 1400, y: 700 }, { x: 700, y: 1200 }] } },
    { name: 'lasso.fill' },
  ]);
  expect(filled).toMatchObject({ ok: true, steps: 1 });
  expect(filled.results[1].result.changed).toBe(true);
  const afterFill = await landSum(page);

  // Mirror it left-right inside a bigger selection: different bytes, one more undo step.
  const mirrored = await run(page, [
    { name: 'lasso.select', args: { points: [{ x: 400, y: 400 }, { x: 1600, y: 400 }, { x: 1600, y: 1400 }, { x: 400, y: 1400 }] } },
    { name: 'lasso.mirror', args: { axis: 'h' } },
  ]);
  expect(mirrored).toMatchObject({ ok: true, steps: 1 });
  const afterMirror = await landSum(page);
  expect(afterMirror).not.toBe(afterFill);
  expect(await page.evaluate(() => window.__wwEditor!.editor.raster.get('land')!.sample(1240, 1100))).toBe(255);
  expect(await historyLabels(page)).toHaveLength(2);

  // Undo the mirror: the land is byte-identical to the fill.
  await run(page, [{ name: 'history.undo' }]);
  expect(await landSum(page)).toBe(afterFill);
  await run(page, [{ name: 'history.redo' }]);
  expect(await landSum(page)).toBe(afterMirror);

  // A real freehand lasso with the mouse (L picks the tool), then Delete erases under it.
  await run(page, [{ name: 'lasso.clear' }, { name: 'camera.fit' }]);
  await page.keyboard.press('l');
  await expect(page.getByTestId('tool-lasso')).toHaveAttribute('aria-pressed', 'true');
  const box = (await page.evaluate(() => {
    const ed = window.__wwEditor!.editor;
    const a = ed.camera.worldToScreen({ x: 300, y: 300 });
    const b = ed.camera.worldToScreen({ x: 1700, y: 1500 });
    const r = (document.querySelector('[data-testid="editor-canvas"]') as HTMLCanvasElement).getBoundingClientRect();
    return { x0: r.left + a.x, y0: r.top + a.y, x1: r.left + b.x, y1: r.top + b.y };
  })) as { x0: number; y0: number; x1: number; y1: number };
  await page.mouse.move(box.x0, box.y0);
  await page.mouse.down();
  for (const [x, y] of [
    [box.x1, box.y0],
    [box.x1, box.y1],
    [box.x0, box.y1],
    [box.x0, box.y0 + 2],
  ])
    await page.mouse.move(x, y, { steps: 8 });
  await page.mouse.up();
  const sel = await run(page, [{ name: 'lasso.get' }]);
  expect(sel.results[0].result.paths).toBe(1);
  expect(sel.results[0].result.area).toBeGreaterThan(1000 * 1000);
  await page.keyboard.press('Delete');
  await expect.poll(() => page.evaluate(() => window.__wwEditor!.editor.raster.get('land')!.tileCount as number)).toBe(0);
  expect(await historyLabels(page)).toHaveLength(3);
});
