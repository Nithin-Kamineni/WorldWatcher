import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Plan/09 ART5 / Session C: procedural props through the UI, not just automation.
 *  - the asset browser (A) shows generated tiles with a real thumbnail (the props worker rendered
 *    an image, not a spinner or a broken <img>), on a battlemap and on an atlas map;
 *  - picking a tile arms the stamp tool even when another tool was active (the brush used to stay
 *    on and the next click painted the floor), and a click on the canvas places that prop;
 *  - on a battlemap it lands at grid size (project px per square / the prop's), on an atlas at the
 *    catalogue's default scale.
 * Also the dev-server check for Session C: `E2E_BASE_URL=http://localhost:5173 npx playwright test
 * tests/flows/editor-props.spec.ts --project=flows`. */

type Batch = { ok: boolean; results: Array<{ name: string; ok: boolean; result?: any; error?: string }>; error?: string };
const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = (await page.evaluate((c) => (window as any).worldwatcher.automation.command(c), commands)) as Batch;
  expect(res.ok, JSON.stringify(res).slice(0, 2000)).toBe(true);
  return res.results.map((r) => r.result);
};

async function pickAndPlace(page: Page, query: string, idPrefix: string) {
  await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {});
  const browser = page.getByTestId('asset-browser');
  // A toggles the browser, and it stays open across a project switch
  if (!(await browser.isVisible())) await page.keyboard.press('a');
  await expect(browser).toBeVisible();
  await browser.getByPlaceholder('Search stamps…').fill(query);
  const tile = browser.locator(`[data-testid="asset-tile"][data-asset-id^="${idPrefix}"]`).first();
  await expect(tile).toBeVisible({ timeout: 20_000 });
  // the worker-made thumbnail: a decoded image with real pixels
  const img = tile.locator('img');
  await expect(img).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), { timeout: 30_000 }).toBe(true);
  const assetId = (await tile.getAttribute('data-asset-id'))!;
  // arm a different tool first: picking must switch to the stamp tool
  await page.evaluate(() => window.__wwEditor!.editor.setTool('brush'));
  await tile.click();
  expect(await page.evaluate(() => window.__wwEditor!.editor.activeToolId)).toBe('stamp');
  // the browser stays docked on the right; click the map left of it
  await run(page, [{ name: 'camera.fit', args: {} }]);
  const box = (await page.getByTestId('editor-canvas').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.36, box.y + box.height * 0.5);
  await page.mouse.click(box.x + box.width * 0.36, box.y + box.height * 0.5);
  await expect
    .poll(async () => {
      const [objs] = await run(page, [{ name: 'objects.list', args: {} }]);
      return (objs.objects as Array<{ asset: string }>).filter((o) => o.asset === assetId).length;
    }, { timeout: 10_000 })
    .toBe(1);
  const [objs] = await run(page, [{ name: 'objects.list', args: {} }]);
  await page.waitForFunction(() => window.__wwEditor!.scene.objects.settled(), null, { timeout: 30_000 });
  return { assetId, obj: (objs.objects as Array<{ asset: string; scale?: number }>).find((o) => o.asset === assetId)! };
}

test('procedural props: browser thumbnails, pick arms the stamp tool, click places', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.addInitScript(() => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 20_000 });

  // ---- battlemap: the ship's wheel (Session C), at grid size
  const [bm] = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Props Battle', mode: 'battlemap', squaresX: 12, squaresY: 8 } }]);
  scratch.track('map-projects', bm.projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });
  const [list] = await run(page, [{ name: 'prop.list', args: { mode: 'battlemap' } }]);
  const ids = (list.props as Array<{ id: string }>).map((p) => p.id);
  for (const id of ['ship-wheel', 'anchor', 'bar-counter', 'market-stall', 'shrub', 'fern']) expect(ids).toContain(id);
  const wheelDef = (list.props as Array<{ id: string; pxPerSquare: number }>).find((p) => p.id === 'ship-wheel')!;
  const grid = await page.evaluate(() => window.__wwEditor!.editor.doc.canvas.grid.pxPerSquare);
  const wheel = await pickAndPlace(page, 'wheel', 'gen:ship-wheel:');
  expect(wheel.obj.scale ?? 1).toBeCloseTo(grid / wheelDef.pxPerSquare, 3);

  // ---- atlas: an ink prop, at its catalogue scale
  const [atlas] = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Props Atlas', width: 2048, height: 2048 } }]);
  scratch.track('map-projects', atlas.projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.editor.doc.mode === 'atlas', null, { timeout: 60_000 });
  const volcano = await pickAndPlace(page, 'volcano', 'gen:ink-volcano:');
  expect(volcano.obj.scale ?? 1).toBeGreaterThan(0);

  expect(errors.filter((e) => !/powerPreference|favicon/i.test(e)), errors.join('\n')).toEqual([]);
});
