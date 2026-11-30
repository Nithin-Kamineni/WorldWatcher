import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Plan/10 Session 2, the Session 1 leftovers (checklist GLB-S1) on the Globe view, with REAL
 * pointer input away from the globe's centre (where the flat tangent camera is wrong):
 *   - the pin picker opens next to the pin that was just placed, and the hover card next to the
 *     hovered pin (both anchor through the globe's projection now);
 *   - the cursor latitude / longitude readout;
 *   - typing a label in place shows on the globe BEFORE Enter (the draft is drawn into the globe
 *     texture), and Enter commits it.
 * GLOBE_SHOTS_DIR=<dir> keeps the pictures to look at. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
type Bridge = { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch> };

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
}

const bridge = (page: Page) => page.waitForFunction(() => !!(window as unknown as { worldwatcher?: { automation?: unknown } }).worldwatcher?.automation, null, { timeout: 15_000 });

async function run(page: Page, commands: Array<{ name: string; args?: unknown }>): Promise<Batch> {
  const res = await page.evaluate((c) => (window as unknown as { worldwatcher: { automation: Bridge } }).worldwatcher.automation.command(c as never), commands);
  expect(res.ok, res.error).toBe(true);
  return res;
}
const one = async (page: Page, name: string, args?: unknown) => (await run(page, [{ name, args }])).results[0].result;

/** Distance (px) from a point to a rectangle (0 inside). */
function rectDistance(p: { x: number; y: number }, r: { x: number; y: number; width: number; height: number }): number {
  const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.width));
  const dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.height));
  return Math.hypot(dx, dy);
}

async function keep(page: Page, name: string) {
  const dir = process.env.GLOBE_SHOTS_DIR;
  if (!dir) return;
  const fs = await import('node:fs');
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}.png` });
}

test('globe UI: picker and hover card by the pin, cursor lat/lon, label typing shows before Enter', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await one(page, 'project.create', { worldId: scratch.world.id, name: 'E2E Globe UI', width: 4096, height: 2048, projection: 'equirect' });
  scratch.track('map-projects', created.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  await one(page, 'landmass.generate', { pattern: 'continent', seed: 77 });
  await one(page, 'globe.show', { lon: 10, lat: 10, zoom: 1.6 });

  const canvas = page.getByTestId('editor-canvas');
  const box = (await canvas.boundingBox())!;

  // Cursor readout follows the pointer.
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await expect(page.getByTestId('globe-cursor-readout')).toHaveText(/^\d+\.\d°[EW] \d+\.\d°[NS]$/);
  await page.mouse.move(box.x + 3, box.y + 3); // off the sphere
  await expect(page.getByTestId('globe-cursor-readout')).toHaveText('—');

  // Place a pin with a real click well off the centre: the picker opens beside it.
  await canvas.focus();
  await page.keyboard.press('n');
  const click = { x: box.x + box.width * 0.68, y: box.y + box.height * 0.34 };
  await page.mouse.click(click.x, click.y);
  const picker = page.getByTestId('entity-picker');
  await expect(picker).toBeVisible();
  const pr = (await picker.boundingBox())!;
  expect(rectDistance(click, pr)).toBeLessThan(80);
  await keep(page, 'globe-pin-picker');
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  const pins = (await one(page, 'pin.list')).pins as Array<{ id: string }>;
  expect(pins).toHaveLength(1);

  // Hover its head (above the tip in screen px): the hover card shows beside it, and the pin's
  // name tag draws on the globe.
  await page.mouse.move(click.x - 30, click.y + 40);
  await page.mouse.move(click.x, click.y - 14);
  const card = page.getByTestId('pin-hover');
  await expect(card).toBeVisible({ timeout: 5_000 });
  await expect.poll(async () => (await card.boundingBox())?.x ?? 0).toBeGreaterThan(0);
  expect(rectDistance(click, (await card.boundingBox())!)).toBeLessThan(80);
  await keep(page, 'globe-pin-hover');

  // A label typed in place on the globe: the globe texture redraws while typing, before Enter.
  await page.keyboard.press('x');
  const at = { x: box.x + box.width * 0.36, y: box.y + box.height * 0.62 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.click(at.x, at.y);
  const toolbar = page.getByTestId('label-edit-toolbar');
  await expect(toolbar).toBeVisible();
  const tb = (await toolbar.boundingBox())!;
  expect(Math.abs(tb.x + tb.width / 2 - at.x)).toBeLessThan(120);
  const before = (await one(page, 'globe.state')).texture.tilesDrawn as number;
  await page.keyboard.type('Terra Nova', { delay: 30 });
  await expect.poll(async () => (await one(page, 'globe.state')).texture.tilesDrawn as number, { timeout: 5_000 }).toBeGreaterThan(before);
  await page.waitForTimeout(300);
  await keep(page, 'globe-label-typing');
  await page.keyboard.press('Enter');
  await expect(toolbar).toBeHidden();
  const labels = (await one(page, 'label.list', { text: 'Terra' })) as { total: number };
  expect(labels.total).toBe(1);
});
