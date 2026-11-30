import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Plan/09 Session A (ART1 / ART2b / §5.6): the paged, style-aware stamp catalogue.
 *  - a battlemap's browser shows its house style (Forgotten Adventures, painted) first, an atlas
 *    map's the ink style; "All styles" widens it;
 *  - an FA prop placed on a battlemap lands at grid size: scale = project px per square / 200;
 *  - gore is hidden unless asked for; the map's art style is saved with `project.setArtStyle`.
 * Needs the FA + ink rows seeded (import_art_packs.py / seed_symbol_bank.py); skips otherwise. */

type Batch = { ok: boolean; results: Array<{ name: string; ok: boolean; result?: any; error?: string }>; error?: string };

const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = (await page.evaluate((c) => (window as any).worldwatcher.automation.command(c), commands)) as Batch;
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return res.results.map((r) => r.result);
};

test('art catalogue: house style first, FA props at grid size, ink on atlas', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 20_000 });

  // ---- battlemap
  const [bm] = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Art Battle', mode: 'battlemap', squaresX: 12, squaresY: 8 } }]);
  scratch.track('map-projects', bm.projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });

  const [styles] = await run(page, [{ name: 'asset.styles' }]);
  test.skip(!styles.counts['fa-painted'], 'Forgotten Adventures art is not seeded on this PC');
  expect(styles.mapStyles).toEqual(['fa-painted', 'generated-painted']);

  const [tables] = await run(page, [{ name: 'asset.search', args: { query: 'table', styles: ['fa-painted'], limit: 5 } }]);
  expect(tables.total).toBeGreaterThan(0);
  const fa = tables.items[0];
  expect(fa.sourceKind).toBe('artpack');
  expect(fa.style).toBe('fa-painted');
  expect(fa.pxPerSquare).toBe(200);

  // Unfiltered search on a battlemap: the house style ranks first.
  const [any] = await run(page, [{ name: 'asset.search', args: { query: 'barrel', limit: 3 } }]);
  expect(any.items[0].style).toBe('fa-painted');

  // ART2b: placed at grid size.
  const grid = await page.evaluate(() => window.__wwEditor!.editor.doc.canvas.grid.pxPerSquare);
  const [placed] = await run(page, [{ name: 'stamp.place', args: { asset: fa.id, x: 300, y: 300 } }]);
  const [objs] = await run(page, [{ name: 'objects.list', args: { layer: placed.layerId } }]);
  const o = objs.objects.find((x: { id: string }) => x.id === placed.id);
  expect(o.scale ?? 1).toBeCloseTo(grid / 200, 3);

  // Gore is hidden unless asked for.
  const [gore] = await run(page, [{ name: 'asset.search', args: { tags: ['content:gore'], limit: 1 } }]);
  if (gore.total > 0) {
    const [hidden] = await run(page, [{ name: 'asset.search', args: { query: gore.items[0].name, limit: 50 } }]);
    expect(hidden.items.map((r: { id: string }) => r.id)).not.toContain(gore.items[0].id);
  }

  // The browser: style chips with the house style on, FA tiles first.
  await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press('a');
  const browser = page.getByTestId('asset-browser');
  await expect(browser).toBeVisible();
  await expect(browser.locator('[data-testid="asset-style-chip"][data-style="fa-painted"]')).toHaveClass(/MuiChip-filled/);
  await expect(browser.getByTestId('asset-tile').first()).toBeVisible({ timeout: 20_000 });
  await browser.getByPlaceholder('Search stamps…').fill('table');
  await expect(browser.getByTestId('asset-tile').first()).toHaveAttribute('title', /table/i, { timeout: 10_000 });
  await expect(browser.getByTestId('asset-footprint').first()).toBeVisible();

  // The map's own style persists on the document.
  await run(page, [{ name: 'project.setArtStyle', args: { styles: ['fa-painted'] } }]);
  expect(await page.evaluate(() => window.__wwEditor!.editor.doc.artStyle)).toEqual(['fa-painted']);
  await page.keyboard.press('Escape');

  // ---- atlas: the ink house style
  const [atlas] = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Art Atlas', width: 2048, height: 2048 } }]);
  scratch.track('map-projects', atlas.projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.editor.doc.mode === 'atlas', null, { timeout: 60_000 });
  const [ink] = await run(page, [{ name: 'asset.search', args: { query: 'town', limit: 3 } }]);
  test.skip(!ink.total, 'Ink symbols are not seeded on this PC');
  expect(['kma-ink', 'pd-engraving', 'wd-inked', 'generated-ink']).toContain(ink.items[0].style);
  const [placedInk] = await run(page, [{ name: 'stamp.place', args: { asset: ink.items[0].id, x: 500, y: 500 } }]);
  const [inkObjs] = await run(page, [{ name: 'objects.list', args: { layer: placedInk.layerId } }]);
  // Atlas maps never apply the battlemap footprint rule.
  expect(inkObjs.objects.find((x: { id: string }) => x.id === placedInk.id).scale ?? 1).toBe(1);
});
