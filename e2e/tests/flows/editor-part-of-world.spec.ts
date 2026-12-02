import '../perf/perf'; // window.__wwEditor typing
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { API_URL } from '../../env';
import { test, expect } from './scratch';

/** Plan 12 S5 "Part of my world": the "Make a map of an area" picker on a GLOBE atlas map. Opens it
 * from the Map menu, says "Kingdom", checks the card reads true km (and the latitude), a Good fit
 * bar for Kingdom, the mode in plain words and the real-place comparison, then creates the map and
 * checks the child's stored link: a frame (true size on the globe) and kind 'kingdom'.
 * UI_SHOTS_DIR=<dir> keeps light + dark screenshots of the picker. Scratch world. */

type Batch = { ok: boolean; steps: number; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
declare global {
  interface Window {
    worldwatcher?: { automation?: { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch>; document(select?: string[]): Promise<Record<string, any>> } };
  }
}

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
}

const bridge = (page: Page) => page.waitForFunction(() => !!window.worldwatcher?.automation, null, { timeout: 15_000 });
const run = (page: Page, commands: Array<{ name: string; args?: unknown }>) => page.evaluate((c) => window.worldwatcher!.automation!.command(c as never), commands);
const editorOpen = (page: Page, projectId: string) =>
  expect.poll(() => page.evaluate((id) => !!window.__wwEditor?.ready && window.__wwEditor.editor.projectId === id, projectId), { timeout: 60_000 }).toBe(true);

async function openPicker(page: Page) {
  await page.getByTestId('map-menu').click();
  await page.getByTestId('detail-from-selection').click();
  await expect(page.getByTestId('detail-picker-bar')).toBeVisible();
  await expect(page.getByTestId('detail-dialog')).toBeVisible();
}

