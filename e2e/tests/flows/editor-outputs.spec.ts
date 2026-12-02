import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect, type Scratch } from './scratch';

/** Plan 12 S11: outputs.
 *
 * A scratch flat atlas map gets a small world and kingdoms, then:
 *   - F9 the legend: View cluster > Legend shows the card; `legend.get` lists the kingdoms and the
 *     settlements actually drawn; whole map vs on screen differ after zooming into a corner;
 *   - F7 the handout: half the map under the Unexplored blackout, `handout.render` tears the edges
 *     (corner transparent, centre opaque); Output ▾ > Handout map… draws a preview;
 *   - F21 the atlas book: publish, then Output ▾ > Atlas book… > Make the book -> a PDF with the
 *     cover, contents, the map, its views and the index (`book.make` reports the pages).
 * Writes go to a scratch world only. OUTPUTS_SHOTS=<dir> keeps screenshots; OUTPUTS_DARK=1 the dark set. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
type Bridge = { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch> };

test.use({ channel: 'chromium', colorScheme: process.env.OUTPUTS_DARK ? 'dark' : 'light', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed', editorTourSeen: true }, version: 2 }));
  });
}

const bridge = (page: Page) => page.waitForFunction(() => !!(window as unknown as { worldwatcher?: { automation?: unknown } }).worldwatcher?.automation, null, { timeout: 15_000 });
const batch = (page: Page, commands: Array<{ name: string; args?: unknown }>) =>
  page.evaluate((c) => (window as unknown as { worldwatcher: { automation: Bridge } }).worldwatcher.automation.command(c as never), commands);
async function one(page: Page, name: string, args?: unknown) {
  const res = await batch(page, [{ name, args }]);
  expect(res.ok, res.error ?? JSON.stringify(res.results.find((r) => !r.ok))).toBe(true);
  return res.results[0].result;
}

const shots = process.env.OUTPUTS_SHOTS;
async function shot(page: Page, name: string, testId?: string) {
  if (!shots) return;
  const scheme = process.env.OUTPUTS_DARK ? 'dark' : 'light';
  await page.waitForTimeout(600);
  if (testId) await page.getByTestId(testId).first().screenshot({ path: `${shots}/${name}-${scheme}.png` });
  else await page.screenshot({ path: `${shots}/${name}-${scheme}.png` });
}

async function makeMap(page: Page, scratch: Scratch): Promise<string> {
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await one(page, 'project.create', { worldId: scratch.world.id, name: 'E2E Outputs', width: 3072, height: 2048 });
  scratch.track('map-projects', created.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  const res = await batch(page, [{ name: 'world.generate', args: { landPct: 40, continents: 2, seed: 1111 } }]);
  expect(res.ok, res.error).toBe(true);
  const k = await batch(page, [{ name: 'people.generate', args: { seed: 5, factions: false } }]);
  expect(k.ok, k.error ?? JSON.stringify(k.results.find((r) => !r.ok))).toBe(true);
  await one(page, 'camera.fit');
  return created.projectId as string;
}

async function openOutput(page: Page, item: string) {
  await page.getByTestId('export-options').click();
  await page.getByTestId(item).click();
}

test.describe('outputs', () => {
  test.setTimeout(420_000);

  test('legend, handout, atlas book', async ({ page, scratch }) => {
    await seedConsent(page);
    await makeMap(page, scratch);

    // ---- F9 legend
    const whole = await one(page, 'legend.get', { scope: 'map' });
    const ids = (whole.sections as Array<{ id: string; entries: unknown[] }>).map((s) => s.id);
    expect(ids).toContain('territories');
    expect(ids).toContain('places');
    await page.getByTestId('view-legend').click();
    await expect(page.getByTestId('editor-legend')).toBeVisible();
    await expect(page.getByTestId('editor-legend').locator('[data-testid^="legend-entry-"]').first()).toBeVisible();
    await shot(page, 's11-legend');
    await shot(page, 's11-legend-card', 'editor-legend');
    const count = (m: { sections: Array<{ entries: unknown[]; more?: number }> }) => m.sections.reduce((n, s) => n + s.entries.length + (s.more ?? 0), 0);
    await one(page, 'camera.set', { centerX: 160, centerY: 160, zoom: 4 });
    const screen = await one(page, 'legend.get', { scope: 'screen' });
    expect(count(screen)).toBeLessThanOrEqual(count(whole));
    await one(page, 'camera.fit');

    // ---- F7 handout
    await one(page, 'unexplored.hide', { rect: { x: 1536, y: 0, width: 1536, height: 2048 } });
    const h = await one(page, 'handout.render', { size: 1024, seed: 3 });
    expect(h.width).toBe(1024);
    expect(h.hasUnexplored).toBe(true);
    expect(h.cornerAlpha).toBe(0);
    expect(h.centreAlpha).toBe(255);
    await openOutput(page, 'output-handout');
    await expect(page.getByTestId('handout-dialog')).toBeVisible();
    await expect(page.getByTestId('handout-preview').locator('img')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('handout-preview')).toHaveAttribute('data-busy', 'false', { timeout: 60_000 });
    await shot(page, 's11-handout', 'handout-dialog');
    await page.getByRole('button', { name: 'Close' }).click();

    // ---- F21 atlas book (GM copy: the scratch map has a GM render once published)
    await one(page, 'project.publish', {});
    const book = await one(page, 'book.make', { player: false, title: 'E2E Atlas' });
    scratch.track('assets', book.assetId as string);
    expect(book.maps).toBe(1);
    // cover + contents + the map + 4 climate views + >= 1 index page
    expect(book.pages).toBeGreaterThanOrEqual(8);
    expect(book.indexEntries).toBeGreaterThan(0);

    await openOutput(page, 'output-atlas-book');
    await expect(page.getByTestId('atlas-book-dialog')).toBeVisible();
    await shot(page, 's11-book', 'atlas-book-dialog');
    await page.getByTestId('atlas-book-player').uncheck();
    await page.getByTestId('atlas-book-make').click();
    await expect(page.getByTestId('atlas-book-done')).toBeVisible({ timeout: 120_000 });
    const pages = Number(await page.getByTestId('atlas-book-done').getAttribute('data-pages'));
    expect(pages).toBeGreaterThanOrEqual(8);
    await shot(page, 's11-book-done', 'atlas-book-dialog');
  });
});
