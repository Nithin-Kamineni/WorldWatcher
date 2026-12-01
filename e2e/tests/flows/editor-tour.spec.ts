import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect, type Scratch } from './scratch';
import { openNewBattlemap, run } from './editorBattle';

/** Plan/11 UI6: the editor tour, rewritten for the calm layout - 8 steps, every one pointing at
 * something on screen - and its first-open auto start (ED9a 11), which never ran under test
 * because the tour stands down for `navigator.webdriver`. */

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

type AutomationWindow = { worldwatcher?: { automation?: unknown } };

const ATLAS_STEPS = ['editor-canvas', 'editor-rail', 'inspector-tab-tool', 'inspector-tab-layers', 'inspector-tab-style', 'view-cluster', 'publish-button', 'status-palette'];
const BATTLEMAP_STEPS = [...ATLAS_STEPS.slice(0, 6), 'send-to-map', 'status-palette'];

async function openAtlas(page: Page, scratch: Scratch, name: string): Promise<string> {
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as unknown as AutomationWindow).worldwatcher?.automation, null, { timeout: 15_000 });
  const created = await run(page, 'project.create', { worldId: scratch.world.id, name, mode: 'atlas', width: 2048, height: 1024 });
  scratch.track('map-projects', created.projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  return created.projectId as string;
}

/** The tour is already marked seen (so it doesn't start by itself), as a returning DM's would be. */
async function seedTourSeen(page: Page) {
  await page.addInitScript(() => {
    const key = 'worldwatcher-editor-ui';
    const rec = JSON.parse(localStorage.getItem(key) ?? '{"state":{},"version":3}');
    rec.state = { rememberedConsent: 'allowed', ...rec.state, editorTourSeen: true };
    localStorage.setItem(key, JSON.stringify(rec));
  });
}

/** Walk the running tour with Next to the end; at every step the spotlit target is really there. */
async function walk(page: Page): Promise<string[]> {
  const card = page.getByTestId('tour-card');
  const seen: string[] = [];
  for (let i = 0; i < 12 && (await card.isVisible()); i++) {
    const id = (await card.getAttribute('data-tour-step'))!;
    seen.push(id);
    const target = page.locator(`[data-tour="${id}"], [data-testid="${id}"]`).first();
    await expect(target, id).toBeVisible();
    await page.getByTestId('tour-next').click();
    if (i < 11) await expect.poll(async () => ((await card.isVisible()) ? card.getAttribute('data-tour-step') : null)).not.toBe(id);
  }
  await expect(card).toBeHidden();
  return seen;
}

test('tour: starts by itself on the first editor open, Esc ends it, a reopen does not show it again', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  // A real browser, as far as the tour can tell.
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false, configurable: true }));
  await openAtlas(page, scratch, 'E2E tour first open');
  const card = page.getByTestId('tour-card');
  await expect(card).toBeVisible({ timeout: 10_000 });
  await expect(card).toHaveAttribute('data-tour-step', 'editor-canvas');
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('worldwatcher-editor-ui')!).state.editorTourSeen)).toBe(true);

  await page.reload();
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await page.waitForTimeout(1_500); // the auto start waits 700 ms after the editor is up
  await expect(card).toBeHidden();
});

test('tour: the atlas tour is 8 steps, each pointing at something on screen; Back works', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await seedTourSeen(page);
  await openAtlas(page, scratch, 'E2E tour atlas');
  await page.getByTestId('editor-help').click();
  await page.getByTestId('shortcuts-tour').click();
  const card = page.getByTestId('tour-card');
  await expect(card).toHaveAttribute('data-tour-step', 'editor-canvas');
  await page.getByTestId('tour-next').click();
  await expect(card).toHaveAttribute('data-tour-step', 'editor-rail');
  await page.getByTestId('tour-back').click();
  await expect(card).toHaveAttribute('data-tour-step', 'editor-canvas');
  expect(await walk(page)).toEqual(ATLAS_STEPS);
});

test('tour: step 2 advances when a tool group is clicked', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await seedTourSeen(page);
  await openAtlas(page, scratch, 'E2E tour rail click');
  await run(page, 'tour.start');
  const card = page.getByTestId('tour-card');
  await page.getByTestId('tour-next').click();
  await expect(card).toHaveAttribute('data-tour-step', 'editor-rail');
  await page.getByTestId('toolcat-symbols').click();
  await expect(card).toHaveAttribute('data-tour-step', 'inspector-tab-tool');
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
});

test('tour: the battlemap tour sends instead of publishing; remembered as seen', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await openNewBattlemap(page, scratch, 'E2E tour battlemap');
  await page.getByTestId('editor-help').click();
  await page.getByTestId('shortcuts-tour').click();
  await expect(page.getByTestId('tour-card')).toBeVisible();
  expect(await walk(page)).toEqual(BATTLEMAP_STEPS);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('worldwatcher-editor-ui')!).state.editorTourSeen)).toBe(true);
  // tour.start (automation) runs it again; Esc ends it.
  await run(page, 'tour.start');
  await expect(page.getByTestId('tour-card')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tour-card')).toBeHidden();
});