test('part of my world: kingdom picker on a globe -> framed child', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  const shots = process.env.UI_SHOTS_DIR;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  // An Earth-sized globe: 40,075 km round the equator (the default 0.5 mi per px would make a
  // 3,300 km planet, where a kingdom is a fifth of the world).
  const created = await run(page, [
    { name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Aerth', width: 4096, height: 2048, projection: 'equirect', units: 'km', perPixel: 40075 / 4096 } },
  ]);
  expect(created.ok).toBe(true);
  const parentId = created.results[0].result.projectId as string;
  scratch.track('map-projects', parentId);
  await editorOpen(page, parentId);
  expect((await run(page, [{ name: 'landmass.generate', args: { seed: 7 } }])).ok).toBe(true);
  expect((await run(page, [{ name: 'project.save' }])).ok).toBe(true);

  await openPicker(page);
  // Nothing drawn yet: Create waits for a box.
  await expect(page.getByTestId('detail-create')).toBeDisabled();
  await page.getByTestId('detail-kind-kingdom').click();
  await expect(page.getByTestId('detail-kind-kingdom')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('detail-crop-rect')).toBeVisible();

  // True km, the latitude, and the child at 8K long edge.
  await expect(page.getByTestId('detail-area')).toHaveText(/^[\d,]+ × [\d,]+ km at \d+° [NS]$/);
  await expect(page.getByTestId('detail-centre')).toHaveText(/\d+° [NS], \d+° [EW]/);
  await expect(page.getByTestId('detail-size')).toHaveText(/^8,192 × [\d,]+ px · /);
  await expect(page.getByTestId('detail-zoom')).toHaveText(/× the world map/);
  // The fit bars: Kingdom fits, its neighbours are shown too.
  await expect(page.getByTestId('detail-fit-kingdom')).toHaveAttribute('data-verdict', 'good');
  await expect(page.getByTestId('detail-fit-kingdom')).toContainText('Good fit');
  await expect(page.getByTestId('detail-fit-continent')).toBeVisible();
  await expect(page.getByTestId('detail-fit-province')).toBeVisible();
  // The mode in plain words.
  await expect(page.getByTestId('detail-mode')).toHaveAttribute('data-mode', /^(resample|refine|context)$/);
  await expect(page.getByTestId('detail-mode')).toContainText('E2E Aerth');
  // F20: a real place at the same scale.
  await expect(page.getByTestId('detail-compare')).toContainText('Compare with');
  await expect(page.getByTestId('detail-compare-caption')).toHaveText(/, same scale$/);
  await expect(page.getByTestId('detail-compare-fits')).toBeVisible();
  await expect(page.getByTestId('detail-look')).toHaveText('Look: same as E2E Aerth');
  await expect(page.getByTestId('detail-create')).toHaveText('Create kingdom map');

  // A city on a world map is a dot: the magnifier keeps it visible; picking Kingdom again
  // restores the box around the same centre.
  await page.getByTestId('detail-kind-city').click();
  await expect(page.getByTestId('detail-magnifier')).toBeVisible();
  await expect(page.getByTestId('detail-fit-city')).toHaveAttribute('data-verdict', 'good');
  await page.getByTestId('detail-kind-kingdom').click();
  await expect(page.getByTestId('detail-magnifier')).toHaveCount(0);

  // Compare with -> None hides the outline.
  await page.getByTestId('detail-compare').click();
  await page.getByTestId('detail-compare-none').click();
  await expect(page.getByTestId('detail-compare-caption')).toHaveCount(0);
  await page.getByTestId('detail-compare').click();
  await page.getByTestId('detail-compare-auto').click();
  await expect(page.getByTestId('detail-compare-caption')).toBeVisible();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByTestId('detail-create')).toBeEnabled();

  if (shots) {
    await page.mouse.move(5, 895);
    await page.waitForTimeout(400); // the Compare menu's fade-out
    await page.screenshot({ path: path.join(shots, 'part-of-world-light.png') });
    // Dark: the theme follows the colour scheme on load, so reload and pick again.
    await page.evaluate(() => window.__wwEditor!.editor.idle());
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.reload();
    await editorOpen(page, parentId);
    await bridge(page);
    await openPicker(page);
    await page.getByTestId('detail-kind-kingdom').click();
    await expect(page.getByTestId('detail-compare-caption')).toBeVisible();
    await page.mouse.move(5, 895);
    await page.screenshot({ path: path.join(shots, 'part-of-world-dark.png') });
  }

  // Escape cancels; reopen and make it.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('detail-picker-bar')).toHaveCount(0);
  await openPicker(page);
  await page.getByTestId('detail-kind-kingdom').click();
  await page.getByTestId('detail-name').fill('E2E Varn');
  await page.getByTestId('detail-create').click();
  const done = page.getByTestId('detail-created');
  await expect(done).toBeVisible({ timeout: 120_000 });
  const childId = (await done.getAttribute('data-project-id'))!;
  scratch.track('map-projects', childId);
  await expect(page.getByTestId('detail-open')).toHaveText('Open kingdom map');
  if (shots) await page.screenshot({ path: path.join(shots, 'part-of-world-created.png') });

  const child = await (await fetch(`${API_URL}/map-projects/${childId}`)).json();
  expect(child.parent_project_id).toBe(parentId);
  expect(child.document.parent.kind).toBe('kingdom');
  const frame = child.document.parent.frame;
  expect(frame).toBeTruthy();
  expect(frame.kind).toBe('globe');
  expect(Math.max(frame.childWidth, frame.childHeight)).toBe(8192);
  expect(Math.max(frame.childWidth, frame.childHeight) * frame.kmPerPx).toBeCloseTo(900, 0);

  // The parent shows the child's true outline once the card closes.
  await page.getByRole('button', { name: 'Stay here' }).click();
  const outline = page.locator(`[data-testid="detail-outline"][data-child-id="${childId}"]`);
  await expect(outline).toBeVisible();
  await expect(outline).toHaveAttribute('data-framed', 'true');
});
