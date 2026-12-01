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
  // 180 s, not 120: this walks every rail category and every tool in it, and since Plan/11 UI2 the
  // file has a second editor test that Playwright runs beside it on the same GPU.
  test.setTimeout(180_000);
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

/** Plan/11 UI2's acceptance test: "Every rail tool shows <= 6 controls at rest". A control here
 * is a `[data-tool-field]` - one slider row, picker or action row - not a DOM node, because a
 * colour field is one control with a dozen swatch buttons in it. Anything beyond the tool's
 * essentials carries `data-more` and must not be rendered until the DM opens "More ▸". */
test('atlas editor: every rail tool shows at most six controls at rest (UI2)', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 20_000 });
  const [p] = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E UI2 Essentials', mode: 'atlas' } }]);
  scratch.track('map-projects', p.projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });
  // Some tools only offer their options once there is land (the lasso, the coast brushes).
  await run(page, [{ name: 'landmass.generate', args: { pattern: 'continent', seed: 11 } }]);

  // All three tabs must FIT the panel. MUI's default Tab min-width (90 px) beats `fullWidth`, and
  // at UI scale 0.6 the inspector is 192 px - Style sat off the right edge, unclickable.
  const tabFit = await page.evaluate(() => {
    const aside = document.querySelector('[data-testid="editor-inspector"]')!.getBoundingClientRect();
    return ['tool', 'layers', 'style'].map((t) => {
      const b = document.querySelector(`[data-testid="inspector-tab-${t}"]`)!.getBoundingClientRect();
      return { t, inside: b.left >= aside.left - 1 && b.right <= aside.right + 1 };
    });
  });
  for (const t of tabFit) expect(t.inside, `the ${t.t} tab is clipped by the inspector's edge`).toBe(true);

  const rail = page.getByRole('navigation', { name: 'Tools' });
  const strip = page.getByTestId('tool-strip');
  const cats = await rail.locator('[data-testid^="toolcat-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!));
  const counts: Record<string, number> = {};
  for (const cat of cats) {
    await rail.getByTestId(cat).click();
    const tools = (await strip.locator('[data-testid^="tool-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.slice(5)))).filter((id) => id !== 'landmass-wizard');
    for (const id of tools) {
      await page.evaluate((t) => window.__wwEditor!.editor.setTool(t), id);
      await page.waitForTimeout(80);
      const seen = await page.evaluate(() => {
        const panel = document.querySelector('[data-testid="tool-options"]');
        if (!panel) return { shown: [] as string[], more: [] as string[] };
        const vis = (el: Element) => {
          const b = el.getBoundingClientRect();
          return b.width > 0 && b.height > 0;
        };
        const all = Array.from(panel.querySelectorAll<HTMLElement>('[data-tool-field]')).filter(vis);
        return {
          shown: all.filter((e) => !e.hasAttribute('data-more')).map((e) => e.getAttribute('data-tool-field')!),
          more: all.filter((e) => e.hasAttribute('data-more')).map((e) => e.getAttribute('data-tool-field')!),
        };
      });
      counts[id] = seen.shown.length;
      expect(seen.shown.length, `${id} shows ${seen.shown.length} controls at rest: ${seen.shown.join(', ')}`).toBeLessThanOrEqual(6);
      expect(seen.more, `${id} shows a "More" control before More is opened`).toEqual([]);
    }
  }
  // The pass is only worth anything if it actually walked the tools and they actually have fields.
  expect(Object.keys(counts).length).toBeGreaterThan(15);
  expect(Object.values(counts).filter((n) => n > 0).length, `no tool rendered a [data-tool-field]: ${JSON.stringify(counts)}`).toBeGreaterThan(10);

  // "More ▸" reveals the rest, in the same panel, and is remembered per tool.
  await rail.getByTestId('toolcat-land').click();
  await page.evaluate(() => window.__wwEditor!.editor.setTool('landBrush'));
  const more = page.getByTestId('tool-more');
  await expect(more).toBeVisible();
  await more.click();
  const opened = await page.evaluate(() => document.querySelectorAll('[data-testid="tool-options"] [data-tool-field][data-more]').length);
  expect(opened, 'opening More shows the non-essential controls').toBeGreaterThan(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('worldwatcher-editor-ui')!).state.toolMoreOpen.landBrush)).toBe(true);
});
