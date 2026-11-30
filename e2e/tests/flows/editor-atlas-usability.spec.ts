import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Atlas usability fixes (2026-11-30), each one something the DM hit:
 *  - every tool on the rail draws an icon (the texture brush / eraser rendered as empty buttons);
 *  - a closed asset browser can be reopened from the screen, not only with the A key (the rail
 *    button and the stamp tool's "Choose stamps…");
 *  - painting freshwater where there is no land says why nothing appeared, instead of failing
 *    silently (freshwater only draws on land, by design). */

type Batch = { ok: boolean; results: Array<{ name: string; ok: boolean; result?: any; error?: string }>; error?: string };
const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = (await page.evaluate((c) => (window as any).worldwatcher.automation.command(c), commands)) as Batch;
  expect(res.ok, JSON.stringify(res).slice(0, 2000)).toBe(true);
  return res.results.map((r) => r.result);
};

test('atlas editor: rail icons, asset browser reopens, freshwater over sea explains itself', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 20_000 });
  const [p] = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Atlas Usability', mode: 'atlas' } }]);
  scratch.track('map-projects', p.projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });

  // ---- AU7: the rail is categories (short), each category's tools are in the options strip, and
  // every button - category or tool - draws an icon.
  const rail = page.getByRole('navigation', { name: 'Tools' });
  const cats = rail.locator('[data-testid^="toolcat-"]');
  const n = await cats.count();
  expect(n).toBeGreaterThan(8);
  expect(n).toBeLessThan(16);
  const railBox = (await rail.boundingBox())!;
  const scroll = await rail.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(scroll, 'the rail fits the window without scrolling').toBeLessThanOrEqual(1);
  expect(railBox.height).toBeGreaterThan(100);
  const strip = page.getByTestId('tool-strip');
  for (let i = 0; i < n; i++) {
    const c = cats.nth(i);
    const id = await c.getAttribute('data-testid');
    expect(await c.locator('svg').count(), `${id} draws an icon`).toBe(1);
    await c.click();
    await expect(c).toHaveAttribute('aria-pressed', 'true');
    const tools = strip.locator('[data-testid^="tool-"]');
    const k = await tools.count();
    expect(k, `${id} shows its tools`).toBeGreaterThan(0);
    for (let j = 0; j < k; j++) {
      const t = tools.nth(j);
      const drawn = await t.evaluate((el) => !!el.querySelector('svg') || (el.textContent ?? '').trim().length > 0);
      expect(drawn, `${await t.getAttribute('data-testid')} draws an icon`).toBe(true);
    }
  }
  await rail.getByTestId('toolcat-paint').click();
  await expect(strip.getByTestId('tool-textureBrush').locator('svg')).toHaveCount(1);
  await expect(strip.getByTestId('tool-textureEraser').locator('svg')).toHaveCount(1);
  // a category remembers its last tool
  await strip.getByTestId('tool-colourFill').click();
  await rail.getByTestId('toolcat-land').click();
  await rail.getByTestId('toolcat-paint').click();
  await expect(strip.getByTestId('tool-colourFill')).toHaveAttribute('aria-pressed', 'true');

  // ---- asset browser: close it, reopen from the rail, close, reopen from the stamp tool's options
  const browser = page.getByTestId('asset-browser');
  await page.evaluate(() => window.__wwEditor!.editor.setTool('stamp'));
  await expect(browser).toBeVisible(); // auto-opens with an empty palette
  await browser.getByRole('button', { name: 'Close asset browser' }).click();
  await expect(browser).toBeHidden();
  await rail.getByTestId('tool-asset-browser').click();
  await expect(browser).toBeVisible();
  await browser.getByRole('button', { name: 'Close asset browser' }).click();
  await expect(browser).toBeHidden();
  await page.getByTestId('choose-stamps').click();
  await expect(browser).toBeVisible();
  await browser.getByRole('button', { name: 'Close asset browser' }).click();

  // ---- freshwater on a map with no land: a notice, not silence
  const hasLand = await page.evaluate(() => {
    const e = window.__wwEditor!.editor as any;
    const land = (function walk(ls: any[]): any { for (const l of ls) { if (l.kind === 'land') return l; const c = l.children && walk(l.children); if (c) return c; } return null; })(e.doc.layers ?? []);
    return land ? e.rasterFor(land.id).tileCount > 0 : false;
  });
  expect(hasLand, 'a new atlas map starts as open sea').toBe(false);
  await page.evaluate(() => window.__wwEditor!.editor.setTool('freshwaterBrush'));
  const box = (await page.getByTestId('editor-canvas').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => window.__wwEditor!.editor.notice?.message ?? ''), { timeout: 10_000 })
    .toMatch(/Freshwater only shows on land|no land layer/);
});
